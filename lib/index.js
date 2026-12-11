/**
 * 日历墙 · Host 半
 *
 * 职责：把 DSH 的会话日志（session event log）按“本地日期”汇总成一天一格的
 * 数据，并通过只读 HTTP 路由交给 Client 半渲染月历。
 *
 * 设计要点：
 * - 数据只来自官方 `sessionQuery` 服务（readSession / listSessions / readTitle），
 *   不自己去解 session.v4.jsonl.zstd —— 那边的文件是多 zstd 帧拼接，交给 DSH 自己解码。
 * - 汇总结果是纯派生数据，存在 `$DSH_HOME/daily-calendar/cache.json`，随时可以删掉重建。
 * - 冷会话只在构建时读一次并落缓存；正在跑的会话靠 `session/event` 增量追加。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const name = "daily-calendar";

/** 需要 sessionQuery；webServer 用可选获取，避免 headless 会话里卡在 pending。 */
export const inject = ["sessionQuery"];

const API_PREFIX = "/daily-calendar/api";
const CACHE_VERSION = 10;
const SUMMARY_TEXT_MAX = 600;
const SUMMARY_MODEL_TIMEOUT_MS = 45_000;
const SUMMARY_AUTO_DAYS = 3;
const CACHE_KEEP_DAYS = 420;
const PROMPTS_PER_DAY = 160;
const PROMPT_TEXT_MAX = 600;
const FILES_PER_DAY = 160;
const TASKS_PER_SESSION = 160;
const CMDS_PER_DAY = 80;
const REFRESH_MIN_MS = 90_000;
const RECENT_DAYS = 45;

/**
 * deepseek-flash 官方价（人民币 / 百万 tokens，2026-12 现价）。
 * 高峰时段 = 北京时间周一至周五 9:00-12:00、14:00-18:00（不含法定节假日，这里不排节假日，
 * 所以节假日会按高峰算，略微高估）；其余时段空闲价为高峰的一半。
 * 顺序：[空闲, 高峰]。
 */
const PRICE_CNY_PER_M = {
  hit: [0.02, 0.04],
  miss: [1, 2],
  out: [4, 8],
};

/** 同一套价目表按模型分组：flash 与 pro 差一个数量级，混着算会失真。 */
const PRICE_BY_MODEL = {
  flash: PRICE_CNY_PER_M,
  pro: {
    hit: [0.15, 0.3],
    miss: [4.5, 9],
    out: [13.5, 27],
  },
};

function priceOf(model) {
  const id = typeof model === "string" ? model.toLowerCase() : "";
  return id.includes("pro") ? PRICE_BY_MODEL.pro : PRICE_BY_MODEL.flash;
}

/**
 * 跨夜：日历按「钟点所在的那一天」归属（凌晨干的活就算今天，不然半夜打开日历
 * 会看到今天空白）；但凌晨 0-6 点的事件额外记一笔 nightEvents，详情里标出来。
 */
const NIGHT_HOURS = 6;
/** 事件间隔超过这么久就算「走开了一阵」，专注时长从这里断开。 */
const FOCUS_GAP_MS = 30 * 60 * 1000;

function isPeakTime(ms) {
  const when = new Date(ms);
  const weekday = when.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  // 北京时间 = UTC+8，所以 9-12 / 14-18 点对应 UTC 1-4 / 6-10 点。
  const hour = when.getUTCHours() + when.getUTCMinutes() / 60;
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

/** 一次调用的费用（元）：缓存未命中输入 + 命中输入 + 输出，按产生它的模型计价。 */
function costOf(ms, model, missTokens, hitTokens, outTokens) {
  const tier = isPeakTime(ms) ? 1 : 0;
  const price = priceOf(model);
  return (missTokens * price.miss[tier] + hitTokens * price.hit[tier] + outTokens * price.out[tier]) / 1_000_000;
}

const WRITE_TOOLS = new Set([
  "write",
  "edit",
  "multi_edit",
  "multiedit",
  "notebook_edit",
  "apply_patch",
  "str_replace",
  "create_file",
  "write_file",
  "patch",
]);
const SHELL_TOOLS = new Set(["pwsh", "powershell", "bash", "sh", "shell", "run_command", "run_terminal_cmd", "terminal"]);

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function dayKeyOf(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function clip(text, max) {
  if (typeof text !== "string") return "";
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** 只接受真实存在的 YYYY-MM-DD（挡掉 2026-13-40 这种）。 */
function isRealDay(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const parts = key.split("-");
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12, 0, 0);
  return date.getFullYear() === Number(parts[0]) && date.getMonth() + 1 === Number(parts[1]) && date.getDate() === Number(parts[2]);
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function emptyDay() {
  return {
    prompts: [],
    files: [],
    cmds: [],
    // 报错的现场：哪个工具、报了什么、什么时候。只留每次会话最近 40 条。
    errs: [],
    tools: {},
    assistant: 0,
    errors: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cost: 0,
    calls: 0,
    first: 0,
    last: 0,
    activeMs: 0,
    blocks: 0,
    nightEvents: 0,
    models: {},
    // 子代理（它也是 DSH 里发生的事，但不是「我」做的）单独计一份。
    sub: { prompts: 0, assistant: 0, errors: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0 },
  };
}

function ensureDay(days, ts) {
  const key = dayKeyOf(ts);
  let day = days[key];
  if (!day) {
    day = emptyDay();
    days[key] = day;
  }
  return day;
}

function markSpan(day, ts) {
  if (!day.first || ts < day.first) day.first = ts;
  if (!day.last || ts > day.last) day.last = ts;
}

/**
 * 记一笔活动，并顺手累计「专注时长」：相邻事件间隔 ≤30 分钟就算一直在干活，
 * 断一次就算一段。只是近似——刷一堆读文件也算在专注里。
 */
function markFocus(day, ts) {
  if (day.last && ts > day.last && ts - day.last <= FOCUS_GAP_MS) {
    day.activeMs += ts - day.last;
  } else {
    day.blocks += 1;
  }
  if (new Date(ts).getHours() < NIGHT_HOURS) day.nightEvents += 1;
  markSpan(day, ts);
}

function addModel(day, model, input, output, cacheRead, cost) {
  const id = model || "unknown";
  const row = day.models[id] || (day.models[id] = { calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0 });
  row.calls += 1;
  row.input += input;
  row.output += output;
  row.cacheRead += cacheRead;
  row.cost += cost;
}

/** 一天数据的指纹：数据一变，旧总结就自动标成 stale。 */
function fingerprintOf(day) {
  return [
    day.prompts.length,
    day.files.length,
    day.cmds.length,
    day.calls,
    day.errors,
    day.assistant,
    day.last,
    day.sub ? day.sub.calls : 0,
    day.sub ? day.sub.prompts : 0,
  ].join(":");
}

/** 从 message.content（ContentBlock 数组，或纯字符串）里提取人类可读文本。 */
function textOfMessage(message) {
  if (!message) return "";
  if (typeof message === "string") return message;
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n");
}

function parseArgs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 模型偶尔会把 JSON 包在 ```json 里，或者前后多说一句；这里只负责把第一段
 * 大括号里的内容抠出来解析，解析不出就返回 null（调用方退回规则文案）。
 */
function parseJsonLoose(text) {
  if (typeof text !== "string") return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** 思维导图节点位置：只留 {x,y} 数字，最多 240 个，别让客户端随便塞东西进来。 */
function sanitizeLayout(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 240) break;
    if (!value || typeof value !== "object") continue;
    const x = Number(value.x);
    const y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out[String(key).slice(0, 64)] = { x: Math.round(x), y: Math.round(y) };
    count += 1;
  }
  return out;
}

/**
 * 把一个 session 事件折进某一天的汇总里。
 * 同时被“全量构建”和“live 增量”复用，保证两条路算出来的形状一致。
 */
function applyEvent(days, event, pendingArgs, sessionId, isSubagent) {
  if (!event || typeof event !== "object") return;
  const ts = typeof event.time === "number" ? event.time : 0;
  if (!ts) return;
  const data = event.data && typeof event.data === "object" ? event.data : {};
  const sid = typeof sessionId === "string" ? sessionId : "";
  const sub = isSubagent === true;

  switch (event.type) {
    case "user/message": {
      // 只记真人提问：注入型消息（tool/model/system-prompt）不算“你做的事”。
      const kind = data.source && typeof data.source === "object" ? data.source.kind : undefined;
      if (kind !== "user") return;
      const text = textOfMessage(data);
      const clipped = clip(text, PROMPT_TEXT_MAX);
      if (!clipped) return;
      const day = ensureDay(days, ts);
      if (sub) {
        day.sub.prompts += 1;
        markFocus(day, ts);
        return;
      }
      day.prompts.push({ t: ts, text: clipped, sessionId: sid, seq: num(event.seq) });
      if (day.prompts.length > PROMPTS_PER_DAY) day.prompts.shift();
      markFocus(day, ts);
      return;
    }
    case "assistant/message": {
      const day = ensureDay(days, ts);
      if (sub) day.sub.assistant += 1;
      else day.assistant += 1;
      const usage = data.usage && typeof data.usage === "object" ? data.usage : null;
      if (usage) {
        const input = num(usage.inputTokens !== undefined ? usage.inputTokens : usage.input !== undefined ? usage.input : usage.promptTokens);
        const output = num(usage.outputTokens !== undefined ? usage.outputTokens : usage.output !== undefined ? usage.output : usage.completionTokens);
        const cacheRead = num(
          usage.cacheReadTokens !== undefined
            ? usage.cacheReadTokens
            : usage.cacheHitTokens !== undefined
              ? usage.cacheHitTokens
              : usage.promptCacheHitTokens,
        );
        const model =
          data.message && data.message.source && typeof data.message.source.model === "string" ? data.message.source.model : "";
        // DSH 的 inputTokens 只算“没命中缓存”的输入；命中部分单独在 cacheReadTokens 里。
        const cost = costOf(ts, model, input, cacheRead, output);
        const bucket = sub ? day.sub : day;
        bucket.input += input;
        bucket.output += output;
        bucket.cacheRead += cacheRead;
        bucket.cost += cost;
        if (!sub && (input || output || cacheRead)) addModel(day, model, input, output, cacheRead, cost);
      }
      markFocus(day, ts);
      return;
    }
    case "tool/call": {
      const tool = typeof data.name === "string" && data.name ? data.name : "unknown";
      const day = ensureDay(days, ts);
      if (sub) {
        day.sub.calls += 1;
        markFocus(day, ts);
        return;
      }
      day.calls += 1;
      day.tools[tool] = (day.tools[tool] || 0) + 1;
      const args = parseArgs(data.arguments);
      if (data.callId && pendingArgs) pendingArgs.set(String(data.callId), { tool, args });
      if (WRITE_TOOLS.has(tool.toLowerCase()) && args) {
        const path = args.file_path || args.path || args.notebook_path || args.target_file || args.file;
        if (typeof path === "string" && path) {
          day.files.push({ path, tool, t: ts, sessionId: sid });
          if (day.files.length > FILES_PER_DAY) day.files.shift();
        }
      }
      if (SHELL_TOOLS.has(tool.toLowerCase()) && args) {
        const cmd = args.command || args.cmd || args.script || args.input;
        if (typeof cmd === "string" && cmd.trim()) {
          day.cmds.push({ cmd: clip(cmd, 240), t: ts, sessionId: sid });
          if (day.cmds.length > CMDS_PER_DAY) day.cmds.shift();
        }
      }
      markFocus(day, ts);
      return;
    }
    case "tool/result": {
      const failed = Boolean(data.error) || Boolean(data.message && data.message.isError === true);
      if (failed) {
        const day = ensureDay(days, ts);
        if (sub) {
          day.sub.errors += 1;
          markFocus(day, ts);
          return;
        }
        day.errors += 1;
        const message = data.message && typeof data.message === "object" ? data.message : {};
        // ToolResultMessage 自己带的字段叫 toolCallId；source 里也有一个 callId。
        const callId =
          message.toolCallId ||
          (message.source && message.source.callId) ||
          message.callId ||
          data.callId;
        const call = callId && pendingArgs ? pendingArgs.get(String(callId)) : null;
        const body = message.content ? textOfMessage(message) : "";
        const reason =
          (body && body.trim()) ||
          (data.error && (data.error.reason || data.error.message || data.error.name)) ||
          "";
        day.errs.push({
          tool: call && call.tool ? String(call.tool) : "tool",
          msg: clip(String(reason || "工具返回了错误（没有附原因）"), 220),
          t: ts,
          sessionId: sid,
        });
        if (day.errs.length > 40) day.errs.shift();
        markFocus(day, ts);
      }
      return;
    }
    default:
      return;
  }
}

/**
 * 把一段会话切成「任务」：每一条真人提问开启一个任务，后面跟着的工具调用、
 * 改的文件、报错都算这个任务的。专注模式的思维导图就是用这些节点画的。
 */
function buildTasks(events, sessionId) {
  const tasks = [];
  let cur = null;
  for (const event of events) {
    if (!event || typeof event.type !== "string") continue;
    const ts = num(event.time);
    if (!ts) continue;
    const data = event.data && typeof event.data === "object" ? event.data : {};
    if (event.type === "user/message") {
      const source = data.source;
      if (!source || source.kind !== "user") continue;
      const text = clip(textOfMessage(data), 160);
      if (!text) continue;
      cur = {
        id: num(event.seq),
        t: ts,
        day: dayKeyOf(ts),
        text,
        calls: 0,
        files: [],
        cmds: [],
        fileEvents: [],
        cmdEvents: [],
        tools: {},
        errors: 0,
        assistant: 0,
        last: ts,
      };
      tasks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (event.type === "tool/call") {
      cur.calls += 1;
      cur.last = ts;
      const tool = String(data.name || "").toLowerCase();
      cur.tools[tool] = (cur.tools[tool] || 0) + 1;
      const args = parseArgs(data.arguments);
      if (WRITE_TOOLS.has(tool)) {
        const path = args && (args.file_path || args.path || args.notebook_path || args.target_file || args.file);
        if (typeof path === "string" && path) {
          if (!cur.files.includes(path)) cur.files.push(path);
          if (cur.fileEvents.length < 60) cur.fileEvents.push({ path, tool, t: ts });
        }
      }
      if (SHELL_TOOLS.has(tool)) {
        const cmd = args && (args.command || args.cmd || args.script);
        if (typeof cmd === "string" && cmd) {
          if (cur.cmds.length < 24) cur.cmds.push(clip(cmd, 200));
          if (cur.cmdEvents.length < 60) cur.cmdEvents.push({ cmd: clip(cmd, 200), tool, t: ts });
        }
      }
    } else if (event.type === "tool/result") {
      if (data.error || (data.message && data.message.isError === true)) cur.errors += 1;
      cur.last = ts;
    } else if (event.type === "assistant/message") {
      cur.assistant += 1;
      cur.last = ts;
    }
  }
  if (tasks.length > TASKS_PER_SESSION) tasks.splice(0, tasks.length - TASKS_PER_SESSION);
  return tasks;
}

class DailyCalendar {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = { version: CACHE_VERSION, sessions: {}, summaries: {}, tasksum: {}, lastBuildAt: 0 };
    this.build = { running: false, done: 0, total: 0, lastError: null, startedAt: 0 };
    this.pendingArgs = new Map(); // callId -> { tool, args }，只给 live 增量用
    this.summaryJobs = new Map(); // dayKey -> Promise，避免同一天并发生成
    this.modelRoute = null; // { provider, model }，懒解析一次
    this.saveTimer = null;
    this.focusLoaded = false;
    this.focusItemsCache = [];
    this.taskJobs = new Map(); // `${sessionId}:${taskId}` -> Promise
    this.taskRun = { running: false, done: 0, total: 0, sessionId: "", lastError: null };
    this.notesCache = null;
  }

  /* ---------------------------------------------------------------- 存储 */

  homeDir() {
    const env = process.env.DSH_HOME;
    if (typeof env === "string" && env.trim()) return env.trim();
    return join(homedir(), ".dsh");
  }

  cachePath() {
    return join(this.homeDir(), "daily-calendar", "cache.json");
  }

  load() {
    try {
      const file = this.cachePath();
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (!raw || raw.version !== CACHE_VERSION || typeof raw.sessions !== "object" || !raw.sessions) return;
      this.cache = {
        version: CACHE_VERSION,
        sessions: raw.sessions,
        summaries: raw.summaries && typeof raw.summaries === "object" ? raw.summaries : {},
        tasksum: raw.tasksum && typeof raw.tasksum === "object" ? raw.tasksum : {},
        lastBuildAt: num(raw.lastBuildAt),
      };
    } catch {
      // 缓存坏了就当没有，下一次构建会重建。
      this.cache = { version: CACHE_VERSION, sessions: {}, summaries: {}, tasksum: {}, lastBuildAt: 0 };
    }
  }

  save() {
    try {
      const file = this.cachePath();
      mkdirSync(join(this.homeDir(), "daily-calendar"), { recursive: true });
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify(this.cache), "utf8");
      renameSync(tmp, file);
    } catch {
      // 落盘失败不影响内存里的数据。
    }
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 8000);
    if (typeof this.saveTimer.unref === "function") this.saveTimer.unref();
  }

  prune() {
    const cutoff = Date.now() - CACHE_KEEP_DAYS * 86_400_000;
    for (const session of Object.values(this.cache.sessions)) {
      if (!session || !session.days) continue;
      for (const key of Object.keys(session.days)) {
        const day = session.days[key];
        if (!day) {
          delete session.days[key];
          continue;
        }
        if (day.last && day.last < cutoff) delete session.days[key];
      }
    }
  }

  /* ---------------------------------------------------------------- 专注 */

  dataDir() {
    return join(this.homeDir(), "daily-calendar");
  }

  focusPath() {
    return join(this.dataDir(), "focus.json");
  }

  loadFocus() {
    if (this.focusLoaded) return this.focusItemsCache;
    this.focusLoaded = true;
    this.focusItemsCache = [];
    try {
      const raw = JSON.parse(readFileSync(this.focusPath(), "utf8"));
      if (raw && Array.isArray(raw.items)) {
        this.focusItemsCache = raw.items
          .filter((item) => item && typeof item.sessionId === "string")
          .map((item) => ({
            sessionId: item.sessionId,
            title: typeof item.title === "string" ? item.title : "",
            addedAt: num(item.addedAt),
            layout: item.layout && typeof item.layout === "object" ? item.layout : {},
          }));
      }
    } catch {
      this.focusItemsCache = [];
    }
    return this.focusItemsCache;
  }

  saveFocus() {
    try {
      mkdirSync(this.dataDir(), { recursive: true });
      const file = this.focusPath();
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify({ version: 1, items: this.loadFocus() }), "utf8");
      renameSync(tmp, file);
    } catch {
      // 存不下就只留在内存里。
    }
  }

  /** 已归档会话：DSH 把归档集记在 storages/workspace.json 的 global.archivedSessionIds。 */
  archivedIds() {
    const now = Date.now();
    if (this.archivedCache && now - this.archivedCache.at < 30_000) return this.archivedCache.ids;
    const ids = new Set();
    try {
      const home = process.env.DSH_HOME || join(homedir(), ".dsh");
      const raw = JSON.parse(readFileSync(join(home, "storages", "workspace.json"), "utf8"));
      const list = raw && raw.global && Array.isArray(raw.global.archivedSessionIds) ? raw.global.archivedSessionIds : [];
      for (const id of list) if (typeof id === "string") ids.add(id);
    } catch {
      // 读不到就当没有归档集，别让日历墙因此挂掉。
    }
    this.archivedCache = { at: now, ids };
    return ids;
  }

  /** 可选会话清单（专注模式的「添加」面板用）。 */
  sessionChoices() {
    const archived = this.archivedIds();
    const out = [];
    for (const session of Object.values(this.cache.sessions)) {
      if (!session || !session.days) continue;
      if (archived.has(session.id)) continue;
      let calls = 0;
      let last = 0;
      let days = 0;
      for (const day of Object.values(session.days)) {
        if (!day) continue;
        days += 1;
        calls += num(day.calls);
        if (day.last > last) last = num(day.last);
      }
      if (!days) continue;
      out.push({
        id: session.id,
        title: session.title || "",
        sub: session.sub === true,
        createdAt: num(session.createdAt),
        cwd: session.cwd || "",
        days,
        calls,
        tasks: Array.isArray(session.tasks) ? session.tasks.length : 0,
        last,
      });
    }
    out.sort((a, b) => b.last - a.last);
    return out;
  }

  mutateFocus(body) {
    const payload = body && typeof body === "object" ? body : {};
    const action = typeof payload.action === "string" ? payload.action : "";
    const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
    const items = this.loadFocus();
    if (action === "add") {
      if (!sessionId) return { ok: false, error: "sessionId required" };
      const session = this.cache.sessions[sessionId];
      if (!session) return { ok: false, error: "unknown session" };
      // 归档的对话不往专注墙里加：加了也看不见，不如直接说清楚。
      if (this.archivedIds().has(sessionId)) return { ok: false, error: "archived session" };
      if (!items.some((item) => item.sessionId === sessionId)) {
        items.push({
          sessionId,
          title: session.title || (typeof payload.title === "string" ? payload.title : ""),
          addedAt: Date.now(),
          layout: {},
        });
        this.saveFocus();
      }
      return { ok: true, items: this.focusItems() };
    }
    if (action === "remove") {
      const next = items.filter((item) => item.sessionId !== sessionId);
      this.focusItemsCache = next;
      this.saveFocus();
      return { ok: true, items: this.focusItems() };
    }
    if (action === "layout") {
      const item = items.find((entry) => entry.sessionId === sessionId);
      if (!item) return { ok: false, error: "session not tracked" };
      item.layout = sanitizeLayout(payload.layout);
      this.saveFocus();
      return { ok: true };
    }
    return { ok: false, error: "unknown action" };
  }

  /** 只读请求体，最大 256KB；坏了就返回 null。 */
  readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 256 * 1024) {
          req.destroy();
          finish(null);
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          finish(text ? JSON.parse(text) : {});
        } catch {
          finish(null);
        }
      });
      req.on("error", () => finish(null));
    });
  }


  focusItems() {
    const archived = this.archivedIds();
    // 归档会话不再出现在专注墙：不管它是以前加的、还是归档之前加进去的。
    const items = this.loadFocus().filter((item) => item && !archived.has(item.sessionId));
    return items.map((item) => {
      const session = this.cache.sessions[item.sessionId];
      const tasks = (session && Array.isArray(session.tasks) ? session.tasks : []).map((task) => ({
        id: task.id,
        t: num(task.t),
        day: task.day,
        text: task.text || "",
        calls: num(task.calls),
        files: Array.isArray(task.files) ? task.files.slice(0, 12) : [],
        errors: num(task.errors),
        assistant: num(task.assistant),
        last: num(task.last),
        tools: task.tools && typeof task.tools === "object" ? task.tools : {},
        cmds: Array.isArray(task.cmds) ? task.cmds.slice(0, 10) : [],
        sum: this.taskSummaryOf(item.sessionId, task.id),
      }));
      return {
        sessionId: item.sessionId,
        title: (session && session.title) || item.title || "",
        addedAt: item.addedAt,
        layout: item.layout || {},
        tracked: Boolean(session),
        tasks,
      };
    });
  }

  /* ---------------------------------------------------------------- 记事簿 */

  notesPath() {
    return join(this.dataDir(), "notes.json");
  }

  loadNotes() {
    if (this.notesCache) return this.notesCache;
    this.notesCache = [];
    try {
      const raw = JSON.parse(readFileSync(this.notesPath(), "utf8"));
      if (raw && Array.isArray(raw.notes)) {
        this.notesCache = raw.notes
          .filter((note) => note && typeof note.id === "string" && isRealDay(note.date))
          .map((note) => ({
            id: note.id,
            date: note.date,
            title: clip(note.title, 80),
            body: clip(note.body, 2000),
            createdAt: num(note.createdAt) || Date.now(),
            updatedAt: num(note.updatedAt) || num(note.createdAt) || Date.now(),
            remindAt: num(note.remindAt) || 0,
            fired: note.fired === true,
            done: note.done === true,
          }));
      }
    } catch {
      this.notesCache = [];
    }
    return this.notesCache;
  }

  saveNotes() {
    try {
      mkdirSync(this.dataDir(), { recursive: true });
      const file = this.notesPath();
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify({ version: 1, notes: this.loadNotes() }), "utf8");
      renameSync(tmp, file);
    } catch {
      // 落盘失败就只留在内存里。
    }
  }

  /** 某个区间里、按日期分组的记事。 */
  notesInRange(fromKey, toKey) {
    const out = {};
    for (const note of this.loadNotes()) {
      if (fromKey && note.date < fromKey) continue;
      if (toKey && note.date > toKey) continue;
      if (!out[note.date]) out[note.date] = [];
      out[note.date].push(this.noteView(note));
    }
    for (const key of Object.keys(out)) {
      out[key].sort((a, b) => b.createdAt - a.createdAt);
    }
    return out;
  }

  noteView(note) {
    return {
      id: note.id,
      date: note.date,
      title: note.title,
      body: note.body,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      remindAt: note.remindAt,
      fired: note.fired,
      done: note.done === true,
    };
  }

  /** 到点还没提醒过的记事（读一次就标记提醒过，避免刷新后又蹦出来）。 */
  dueNotes() {
    const now = Date.now();
    const due = this.loadNotes().filter((note) => note.remindAt > 0 && note.remindAt <= now && !note.fired);
    if (!due.length) return [];
    for (const note of due) note.fired = true;
    this.saveNotes();
    return due.map((note) => this.noteView(note));
  }

  mutateNotes(body) {
    const payload = body && typeof body === "object" ? body : {};
    const action = typeof payload.action === "string" ? payload.action : "";
    const list = this.loadNotes();
    if (action === "add" || action === "update") {

      // 闹钟只能设在未来：设到过去会让它一保存就立刻弹，等于没设。
      const wantedRemind = num(payload.remindAt);
      if (wantedRemind > 0 && wantedRemind < Date.now() - 30_000) {
        return { ok: false, error: "提醒时间要晚于现在" };
      }      if (action === "update") {
        const note = list.find((item) => item.id === payload.id);
        if (!note) return { ok: false, error: "unknown note" };
        if (typeof payload.date === "string" && isRealDay(payload.date)) note.date = payload.date;
        if (payload.title !== undefined) note.title = clip(payload.title, 80);
        if (payload.body !== undefined) note.body = clip(payload.body, 2000);
        if (!note.title && !note.body) return { ok: false, error: "title or body required" };
        if (payload.done !== undefined) note.done = payload.done === true;
        if (payload.remindAt !== undefined) {
          const remindAt = num(payload.remindAt);
          note.remindAt = remindAt > 0 ? remindAt : 0;
          note.fired = false;
        }
        note.updatedAt = Date.now();
      } else {
        const date = typeof payload.date === "string" ? payload.date : "";
        if (!isRealDay(date)) return { ok: false, error: "date=YYYY-MM-DD required" };
        const title = clip(payload.title, 80);
        const text = clip(payload.body, 2000);
        if (!title && !text) return { ok: false, error: "title or body required" };
        const remindAt = num(payload.remindAt);
        list.push({
          id: "note_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          date,
          title: title || clip(text, 40),
          body: text,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          remindAt: remindAt > 0 ? remindAt : 0,
          fired: false,
          done: payload.done === true,
        });
      }
      this.saveNotes();
      return { ok: true, notes: this.notesInRange("", "") };
    }
    if (action === "clear") {
      // 按天清空：右键菜单里「清空」用，整天的记事一次删掉。
      const day = typeof payload.date === "string" ? payload.date : "";
      if (!isRealDay(day)) return { ok: false, error: "date=YYYY-MM-DD required" };
      const next = list.filter((item) => item.date !== day);
      const removed = list.length - next.length;
      this.notesCache = next;
      this.saveNotes();
      return { ok: true, removed, notes: this.notesInRange("", "") };
    }
    if (action === "remove") {
      const id = typeof payload.id === "string" ? payload.id : "";
      const next = list.filter((item) => item.id !== id);
      this.notesCache = next;
      this.saveNotes();
      return { ok: true, notes: this.notesInRange("", "") };
    }
    return { ok: false, error: "unknown action" };
  }

  /* ------------------------------------------------------ 思维导图的小结 */

  taskKey(sessionId, taskId) {
    return sessionId + ":" + String(taskId);
  }

  taskSummaryOf(sessionId, taskId) {
    const row = this.cache.tasksum[this.taskKey(sessionId, taskId)];
    if (!row || typeof row !== "object" || !row.title) return null;
    return {
      title: row.title,
      points: Array.isArray(row.points) ? row.points.slice(0, 4) : [],
      at: num(row.at),
      fp: row.fp || "",
    };
  }

  /** 一步活的事实：提问、动了哪些文件、报错、花了多少步。 */
  taskFacts(task) {
    const files = (Array.isArray(task.files) ? task.files : []).map((file) =>
      String(file).split(/[\\/]/).slice(-2).join("/")
    );
    return [
      "时间：" + (task.day || "") + " " + new Date(num(task.t)).toTimeString().slice(0, 5),
      "这一步的请求：" + clip(task.text, 300),
      "工具调用：" + num(task.calls) + " 次",
      "动过的文件：" + (files.length ? files.slice(0, 10).join("、") : "（没有写文件）"),
      "报错：" + num(task.errors) + " 次",
    ].join("\n");
  }

  async summarizeTask(sessionId, taskId) {
    const key = this.taskKey(sessionId, taskId);
    const pending = this.taskJobs.get(key);
    if (pending) return pending;
    const session = this.cache.sessions[sessionId];
    const task = session && Array.isArray(session.tasks) ? session.tasks.find((item) => String(item.id) === String(taskId)) : null;
    if (!task) return null;
    const job = (async () => {
      const route = await this.resolveModel();
      let title = clip(task.text, 18);
      let points = [];
      if (route) {
        const system =
          "你在帮用户回顾一段 AI 编程对话里的某一步。根据事实，用简体中文输出严格 JSON：{\"title\":\"这一步在做什么（不超过 16 个字）\",\"points\":[\"具体产出 1\",\"具体产出 2\",\"具体产出 3\"]}。" +
          "points 必须是实质性结果（改了哪个模块、加了什么功能、修了什么 bug、跑通了什么），每条不超过 22 字，2-4 条；不要写“运行了命令”“读取了文件”这种过程。只输出 JSON，不要 markdown。";
        const text = await this.generateText(route, system, this.taskFacts(task));
        if (text) {
          const parsed = parseJsonLoose(text);
          if (parsed && typeof parsed.title === "string") {
            title = clip(parsed.title, 40) || title;
            if (Array.isArray(parsed.points)) {
              points = parsed.points
                .filter((point) => typeof point === "string" && point.trim())
                .slice(0, 4)
                .map((point) => clip(point, 60));
            }
          }
        }
      }
      this.cache.tasksum[key] = { title, points, at: Date.now(), fp: String(task.calls) + ":" + task.last };
      this.saveSoon();
      return { title, points };
    })().finally(() => {
      if (this.taskJobs.get(key) === job) this.taskJobs.delete(key);
    });
    this.taskJobs.set(key, job);
    return job;
  }

  /** 给一段对话里还没小结点的那几步排队生成（一次一个，别把接口打爆）。 */
  summarizeTasksFor(sessionId) {
    const session = this.cache.sessions[sessionId];
    if (!session || !Array.isArray(session.tasks)) return { running: false, done: 0, total: 0 };
    if (this.taskRun.running && this.taskRun.sessionId === sessionId) return this.taskRun;
    const missing = session.tasks.filter((task) => !this.taskSummaryOf(sessionId, task.id));
    this.taskRun = { running: true, done: 0, total: missing.length, sessionId, lastError: null };
    (async () => {
      for (const task of missing) {
        try {
          await this.summarizeTask(sessionId, task.id);
        } catch (error) {
          this.taskRun.lastError = String((error && error.message) || error);
        }
        this.taskRun.done += 1;
      }
    })().finally(() => {
      this.taskRun.running = false;
    });
    return this.taskRun;
  }

  taskSummaries(sessionId) {
    const session = this.cache.sessions[sessionId];
    const out = {};
    const tasks = session && Array.isArray(session.tasks) ? session.tasks : [];
    for (const task of tasks) {
      const summary = this.taskSummaryOf(sessionId, task.id);
      if (summary) out[String(task.id)] = summary;
    }
    return { ok: true, sessionId, summaries: out, run: this.taskRun.sessionId === sessionId ? this.taskRun : { running: false, done: 0, total: 0 } };
  }


  /**
   * 全量/增量构建：读取需要更新的会话，按天折叠。
   * - force=true：范围内所有会话都重读（首次构建、手动刷新）。
   * - 否则只读：未缓存的、正在跑的、最近 3 天创建过的会话。
   */
  async refresh(force) {
    if (this.build.running) return;
    this.build.running = true;
    this.build.startedAt = Date.now();
    this.build.lastError = null;
    this.build.done = 0;
    try {
      const list = await this.ctx.sessionQuery.listSessions();
      const records = Array.isArray(list) ? list : [];
      const now = Date.now();
      const todo = [];
      for (const record of records) {
        const header = record && record.header ? record.header : record;
        if (!header || typeof header.id !== "string") continue;
        const cached = this.cache.sessions[header.id];
        const ageDays = num(header.createdAt) ? (now - num(header.createdAt)) / 86_400_000 : 0;
        if (force || !cached || record.live === true || ageDays <= 3) todo.push(record);
      }
      this.build.total = todo.length;
      for (const record of todo) {
        await this.readOne(record);
        this.build.done += 1;
        // 让出事件循环：单个大会话解码很占 CPU，别把整个 Host 卡住。
        await new Promise((resolve) => setImmediate(resolve));
      }
      this.cache.lastBuildAt = Date.now();
      this.prune();
      this.save();
      // 构建完顺手补最近几天的文字总结；失败不吵。
      void this.autoSummarize();
    } catch (error) {
      this.build.lastError = String((error && error.message) || error);
    } finally {
      this.build.running = false;
    }
  }

  async readOne(record) {
    const header = record && record.header ? record.header : record;
    if (!header || typeof header.id !== "string") return;
    const id = header.id;
    let snapshot;
    try {
      snapshot = await this.ctx.sessionQuery.readSession(id);
    } catch {
      // 旧格式 / 重放校验失败：跳过，不影响别的会话。
      return;
    }
    const events = Array.isArray(snapshot && snapshot.events) ? snapshot.events : [];
    const days = {};
    const pending = new Map();
    const isSubagent = Boolean(header.origin === "subagent" || num(header.delegationDepth) > 0);
    for (const event of events) {
      try {
        applyEvent(days, event, pending, id, isSubagent);
      } catch {
        // 单个事件坏掉就跳过。
      }
    }
    let title = "";
    try {
      const read = await this.ctx.sessionQuery.readTitle(id);
      if (typeof read === "string") title = read;
      else if (read && typeof read.title === "string") title = read.title;
    } catch {
      // 标题拿不到就算了。
    }
    const previous = this.cache.sessions[id];
    if (!title && previous && previous.title) title = previous.title;
    const lastEvent = events.length ? events[events.length - 1] : null;
    this.cache.sessions[id] = {
      id,
      title,
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      createdAt: num(header.createdAt),
      parentSession: header.parentSession || null,
      origin: header.origin || null,
      agentPreset: header.agentPreset || null,
      sub: isSubagent,
      seq: lastEvent && typeof lastEvent.seq === "number" ? lastEvent.seq : 0,
      analyzedAt: Date.now(),
      tasks: buildTasks(events, id),
      days,
    };
  }

  /* ---------------------------------------------------------------- live */

  onSessionEvent(first, second) {
    // 监听器拿到的两个参数顺序可能是 (session, event) 也可能是 (event, session)，
    // 直接按形状认：事件有 type/time，会话有 header。
    const looksLikeEvent = (value) => Boolean(value) && typeof value.type === "string" && typeof value.time === "number";
    const event = looksLikeEvent(first) ? first : second;
    const session = looksLikeEvent(first) ? second : first;
    if (!looksLikeEvent(event)) return;
    const header = session && session.header ? session.header : session;
    const id = header && typeof header.id === "string" ? header.id : null;
    if (!id) return;

    let entry = this.cache.sessions[id];
    const isSubagent = Boolean(header && (header.origin === "subagent" || num(header.delegationDepth) > 0));
    if (!entry) {
      entry = {
        id,
        title: "",
        cwd: header && typeof header.cwd === "string" ? header.cwd : "",
        createdAt: num(header && header.createdAt),
        parentSession: (header && header.parentSession) || null,
        origin: (header && header.origin) || null,
        agentPreset: (header && header.agentPreset) || null,
        sub: isSubagent,
        seq: 0,
        analyzedAt: Date.now(),
        days: {},
      };
      this.cache.sessions[id] = entry;
    }
    if (typeof event.seq === "number" && event.seq <= (entry.seq || 0)) return;
    if (typeof event.seq === "number") entry.seq = event.seq;

    try {
      applyEvent(entry.days, event, this.pendingArgs, id, isSubagent === true || entry.sub === true);
    } catch {
      return;
    }
    if (event.type === "session/title" && event.data && typeof event.data.title === "string") {
      entry.title = event.data.title;
    }
    if (this.pendingArgs.size > 400) this.pendingArgs.clear();
    this.saveSoon();
  }

  /* ---------------------------------------------------------------- 查询 */

  /** 把某一天所有会话的汇总并成一天的数据。 */
  dayOf(key, onlySession) {
    const out = {
      key,
      prompts: [],
      files: [],
      cmds: [],
      errs: [],
      tools: {},
      sessions: [],
      models: {},
      assistant: 0,
      errors: 0,
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cost: 0,
      first: 0,
      last: 0,
      activeMs: 0,
      blocks: 0,
      nightEvents: 0,
      sub: { prompts: 0, assistant: 0, errors: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0, sessions: 0 },
    };
    const seenFiles = new Map();
    for (const session of Object.values(this.cache.sessions)) {
      if (!session || !session.days) continue;
      if (onlySession && session.id !== onlySession) continue;
      const day = session.days[key];
      if (!day) continue;
      const isSub = session.sub === true;
      out.sessions.push({
        id: session.id,
        title: session.title || "",
        cwd: session.cwd || "",
        origin: session.origin || null,
        sub: isSub,
        calls: num(day.calls),
        errors: num(day.errors),
        input: num(day.input),
        output: num(day.output),
        cacheRead: num(day.cacheRead),
        cost: num(day.cost),
        activeMs: num(day.activeMs),
      });
      if (isSub) out.sub.sessions += 1;
      for (const item of day.prompts || []) out.prompts.push(item);
      for (const cmd of day.cmds || []) out.cmds.push(cmd);
      for (const err of day.errs || []) out.errs.push(err);
      for (const file of day.files || []) {
        const seen = seenFiles.get(file.path);
        if (!seen) {
          seenFiles.set(file.path, file);
          out.files.push(file);
        } else if (file.t < seen.t) {
          seen.t = file.t;
          seen.tool = file.tool;
        }
      }
      for (const tool of Object.keys(day.tools || {})) {
        out.tools[tool] = (out.tools[tool] || 0) + num(day.tools[tool]);
      }
      out.assistant += num(day.assistant);
      out.errors += num(day.errors);
      out.calls += num(day.calls);
      out.input += num(day.input);
      out.output += num(day.output);
      out.cacheRead += num(day.cacheRead);
      out.cost += num(day.cost);
      out.activeMs += num(day.activeMs);
      out.blocks += num(day.blocks);
      out.nightEvents += num(day.nightEvents);
      for (const prop of ["prompts", "assistant", "errors", "calls", "input", "output", "cacheRead", "cost"]) {
        out.sub[prop] += num(day.sub && day.sub[prop]);
      }
      for (const [model, row] of Object.entries(day.models || {})) {
        const target = out.models[model] || (out.models[model] = { calls: 0, input: 0, output: 0, cacheRead: 0, cost: 0 });
        target.calls += num(row.calls);
        target.input += num(row.input);
        target.output += num(row.output);
        target.cacheRead += num(row.cacheRead);
        target.cost += num(row.cost);
      }
      if (day.first && (!out.first || day.first < out.first)) out.first = day.first;
      if (day.last && day.last > out.last) out.last = day.last;
    }
    out.prompts.sort((a, b) => a.t - b.t);
    out.cmds.sort((a, b) => a.t - b.t);
    out.files.sort((a, b) => a.t - b.t);
    if (out.prompts.length > 80) out.prompts = out.prompts.slice(-80);
    if (out.cmds.length > 40) out.cmds = out.cmds.slice(-40);
    out.errs.sort((a, b) => b.t - a.t);
    if (out.errs.length > 40) out.errs = out.errs.slice(0, 40);
    if (out.files.length > 120) out.files = out.files.slice(-120);
    if (out.sessions.length > 24) out.sessions = out.sessions.slice(0, 24);
    out.sessions.sort((a, b) => b.input + b.output + b.cacheRead - (a.input + a.output + a.cacheRead));
    out.hours = Math.round((out.activeMs / 3_600_000) * 10) / 10;
    out.errorRate = out.calls > 0 ? Math.round((out.errors / out.calls) * 1000) / 10 : 0;
    const modelKeys = Object.keys(out.models);
    if (modelKeys.length > 6) {
      const kept = modelKeys
        .sort((a, b) => out.models[b].cost + out.models[b].input - (out.models[a].cost + out.models[a].input))
        .slice(0, 6);
      const trimmed = {};
      for (const key of kept) trimmed[key] = out.models[key];
      out.models = trimmed;
    }
    out.summary = this.summaryFor(key, fingerprintOf(out), onlySession);
    return out;
  }

  /* ---------------------------------------------------------------- 总结 */

  summaryFor(key, fp, onlySession) {
    const cacheKey = onlySession ? key + "|" + onlySession : key;
    const cached = this.cache.summaries[cacheKey];
    if (!cached || typeof cached.text !== "string" || !cached.text) return null;
    return {
      text: cached.text,
      at: num(cached.at),
      model: cached.model || "rule",
      stale: Boolean(fp) && cached.fp !== fp,
    };
  }

  llmService() {
    try {
      return this.ctx.get("llm");
    } catch {
      return undefined;
    }
  }

  /** 懒解析一次“用哪个 provider/model 写总结”，解析不到就永远走规则摘要。 */
  async resolveModel() {
    if (this.modelRoute) return this.modelRoute;
    const llm = this.llmService();
    if (!llm || typeof llm.listProviders !== "function" || typeof llm.stream !== "function") return null;
    try {
      const providers = await llm.listProviders();
      const list = Array.isArray(providers) ? providers : [];
      if (!list.length) return null;
      const preferred = list.find((p) => p && p.id === "deepseek-account") || list[0];
      if (!preferred || typeof preferred.id !== "string") return null;
      let models = [];
      try {
        models = await llm.listModels(preferred.id);
      } catch {
        models = [];
      }
      const catalog = Array.isArray(models) ? models.filter((m) => m && typeof m.id === "string") : [];
      const pick = catalog.find((m) => /flash/i.test(m.id)) || catalog[0];
      if (!pick) return null;
      this.modelRoute = { provider: preferred.id, model: pick.id };
      return this.modelRoute;
    } catch {
      return null;
    }
  }

  async generateText(route, system, userText) {
    const llm = this.llmService();
    if (!llm || typeof llm.stream !== "function") return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SUMMARY_MODEL_TIMEOUT_MS);
    try {
      const stream = llm.stream({
        provider: route.provider,
        model: route.model,
        system,
        messages: [{ role: "user", content: [{ type: "text", text: userText }] }],
        maxTokens: 400,
        temperature: 0.2,
        signal: controller.signal,
      });
      let text = "";
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== "object") continue;
        if (chunk.type === "text-delta" && typeof chunk.text === "string") text += chunk.text;
        if (chunk.type === "finish") {
          const reason = chunk.reason && chunk.reason.kind;
          if (reason === "error" || reason === "aborted") return text.trim() || null;
        }
      }
      return text.trim() || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 把一天的汇总压成一段给模型看的事实清单（也用于规则摘要）。 */
  factsFor(key, day) {
    const lines = [];
    lines.push("日期：" + key);
    const titles = (day.sessions || [])
      .slice(0, 8)
      .map((s) => (s.title ? s.title : "未命名会话 " + String(s.id).slice(-6)))
      .filter(Boolean);
    if (titles.length) lines.push("这天的对话：" + titles.join("；"));
    if (day.prompts.length) {
      lines.push("用户说过的话（按时间）：");
      for (const item of day.prompts.slice(-24)) lines.push("- " + clip(item.text, 160));
    }
    if (day.files.length) {
      lines.push("改过的文件：");
      for (const item of day.files.slice(-24)) lines.push("- " + clip(item.path, 150));
    }
    if (day.cmds.length) {
      lines.push("跑过的命令：");
      for (const item of day.cmds.slice(-10)) lines.push("- " + clip(item.cmd, 110));
    }
    const tools = Object.keys(day.tools || {})
      .sort((a, b) => day.tools[b] - day.tools[a])
      .slice(0, 8)
      .map((tool) => tool + "×" + day.tools[tool]);
    if (tools.length) lines.push("工具调用：" + tools.join("，"));
    lines.push(
      "统计：对话 " +
        day.sessions.length +
        " 段，工具调用 " +
        day.calls +
        " 次，改文件 " +
        day.files.length +
        " 个，命令 " +
        day.cmds.length +
        " 条，报错 " +
        day.errors +
        " 次，token 输入 " +
        day.input +
        " / 输出 " +
        day.output,
    );
    return lines.join("\n").slice(0, 6000);
  }

  /** 模型不可用时的兜底：直接从事实拼一句人话。 */
  ruleSummary(day) {
    const parts = [];
    const titles = (day.sessions || []).slice(0, 2).map((s) => s.title).filter(Boolean);
    if (titles.length) parts.push("在「" + titles.join("」「") + "」里");
    if (day.prompts.length) parts.push("提了 " + day.prompts.length + " 次需求");
    if (day.files.length) parts.push("改了 " + day.files.length + " 个文件");
    if (day.cmds.length) parts.push("跑了 " + day.cmds.length + " 条命令");
    if (day.calls) parts.push("工具调用 " + day.calls + " 次");
    const head = parts.length ? "这一天" + parts.join("，") + "。" : "这一天没有留下可总结的动静。";
    const first = day.prompts.length ? clip(day.prompts[day.prompts.length - 1].text, 80) : "";
    return first ? head + "最后在说：" + first : head;
  }

  async summarizeDay(key, force, onlySession = "") {
    if (!isRealDay(key)) return null;
    // 专注模式下的总结只针对那一段对话，缓存键也分开，不覆盖这一天的整体总结。
    const cacheKey = onlySession ? key + "|" + onlySession : key;
    const pending = this.summaryJobs.get(cacheKey);
    if (pending && !force) return pending;
    const job = (async () => {
      const day = this.dayOf(key, onlySession);
      if (!day.prompts.length && !day.files.length && !day.cmds.length && !day.calls) {
        return { text: "", at: Date.now(), model: "empty", stale: false };
      }
      const fp = fingerprintOf(day);
      const cached = this.cache.summaries[cacheKey];
      if (!force && cached && cached.fp === fp && cached.text && cached.model !== "rule") {
        return this.summaryFor(key, fp, onlySession);
      }

      const system =
        "你在帮用户回顾他这一天在 DeepSeek Harness（一个 AI 编程工作台）里做了什么。只依据给定事实，用简体中文写 2-3 句总结（总共不超过 120 字），说清做了什么、涉及哪个项目或哪些文件、结果如何。不要寒暄，不要列表，不要 markdown，不要复述每一条命令。";
      const route = await this.resolveModel();
      let text = null;
      let model = "rule";
      if (route) {
        text = await this.generateText(route, system, this.factsFor(key, day));
        if (text) {
          text = clip(text, SUMMARY_TEXT_MAX);
          model = route.provider + "/" + route.model;
        }
      }
      if (!text) text = clip(this.ruleSummary(day), SUMMARY_TEXT_MAX);
      this.cache.summaries[cacheKey] = { text, at: Date.now(), fp, model };
      this.saveSoon();
      return this.summaryFor(key, fp, onlySession);
    })().finally(() => {
      if (this.summaryJobs.get(cacheKey) === job) this.summaryJobs.delete(cacheKey);
    });
    this.summaryJobs.set(cacheKey, job);
    return job;
  }

  /** 构建完成后顺手给最近几天补上总结（只补缺的，不重复花钱）。 */
  async autoSummarize() {
    const now = Date.now();
    const keys = [];
    for (let index = 0; index < SUMMARY_AUTO_DAYS; index += 1) keys.push(dayKeyOf(now - index * 86_400_000));
    for (const key of keys) {
      try {
        const day = this.dayOf(key);
        if (!day.prompts.length && !day.files.length && !day.cmds.length && !day.calls) continue;
        const cached = this.cache.summaries[key];
        if (cached && cached.text && cached.fp === fingerprintOf(day) && cached.model !== "rule") continue;
        // 已经有总结、只是数据又长了：不急着重写（10 分钟内不重复花钱），留给用户点「重新总结」。
        if (cached && cached.text && Date.now() - num(cached.at) < 600_000) continue;
        await this.summarizeDay(key, false);
      } catch {
        // 单天失败不影响别的天。
      }
    }
  }

  summary(fromKey, toKey, onlySession) {
    const days = {};
    if (fromKey && toKey) {
      const from = new Date(fromKey + "T00:00:00").getTime();
      // 含 toKey 当天整天：用次日零点减 1ms，否则范围最后一天（12:00 的取样点）会被漏掉。
      const to = new Date(toKey + "T00:00:00").getTime() + 86_400_000 - 1;
      for (const session of Object.values(this.cache.sessions)) {
        if (!session || !session.days) continue;
        for (const key of Object.keys(session.days)) {
          const ts = new Date(key + "T12:00:00").getTime();
          if (ts < from || ts > to) continue;
          if (days[key]) continue;
          const day = this.dayOf(key, onlySession);
          // 专注模式只保留“这段对话真的干过活”的日子，免得月历上一片空格子。
          if (onlySession && !day.prompts.length && !day.calls && !day.files.length) continue;
          days[key] = day;
        }
      }
    }
    return {
      ok: true,
      today: dayKeyOf(Date.now()),
      generatedAt: Date.now(),
      sessionsTotal: Object.keys(this.cache.sessions).length,
      progress: {
        running: this.build.running,
        done: this.build.done,
        total: this.build.total,
        lastError: this.build.lastError,
        lastBuildAt: this.cache.lastBuildAt,
      },
      days,
    };
  }

  /* ---------------------------------------------------------------- HTTP */

  async handle(req, res) {
    let url;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      this.send(res, 400, { ok: false, error: "bad url" });
      return;
    }
    const path = url.pathname;
    const isRead = req.method === "GET" || req.method === "HEAD";
    const writable = new Set([API_PREFIX + "/focus", API_PREFIX + "/notes", API_PREFIX + "/tasks-summary"]);
    if (!isRead && !writable.has(path)) {
      this.send(res, 405, { ok: false, error: "method not allowed" });
      return;
    }

    if (path === API_PREFIX + "/icon") {
      // 插件图标：主面板标题前和列表里都用这里这张图。
      try {
        const icon = readFileSync(new URL("../icon.png", import.meta.url));
        res.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=86400" });
        res.end(icon);
      } catch {
        this.send(res, 404, { ok: false, error: "icon missing" });
      }
      return;
    }
    if (path === API_PREFIX + "/notes") {
      if (!isRead) {
        const body = await this.readBody(req);
        this.send(res, 200, this.mutateNotes(body));
        return;
      }
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      this.send(res, 200, { ok: true, notes: this.notesInRange(from, to) });
      return;
    }
    if (path === API_PREFIX + "/notes/due") {
      this.send(res, 200, { ok: true, notes: this.dueNotes() });
      return;
    }
    if (path === API_PREFIX + "/task") {
      const sessionId = url.searchParams.get("session") || "";
      // 查询参数永远是字符串，这里不能用 num()（它只认数字，会全变成 0）。
      const stamp = Number(url.searchParams.get("t")) || 0;
      const session = this.cache.sessions[sessionId];
      const tasks = session && Array.isArray(session.tasks) ? session.tasks : [];
      let found = null;
      for (const task of tasks) {
        if (num(task.t) === stamp || num(task.id) === stamp) {
          found = task;
          break;
        }
      }
      if (!found) {
        this.send(res, 404, { ok: false, error: "task not found" });
        return;
      }
      this.send(res, 200, {
        ok: true,
        sessionId,
        sessionTitle: (session && session.title) || "",
        task: {
          id: num(found.id),
          t: num(found.t),
          day: found.day,
          text: found.text || "",
          calls: num(found.calls),
          files: Array.isArray(found.files) ? found.files.slice(0, 24) : [],
          cmds: Array.isArray(found.cmds) ? found.cmds.slice(0, 12) : [],
          fileEvents: Array.isArray(found.fileEvents) ? found.fileEvents.slice(-40) : [],
          cmdEvents: Array.isArray(found.cmdEvents) ? found.cmdEvents.slice(-24) : [],
          tools: found.tools && typeof found.tools === "object" ? found.tools : {},
          errors: num(found.errors),
          assistant: num(found.assistant),
          last: num(found.last),
        },
      });
      return;
    }

    if (path === API_PREFIX + "/tasks-summary") {
      const sessionId = url.searchParams.get("session") || "";
      if (!isRead) {
        const body = await this.readBody(req);
        const target = (body && typeof body.session === "string" && body.session) || sessionId;
        this.send(res, 200, { ok: true, run: this.summarizeTasksFor(target), ...this.taskSummaries(target) });
        return;
      }
      this.send(res, 200, this.taskSummaries(sessionId));
      return;
    }

    if (path === API_PREFIX + "/focus") {
      if (!isRead) {
        const body = await this.readBody(req);
        this.send(res, 200, this.mutateFocus(body));
        return;
      }
      this.send(res, 200, { ok: true, items: this.focusItems(), choices: this.sessionChoices() });
      return;
    }
    if (path === API_PREFIX + "/sessions") {
      this.send(res, 200, { ok: true, sessions: this.sessionChoices() });
      return;
    }
    if (path === API_PREFIX + "/summary") {
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const only = url.searchParams.get("session") || null;
      this.maybeRefresh(false);
      this.send(res, 200, this.summary(from, to, only));
      return;
    }
    if (path === API_PREFIX + "/day") {
      const key = url.searchParams.get("date");
      const only = url.searchParams.get("session") || null;
      if (!key || !isRealDay(key)) {
        this.send(res, 400, { ok: false, error: "date=YYYY-MM-DD required" });
        return;
      }
      this.maybeRefresh(false);
      this.send(res, 200, { ok: true, day: this.dayOf(key, only) });
      return;
    }
    if (path === API_PREFIX + "/refresh") {
      this.maybeRefresh(true);
      this.send(res, 200, { ok: true, progress: { running: this.build.running, done: this.build.done, total: this.build.total } });
      return;
    }
    if (path === API_PREFIX + "/reveal") {
      const target = url.searchParams.get("path") || "";
      const result = this.revealFile(target);
      this.send(res, result.ok ? 200 : 400, result);
      return;
    }
    if (path === API_PREFIX + "/summarize") {
      const key = url.searchParams.get("date");
      if (!key || !isRealDay(key)) {
        this.send(res, 400, { ok: false, error: "date=YYYY-MM-DD required" });
        return;
      }
      const force = url.searchParams.get("force") === "1";
      const only = url.searchParams.get("session") || "";
      const summary = await this.summarizeDay(key, force, only);
      this.send(res, 200, { ok: true, day: key, summary });
      return;
    }
    this.send(res, 404, { ok: false, error: "not found" });
  }

  /** 只允许定位缓存里记录过的文件：不接受任意路径。 */
  knowsFile(target) {
    const wanted = String(target).toLowerCase();
    if (!wanted) return false;
    for (const session of Object.values(this.cache.sessions || {})) {
      const days = session && session.days;
      if (!days) continue;
      for (const day of Object.values(days)) {
        for (const file of (day && day.files) || []) {
          if (file && typeof file.path === "string" && file.path.toLowerCase() === wanted) return true;
        }
      }
    }
    return false;
  }

  revealFile(rawPath) {
    const target = typeof rawPath === "string" ? rawPath.trim() : "";
    if (!target) return { ok: false, error: "path required" };
    if (!this.knowsFile(target)) return { ok: false, error: "not a file this calendar recorded" };
    if (!existsSync(target)) return { ok: false, error: "file no longer exists" };
    try {
      if (process.platform === "win32") {
        // explorer.exe 只认带引号的 /select,<path>，而且得经 cmd start 转发一层；
        // 直接把 /select,C:\a b\c.js 塞进 spawn 会被它当成无效参数、只弹「文档」。
        spawn("cmd.exe", ["/c", "start", '""', "explorer.exe", '/select,"' + target + '"'], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          windowsVerbatimArguments: true,
        }).unref();
      } else if (process.platform === "darwin") {
        spawn("open", ["-R", target], { detached: true, stdio: "ignore" }).unref();
      } else {
        spawn("xdg-open", [dirname(target)], { detached: true, stdio: "ignore" }).unref();
      }
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  maybeRefresh(force) {
    if (this.build.running) return;
    const stale = !this.cache.lastBuildAt || Date.now() - this.cache.lastBuildAt > REFRESH_MIN_MS;
    if (force || stale) {
      // 不阻塞 HTTP 响应：构建在后台进行，客户端靠 progress 轮询。
      void this.refresh(Boolean(force));
    }
  }

  send(res, status, body) {
    try {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
    } catch {
      try {
        res.destroy();
      } catch {
        // ignore
      }
    }
  }
}

export function apply(ctx) {
  const calendar = new DailyCalendar(ctx);
  calendar.load();

  ctx.effect(() => {
    ctx.on("session/event", (first, second) => {
      try {
        calendar.onSessionEvent(first, second);
      } catch {
        // live 增量失败不影响已有数据；下次全量刷新会补上。
      }
    });
  });

  ctx.effect(() => {
    return () => {
      if (calendar.saveTimer) {
        clearTimeout(calendar.saveTimer);
        calendar.saveTimer = null;
      }
      calendar.save();
    };
  });

  // webServer 不放进 inject：那样插件会一直等它，headless 会话里会卡在 pending。
  // 但也不能「apply 时拿不到就算了」——启动顺序不保证它在 apply 前就绪，
  // 那样开机后接口全是 404（症状：面板显示「读不到数据」）。用 ctx.inject 等它就绪再挂路由。
  ctx.inject(["webServer"], (webCtx) => {
    let web;
    try {
      web = webCtx.get("webServer");
    } catch {
      web = undefined;
    }
    if (!web || typeof web.register !== "function") return;
    webCtx.effect(() => {
      const off = web.register({
        kind: "prefix",
        path: API_PREFIX,
        handler: (req, res) => calendar.handle(req, res),
      });
      return () => {
        if (typeof off === "function") off();
      };
    });
  });

  return calendar;
}

