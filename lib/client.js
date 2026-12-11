/**
 * 日历墙 · Client 半
 *
 * 加载约定见 DSH 客户端模块表：本文件是普通脚本，只向 window.__ModuleLoader__
 * 注册工厂；真正的副作用（注册 slot、注入 CSS）都发生在 factory 里。
 */
window.__ModuleLoader__.load({
  id: "dsh-calendar-wall",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var react = require("react");
    var h = react.createElement;
    var useState = react.useState;
    var useEffect = react.useEffect;
    var useMemo = react.useMemo;
    var useRef = react.useRef;

    var PANEL_ID = "daily-calendar";
    var API = "/daily-calendar/api/summary";
    var DAY_API = "/daily-calendar/api/day";
    var FOCUS_API = "/daily-calendar/api/focus";
    var NOTES_API = "/daily-calendar/api/notes";
    var NOTES_DUE_API = "/daily-calendar/api/notes/due";
    var TASKS_API = "/daily-calendar/api/tasks-summary";
    var TASK_API = "/daily-calendar/api/task";
    var SUMMARY_API = "/daily-calendar/api/summarize";
var REVEAL_API = "/daily-calendar/api/reveal";
    var STYLE_ID = "dsh-calendar-wall-style";
    var WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
    var WEEKDAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    var MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    /** 宽松数字：接口里时间戳可能是字符串/缺省，别让 NaN 漏进排序。 */
    function num(value) {
      var n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }

    /** apply 时留下的 ctx：点“打开对话”要借它拿 uiWorkspace。 */
    var runtimeCtx = null;

    /* ------------------------------------------------------------ 设置项 */

    var SETTINGS_KEY = "dcw-settings";
    var SETTINGS_DEFAULTS = { density: "roomy", animation: true, autoSummary: true, mapHeight: "normal", language: "zh" };

    function loadSettings() {
      var out = Object.assign({}, SETTINGS_DEFAULTS);
      try {
        var raw = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}");
        if (raw && typeof raw === "object") {
          if (raw.density === "tight" || raw.density === "roomy") out.density = raw.density;
          if (typeof raw.animation === "boolean") out.animation = raw.animation;
          if (typeof raw.autoSummary === "boolean") out.autoSummary = raw.autoSummary;
          if (raw.language === "en" || raw.language === "zh") out.language = raw.language;
        }
      } catch {
        // 读不到就用默认值。
      }
      return out;
    }

    function saveSettings(next) {
      try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // localStorage 满了也不该影响界面。
      }
    }

    /**
     * 点「你说的话」里的一句：先打开那段对话，再把视野挪到这句话上。
     *
     * DSH 没有「打开到某一条消息」的 API，所以做法是：按 seq 先把那段历史读到本地
     * （loadThrough），再在对话区里按这句话的字面文本找节点，scrollIntoView + 短暂高亮。
     * 找不到就停在对话里 —— 至少会话是对的，不会跳错地方。
     */
    function openChatAt(sessionId, seq, text) {
      if (!sessionId) return;
      openChat(sessionId);
      if (!text) return;
      var sessions = null;
      try {
        sessions = runtimeCtx ? runtimeCtx.get("sessions") : null;
      } catch {
        sessions = null;
      }
      var loading = Promise.resolve();
      if (sessions && typeof sessions.retain === "function" && num(seq) > 0) {
        try {
          var ref = sessions.retain(sessionId, { source: "controllerOperation" });
          loading = Promise.resolve(ref.ready)
            .then(function (binding) {
              return binding && binding.session && typeof binding.session.loadThrough === "function"
                ? binding.session.loadThrough(seq)
                : null;
            })
            .catch(function () {
              return null;
            })
            .then(function () {
              try {
                ref.release();
              } catch {
                // ignore
              }
            });
        } catch {
          loading = Promise.resolve();
        }
      }
      loading.then(function () {
        revealText(text);
      });
    }

    var FLASH_STYLE = "outline:2px solid var(--dcw-accent);outline-offset:3px;border-radius:10px;transition:outline-color .2s ease;";

    /** 在对话区里按文本找这句话：只认完整包含前 28 个字的文本节点，找到就滚过去闪一下。 */
    function revealText(text) {
      var needle = String(text || "").replace(/\s+/g, " ").trim().slice(0, 28);
      if (!needle || typeof document === "undefined") return;
      var tries = 0;
      function walk() {
        tries += 1;
        var found = null;
        try {
          var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode: function (node) {
              if (!node || !node.nodeValue) return NodeFilter.FILTER_REJECT;
              var value = node.nodeValue.replace(/\s+/g, " ").trim();
              if (!value || value.length < 6) return NodeFilter.FILTER_REJECT;
              if (value.indexOf(needle) < 0) return NodeFilter.FILTER_REJECT;
              // 跳过我们自己的面板（日历墙里的同文列表）。
              var host = node.parentElement;
              if (host && host.closest && host.closest(".dcw-root,.dcw-piecard,.dcw-bell-layer")) return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_ACCEPT;
            },
          });
          found = walker.nextNode();
        } catch {
          found = null;
        }
        if (found && found.parentElement) {
          var el = found.parentElement;
          try {
            el.scrollIntoView({ block: "center", behavior: "smooth" });
          } catch {
            el.scrollIntoView();
          }
          var previous = el.getAttribute("style") || "";
          el.setAttribute("style", previous + ";" + FLASH_STYLE);
          setTimeout(function () {
            el.setAttribute("style", previous);
          }, 1800);
          return;
        }
        if (tries < 14) setTimeout(walk, 240);
      }
      setTimeout(walk, 260);
    }

    /**
     * 饼图目标存在这里而不是面板 state 里：面板卸载 / 滚动都不该影响浮窗，
     * 浮窗本体挂在 shell.overlay（框架级浮层），这样不会和滚动容器互相穿模。
     */
    var pieStore = {
      target: null,
      subs: [],
      set: function (target) {
        this.target = target || null;
        for (var i = 0; i < this.subs.length; i += 1) {
          try {
            this.subs[i](this.target);
          } catch {
            // 单个订阅者出错不影响其它订阅者。
          }
        }
      },
      subscribe: function (fn) {
        var store = this;
        store.subs.push(fn);
        return function () {
          var at = store.subs.indexOf(fn);
          if (at >= 0) store.subs.splice(at, 1);
        };
      },
    };

    function PieLayer() {
      var [target, setTarget] = useState(pieStore.target);
      useEffect(function () {
        return pieStore.subscribe(setTarget);
      }, []);
      if (!target) return null;
      return h(PieCard, {
        key: target.sessionId + "-" + target.t,
        sessionId: target.sessionId,
        t: target.t,
        onClose: function () {
          pieStore.set(null);
        },
      });
    }

    function openChat(sessionId) {
      if (!sessionId || !runtimeCtx) return;
      try {
        var workspace = runtimeCtx.get("uiWorkspace");
        if (workspace && typeof workspace.openSession === "function") workspace.openSession(sessionId);
      } catch {
        // 拿不到导航服务就什么都不做，别把面板搞崩。
      }
    }

    /* ------------------------------------------------------------ 小工具 */

    function pad2(n) {
      return n < 10 ? "0" + n : String(n);
    }

    function keyOfDate(date) {
      return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
    }

    function parseKey(key) {
      var parts = String(key || "").split("-");
      return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12, 0, 0);
    }

    function weekdayOf(date) {
      return "周" + WEEKDAYS[(date.getDay() + 6) % 7];
    }

    function monthRange(year, month) {
      // month: 0-11。返回整月可见的 6 周范围（周一开头）。
      var first = new Date(year, month, 1, 12, 0, 0);
      var offset = (first.getDay() + 6) % 7;
      var start = new Date(year, month, 1 - offset, 12, 0, 0);
      var last = new Date(year, month + 1, 0, 12, 0, 0);
      var tail = (7 - ((last.getDay() + 6) % 7) - 1) % 7;
      var end = new Date(year, month + 1, 1 + tail, 12, 0, 0);
      return { start: start, end: end, from: keyOfDate(start), to: keyOfDate(end) };
    }

    function clockOf(ts) {
      var d = new Date(ts);
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }

    function shortPath(path) {
      var s = String(path || "");
      if (s.length <= 64) return s;
      var parts = s.split(/[\\/]/);
      if (parts.length < 3) return "…" + s.slice(-60);
      return parts[0] + "…" + parts.slice(-2).join("/");
    }

    function cs(...parts) {
      return parts.filter(Boolean).join(" ");
    }

    function scoreOf(day) {
      if (!day) return 0;
      return (
        (day.prompts ? day.prompts.length : 0) * 4 +
        (day.files ? day.files.length : 0) * 3 +
        (day.cmds ? day.cmds.length : 0) * 1.5 +
        (day.calls || 0) * 0.3 +
        (day.assistant || 0) * 0.15
      );
    }

    function heatAlpha(level) {
      if (level <= 0) return 0;
      if (level === 1) return 8;
      if (level === 2) return 16;
      if (level === 3) return 27;
      return 38;
    }

    /** 钱：小于 1 分钱也别显示成 0。 */
    function moneyOf(v) {
      var x = Number(v) || 0;
      if (x <= 0) return "0";
      if (x < 0.01) return "<0.01";
      return x < 1 ? x.toFixed(2) : x.toFixed(1);
    }

    /** token 量：1.2M / 533k / 812。 */
    function tokensOf(v) {
      var x = Number(v) || 0;
      if (x >= 1e6) return (x / 1e6).toFixed(2) + "M";
      if (x >= 1e3) return Math.round(x / 1e3) + "k";
      return String(Math.round(x));
    }

    /** 专注时长：不到甲小时就说几分钟。 */
    function hoursOf(day) {
      var ms = Number(day && day.activeMs) || 0;
      if (ms < 3_600_000) return Math.max(ms > 0 ? 1 : 0, Math.round(ms / 60_000)) + "m";
      return (Math.round((ms / 3_600_000) * 10) / 10) + "h";
    }

    function animOn() {
      try {
        const raw = JSON.parse(localStorage.getItem("dcw.settings") || "{}");
        return raw.animation !== false;
      } catch (e) {
        return true;
      }
    }

    function Stat(props) {
      var raw = String(props.value);
      var m = /^([¥$]?)(\d+(?:\.\d+)?)(.*)$/.exec(raw);
      var numeric = m ? Number(m[2]) : null;
      var prefix = m ? m[1] : "";
      var suffix = m ? m[3] : "";
      var decimals = m && m[2].indexOf(".") >= 0 ? m[2].split(".")[1].length : 0;
      var [shown, setShown] = useState(numeric === null ? raw : prefix + (0).toFixed(decimals) + suffix);
      useEffect(
        function () {
          if (numeric === null || !animOn()) {
            setShown(raw);
            return undefined;
          }
          var raf = 0;
          var t0 = 0;
          function tick(ts) {
            if (!t0) t0 = ts;
            var p2 = Math.min(1, (ts - t0) / 420);
            var eased = 1 - Math.pow(1 - p2, 3);
            setShown(prefix + (numeric * eased).toFixed(decimals) + suffix);
            if (p2 < 1) raf = requestAnimationFrame(tick);
          }
          raf = requestAnimationFrame(tick);
          return function () {
            cancelAnimationFrame(raf);
          };
        },
        [raw, numeric]
      );
      return h(
        "span",
        { className: "dcw-stat", title: props.title || null },
        h("span", { className: "dcw-stat-v" }, numeric === null ? raw : shown),
        h("span", { className: "dcw-stat-k" }, props.label)
      );
    }

    function EmptyHint(props) {
      return h("div", { className: "dcw-empty" }, props.children);
    }

    /* ------------------------------------------------------------ 主面板 */

    function CalendarPanel() {
      var now = new Date();
      var [cursor, setCursor] = useState({ y: now.getFullYear(), m: now.getMonth() });
      var [selected, setSelected] = useState(keyOfDate(now));
      var [data, setData] = useState(null);
      var [error, setError] = useState("");
      var [focus, setFocus] = useState({ items: [], choices: [] });
      var [activeSession, setActiveSession] = useState("");
      var [pickerOpen, setPickerOpen] = useState(false);
      var [chipsMore, setChipsMore] = useState(false);
      var [viewMode, setViewMode] = useState("month");
      var [mapFull, setMapFull] = useState(false);
      // 思维导图分两档：贴底（默认）和往下拉高一截（双击切换，带高度动画）。
      var [mapGrow, setMapGrow] = useState(false);
      // 总结栏换日：先把旧的一页淡出，再让新的一页从右边滑进来。
      var [swapKey, setSwapKey] = useState(selected);
      var [swapOut, setSwapOut] = useState(false);
      var [peekDay, setPeekDay] = useState("");
      var [notes, setNotes] = useState({});
      var [notesDate, setNotesDate] = useState("");
      var [notesTick, setNotesTick] = useState(0);
      var [taskSums, setTaskSums] = useState({});
      var [taskRun, setTaskRun] = useState({ running: false, done: 0, total: 0 });
      var [settings, setSettings] = useState(loadSettings);
      var [settingsOpen, setSettingsOpen] = useState(false);
      // 右键菜单：{ key, x, y }；清空确认单开一个状态。
      var [ctxMenu, setCtxMenu] = useState(null);
      var [clearAsk, setClearAsk] = useState("");
      // 弹窗出场动画：先标 out 再卸载（240ms），关掉动效时直接卸。
      var [outMap, setOutMap] = useState({});
      var [query, setQuery] = useState("");
      var lang = settings.language === "en" ? "en" : "zh";
      var L = function (key, vars) {
        return tr(lang, key, vars);
      };

      function patchSettings(patch) {
        setSettings(function (prev) {
          var next = Object.assign({}, prev, patch || {});
          saveSettings(next);
          return next;
        });
      }

      function withExit(name, close) {
        if (!settings.animation) {
          close();
          return;
        }
        setOutMap(function (prev) {
          var next = Object.assign({}, prev);
          next[name] = true;
          return next;
        });
        setTimeout(function () {
          close();
          setOutMap(function (prev) {
            var next = Object.assign({}, prev);
            delete next[name];
            return next;
          });
        }, 240);
      }

      function closeClear() {
        withExit("confirm", function () {
          setClearAsk("");
        });
      }

      function doClear() {
        var date = clearAsk;
        closeClear();
        if (!date) return;
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "clear", date: date }),
        })
          .then(function (res) {
            return res.json();
          })
          .then(function () {
            setNotesTick(function (n) {
              return n + 1;
            });
            setNotesDate("");
          })
          .catch(function () {});
      }

      function loadFocus() {
        return fetch(FOCUS_API, { headers: { accept: "application/json" }, cache: "no-store" })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            var items = (json && json.items) || [];
            setFocus({
              items: items,
              choices: (json && json.choices) || [],
            });
            // 专注的那段对话被移除了，就退回全量日历。
            if (activeSession) {
              var still = false;
              for (var i = 0; i < items.length; i += 1) {
                if (items[i].sessionId === activeSession) still = true;
              }
              if (!still) {
                setActiveSession("");
                setMapFull(false);
              }
            }
          })
          .catch(function () {
            // 专注清单读不到就先空着，不影响日历。
          });
      }

      useEffect(function () {
        loadFocus();
      }, []);

      useEffect(
        function () {
          if (selected === swapKey) {
            setSwapOut(false);
            return undefined;
          }
          setSwapOut(true);
          var timer = setTimeout(function () {
            setSwapKey(selected);
            setSwapOut(false);
          }, 130);
          return function () {
            clearTimeout(timer);
          };
        },
        [selected, swapKey]
      );

      function focusAction(payload) {
        return fetch(FOCUS_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            if (json && json.items) {
              setFocus(function (prev) {
                return { items: json.items, choices: prev.choices };
              });
            }
            return json;
          })
          .catch(function () {
            return null;
          });
      }

      function addFocus(sessionId) {
        if (!sessionId) return;
        setPickerOpen(false);
        setActiveSession(sessionId);
        setMapFull(false);
        focusAction({ action: "add", sessionId: sessionId });
      }

      function removeFocus(sessionId) {
        if (!sessionId) return;
        if (activeSession === sessionId) {
          setActiveSession("");
          setMapFull(false);
        }
        focusAction({ action: "remove", sessionId: sessionId });
      }

      function saveLayout(layout) {
        if (!activeSession) return;
        focusAction({ action: "layout", sessionId: activeSession, layout: layout });
      }

      var range = useMemo(
        function () {
          return monthRange(cursor.y, cursor.m);
        },
        [cursor.y, cursor.m]
      );

      useEffect(
        function () {
          var alive = true;
          var timer = 0;
          function load() {
            var url =
              API +
              "?from=" +
              range.from +
              "&to=" +
              range.to +
              (activeSession ? "&session=" + encodeURIComponent(activeSession) : "");
            fetch(url, { headers: { accept: "application/json" }, cache: "no-store" })
              .then(function (res) {
                if (!res.ok) throw new Error("HTTP " + res.status);
                return res.json();
              })
              .then(function (json) {
                if (!alive) return;
                setData(json);
                setError("");
                // 专注视图下顺手刷新一下任务节点（新说的话会长出新节点）。
                if (activeSession) loadFocus();
                // 构建中：快轮询看进度；构建完：慢轮询，让今天新发生的事自己冒出来。
                timer = setTimeout(load, json && json.progress && json.progress.running ? 1200 : 60000);
              })
              .catch(function (err) {
                if (!alive) return;
                setError(String((err && err.message) || err));
                timer = setTimeout(load, 4000);
              });
          }
          load();
          return function () {
            alive = false;
            clearTimeout(timer);
          };
        },
        [range.from, range.to, activeSession]
      );

      // 切到某段对话时，如果当前选中的那天它没有记录，自动跳到它最近的一天。
      useEffect(
        function () {
          if (!activeSession || !data) return;
          var ownDays = data.days || {};
          if (ownDays[selected]) return;
          var keys = Object.keys(ownDays).sort();
          if (!keys.length) return;
          var latest = keys[keys.length - 1];
          setSelected(latest);
          var parsed = parseKey(latest);
          setCursor({ y: parsed.getFullYear(), m: parsed.getMonth() });
        },
        [activeSession, data]
      );

      // 记事簿：只读当前可见月份里的记录，格子右下角用它显示小标题。
      useEffect(
        function () {
          var alive = true;
          fetch(NOTES_API + "?from=" + range.from + "&to=" + range.to, {
            headers: { accept: "application/json" },
            cache: "no-store",
          })
            .then(function (res) {
              return res.json();
            })
            .then(function (json) {
              if (alive) setNotes((json && json.notes) || {});
            })
            .catch(function () {
              // 记事读不到就先空着。
            });
          return function () {
            alive = false;
          };
        },
        [range.from, range.to, notesDate, notesTick]
      );

      // 思维导图的小结：进来先拿缓存，缺的再让 Host 排队归纳。
      useEffect(
        function () {
          if (!activeSession) {
            setTaskSums({});
            setTaskRun({ running: false, done: 0, total: 0 });
            return;
          }
          var alive = true;
          var timer = 0;
          function load() {
            fetch(TASKS_API + "?session=" + encodeURIComponent(activeSession), {
              headers: { accept: "application/json" },
              cache: "no-store",
            })
              .then(function (res) {
                return res.json();
              })
              .then(function (json) {
                if (!alive || !json) return;
                setTaskSums((json.summaries && typeof json.summaries === "object" ? json.summaries : null) || {});
                var run = json.run || { running: false, done: 0, total: 0 };
                setTaskRun(run);
                if (run.running) {
                  timer = setTimeout(load, 1600);
                } else if (run.total > 0) {
                  timer = setTimeout(load, 800);
                }
              })
              .catch(function () {
                if (alive) timer = setTimeout(load, 5000);
              });
          }
          load();
          return function () {
            alive = false;
            clearTimeout(timer);
          };
        },
        [activeSession]
      );

      function startTaskSummary() {
        if (!activeSession) return;
        fetch(TASKS_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ session: activeSession }),
        })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            if (json && json.run) setTaskRun(json.run);
          })
          .catch(function () {
            // 归纳失败就等用户再点一次。
          });
      }

      var days = (data && data.days) || {};
      var todayKey = (data && data.today) || keyOfDate(now);
      var progress = (data && data.progress) || { running: false, done: 0, total: 0 };
      var cells = useMemo(
        function () {
          var list = [];
          var cur = new Date(range.start.getTime());
          while (cur <= range.end) {
            list.push(new Date(cur.getTime()));
            cur.setDate(cur.getDate() + 1);
          }
          return list;
        },
        [range.start.getTime(), range.end.getTime()]
      );
      var maxScore = useMemo(
        function () {
          var max = 0;
          for (var i = 0; i < cells.length; i++) {
            var s = scoreOf(days[keyOfDate(cells[i])]);
            if (s > max) max = s;
          }
          return max;
        },
        [days, cells]
      );
      var day = days[selected] || null;

      // 搜索：把当月的提问、改过的文件、会话标题、记事都拍平了按字面搜。
      var searchHits = useMemo(
        function () {
          var needle = query.trim().toLowerCase();
          if (!needle) return [];
          var hits = [];
          Object.keys(days).forEach(function (key) {
            var d = days[key];
            if (!d) return;
            (d.prompts || []).forEach(function (prompt, index) {
              if (String(prompt.text || "").toLowerCase().indexOf(needle) >= 0) {
                hits.push({
                  key: "p-" + key + "-" + index,
                  day: key,
                  kind: "提问",
                  at: num(prompt.t),
                  text: prompt.text,
                  sessionId: prompt.sessionId || "",
                  seq: num(prompt.seq),
                });
              }
            });
            (d.files || []).forEach(function (file, index) {
              if (String(file.path || "").toLowerCase().indexOf(needle) >= 0) {
                hits.push({ key: "f-" + key + "-" + index, day: key, kind: "文件", at: num(file.t), text: shortPath(file.path) });
              }
            });
            (d.sessions || []).forEach(function (session, index) {
              if (String(session.title || "").toLowerCase().indexOf(needle) >= 0) {
                hits.push({ key: "s-" + key + "-" + index, day: key, kind: "会话", at: num(session.last), text: session.title });
              }
            });
            ((notes && notes[key]) || []).forEach(function (note, index) {
              var text = (note.title || "") + " " + (note.body || "");
              if (text.toLowerCase().indexOf(needle) >= 0) {
                hits.push({ key: "n-" + key + "-" + index, day: key, kind: "记事", at: num(note.updatedAt), text: note.title || note.body });
              }
            });
          });
          hits.sort(function (a, b) {
            return b.at - a.at;
          });
          return hits.slice(0, 24);
        },
        [query, days, notes]
      );

      function shiftMonth(delta) {
        var y = cursor.y;
        var m = cursor.m + delta;
        if (m < 0) {
          m = 11;
          y -= 1;
        } else if (m > 11) {
          m = 0;
          y += 1;
        }
        setCursor({ y: y, m: m });
      }

      function goToday() {
        var t = new Date();
        setCursor({ y: t.getFullYear(), m: t.getMonth() });
        setSelected(keyOfDate(t));
      }

      var monthLabel = lang === "en" ? MONTHS_EN[cursor.m] + " " + cursor.y : cursor.y + " 年 " + (cursor.m + 1) + " 月";

      var weekAnchor = parseKey(selected || todayKey);
      var weekStart = new Date(weekAnchor.getFullYear(), weekAnchor.getMonth(), weekAnchor.getDate());
      weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
      var weekDays = [];
      for (var wi = 0; wi < 7; wi += 1) {
        weekDays.push(new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + wi));
      }

      var monthPrefix = cursor.y + "-" + String(cursor.m + 1).padStart(2, "0");
      var monthDays = 0;
      var monthPrompts = 0;
      var monthFiles = 0;
      var monthCalls = 0;
      var monthCost = 0;
      var busiest = null;
      Object.keys(days).forEach(function (k) {
        if (k.slice(0, 7) !== monthPrefix) return;
        var d = days[k];
        if (!d) return;
        monthDays += 1;
        monthPrompts += d.prompts ? d.prompts.length : 0;
        monthFiles += d.files ? d.files.length : 0;
        monthCalls += d.calls || 0;
        monthCost += Number(d.cost) || 0;
        if (!busiest || (d.calls || 0) > (busiest.d.calls || 0)) busiest = { key: k, d: d };
      });

      var activeItem = null;
      if (activeSession) {
        for (var focusIndex = 0; focusIndex < focus.items.length; focusIndex++) {
          if (focus.items[focusIndex].sessionId === activeSession) {
            activeItem = focus.items[focusIndex];
            break;
          }
        }
      }

      function nearestDay(from) {
        var keys = Object.keys(days).filter(function (k) {
          return days[k] && days[k].prompts && days[k].prompts.length;
        });
        if (!keys.length) return "";
        keys.sort();
        var past = keys.filter(function (k) { return k <= from; });
        return past.length ? past[past.length - 1] : keys[0];
      }

      function jumpDay(dayKey) {
        if (!dayKey) return;
        setSelected(dayKey);
        var parsedDay = parseKey(dayKey);
        setCursor({ y: parsedDay.getFullYear(), m: parsedDay.getMonth() });
      }

      // ← → 换一天（输入框里打字时不动，免得抢搜索/记事的光标）。
      useEffect(
        function () {
          function onKey(event) {
            var tag = event.target && event.target.tagName ? String(event.target.tagName).toLowerCase() : "";
            if (tag === "input" || tag === "textarea" || tag === "select") return;
            if (event.altKey || event.metaKey || event.ctrlKey) return;
            if (event.key === "t" || event.key === "T") {
              event.preventDefault();
              goToday();
              return;
            }
            if (event.key === "g" || event.key === "G") {
              event.preventDefault();
              setSettingsOpen(true);
              return;
            }
            if (event.key === "Escape") {
              setCtxMenu(null);
              setQuery("");
              setPeekDay("");
              return;
            }
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            var step = event.key === "ArrowLeft" ? -1 : 1;
            var next = new Date(parseKey(selected).getTime());
            next.setDate(next.getDate() + step);
            event.preventDefault();
            jumpDay(keyOfDate(next));
          }
          window.addEventListener("keydown", onKey);
          return function () {
            window.removeEventListener("keydown", onKey);
          };
        },
        [selected, cursor.y, cursor.m]
      );

      // 把 AI 归纳过的小结并进节点（/focus 里的 sum 可能是旧的，这里以 tasks-summary 为准）。
      var mapTasks = useMemo(
        function () {
          var list = activeItem && Array.isArray(activeItem.tasks) ? activeItem.tasks : [];
          return list.map(function (task) {
            var sum = taskSums[String(task.id)] || task.sum || null;
            return Object.assign({}, task, { sum: sum });
          });
        },
        [activeItem && activeItem.sessionId, activeItem && activeItem.tasks, taskSums]
      );

      return h(
        "div",
        {
          className: cs(
            "dcw-root",
            settings.density === "tight" && "dcw-tight",
            settings.animation && "dcw-anim",
            !settings.animation && "dcw-noanim"
          ),
        },
        h(
          "header",
          { className: "dcw-head" },
          h(
            "div",
            { className: "dcw-brand" },
            h(
              "div",
              { className: "dcw-brandrow" },
              h("img", { className: "dcw-logo", src: "/daily-calendar/api/icon", alt: "", "aria-hidden": "true" }),
              h("div", { className: "dcw-title" }, L("title")),
              h(
                "button",
                {
                  type: "button",
                  className: "dcw-add",
                  onClick: function () {
                    setPickerOpen(true);
                  },
                  title: L("addChat"),
                },
                "＋"
              )
            ),
            h(
              "div",
              { className: "dcw-sub" },
              activeItem
                ? (lang === "en" ? "Focus · " : "专注 · ") + (activeItem.title || activeItem.sessionId.slice(0, 12))
                : L("sub"),
              activeItem ? "" : data && data.sessionsTotal ? L("readSessions", { n: data.sessionsTotal }) : ""
            )
          ),
          h(
            "div",
            { className: "dcw-nav" },
            h("button", { type: "button", className: "dcw-btn dcw-icon", onClick: function () { shiftMonth(-1); }, title: L("prevMonth") }, "‹"),
            h("span", { className: "dcw-month" }, monthLabel),
            h("button", { type: "button", className: "dcw-btn dcw-icon", onClick: function () { shiftMonth(1); }, title: L("nextMonth") }, "›"),
            h("button", { type: "button", className: "dcw-btn", onClick: goToday }, L("today")),
            h(
              "button",
              {
                type: "button",
                className: cs("dcw-btn dcw-icon dcw-gear", settingsOpen && "dcw-gear-on"),
                onClick: function () {
                  setSettingsOpen(true);
                },
                title: L("gear"),
                "aria-label": L("gear"),
              },
              h(
                "svg",
                { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", "aria-hidden": "true" },
                h("path", {
                  d: "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.1 7.1 0 0 0-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.58.24-1.12.55-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.74 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.05.3-.07.63-.07.94s.02.64.07.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.61.22l2.39-.96c.5.39 1.04.7 1.62.94l.36 2.54c.05.24.25.42.5.42h3.84c.25 0 .45-.18.5-.42l.36-2.54c.58-.24 1.12-.55 1.62-.94l2.39.96c.22.08.48 0 .61-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58ZM12 15.4a3.4 3.4 0 1 1 0-6.8 3.4 3.4 0 0 1 0 6.8Z",
                  fill: "currentColor",
                })
              )
            )
          )
        ),
        h(
          "div",
          { className: "dcw-searchwrap" },
          h(
            "div",
            { className: "dcw-search" },
            h("span", { className: "dcw-search-ico" }, "⌕"),
            h("input", {
              className: "dcw-search-input",
              type: "search",
              placeholder: L("search"),
              value: query,
              onChange: function (event) {
                setQuery(event.target.value);
              },
              onKeyDown: function (event) {
                if (event.key === "Escape") {
                  setQuery("");
                  event.currentTarget.blur();
                  return;
                }
                if (event.key !== "Enter") return;
                if (!searchHits.length) return;
                event.preventDefault();
                var hit = searchHits[0];
                setQuery("");
                jumpDay(hit.day);
              },
            }),
            query
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "dcw-x dcw-search-x",
                    onClick: function () {
                      setQuery("");
                    },
                    title: L("clear"),
                  },
                  "×"
                )
              : null
          ),
          query && searchHits.length
            ? h(
                "div",
                { className: "dcw-results" },
                searchHits.map(function (hit) {
                  return h(
                    "div",
                    { key: hit.key, className: "dcw-result" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dcw-result-main",
                        onClick: function () {
                          jumpDay(hit.day);
                        },
                        title: "跳到这一天",
                      },
                      h("span", { className: "dcw-result-tag" }, hit.kind),
                      h("span", { className: "dcw-result-day" }, hit.day.slice(5)),
                      h("span", { className: "dcw-result-text" }, hit.text)
                    ),
                    hit.kind === "提问" && hit.sessionId
                      ? h(
                          "button",
                          {
                            type: "button",
                            className: "dcw-result-go",
                            onClick: function () {
                              openChatAt(hit.sessionId, hit.seq, hit.text);
                            },
                            title: "打开那段对话，并滚到这句",
                          },
                          "去对话"
                        )
                      : null
                  );
                })
              )
            : query
            ? h("div", { className: "dcw-results dcw-results-empty" }, "没有找到「" + query + "」")
            : null
        ),
        focus.items.length || activeSession
          ? h(
              "div",
              { className: "dcw-focusbar" },
              h("span", { className: "dcw-focus-label" }, "专注"),
              (chipsMore ? focus.items : focus.items.slice(0, 3)).map(function (item) {
                var on = item.sessionId === activeSession;
                return h(
                  "span",
                  { key: item.sessionId, className: cs("dcw-fchip", on && "dcw-fchip-on") },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-fchip-main",
                      onClick: function () {
                        setActiveSession(on ? "" : item.sessionId);
                        setMapFull(false);
                      },
                      title: item.title || item.sessionId,
                    },
                    item.title || item.sessionId.slice(0, 10)
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-fchip-x",
                      onClick: function () {
                        removeFocus(item.sessionId);
                      },
                      title: "不再盯它",
                    },
                    "×"
                  )
                );
              }),
              focus.items.length > 3
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-btn dcw-btn-sm",
                      onClick: function () {
                        setChipsMore(function (v) { return !v; });
                      },
                    },
                    chipsMore ? "收起" : "+" + (focus.items.length - 3)
                  )
                : null,
              activeSession
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-btn dcw-btn-sm",
                      onClick: function () {
                        setActiveSession("");
                        setMapFull(false);
                      },
                    },
                    "看全部"
                  )
                : null
            )
          : null,
        mapFull && activeItem
          ? h(MindMap, {
              key: "map-full",
              tasks: mapTasks,
              layout: activeItem.layout,
              sessionId: activeItem.sessionId,
              full: true,
              summarizing: taskRun.running,
              onSummarize: startTaskSummary,
              onExpand: function () {
                setMapFull(false);
              },
              onLayout: saveLayout,
              onJump: jumpDay,
              onPeek: setPeekDay,
            })
          : h(
          "div",
          { className: "dcw-body" },
          h(
            "section",
            { className: "dcw-cal" },
            h(
              "div",
              { className: "dcw-viewbar" },
              h(
                "button",
                { type: "button", className: cs("dcw-vbtn", viewMode === "month" && "dcw-vbtn-on"), onClick: function () { setViewMode("month"); } },
                "月"
              ),
              h(
                "button",
                { type: "button", className: cs("dcw-vbtn", viewMode === "week" && "dcw-vbtn-on"), onClick: function () { setViewMode("week"); } },
                "周"
              ),
              null
            ),
            viewMode === "week"
              ? h(
                  "div",
                  { className: "dcw-week" },
                  weekDays.map(function (date) {
                    var k = keyOfDate(date);
                    var d2 = days[k];
                    var on = k === selected;
                    return h(
                      "button",
                      {
                        key: "wk-" + k,
                        type: "button",
                        className: cs("dcw-week-day", on && "dcw-week-day-on", k === todayKey && "dcw-week-day-today"),
                        onClick: function () {
                          setSelected(k);
                        },
                      },
                      h(
                        "div",
                        { className: "dcw-week-hd" },
                        h("span", { className: "dcw-week-wd" }, (lang === "en" ? WEEKDAYS_EN : WEEKDAYS)[(date.getDay() + 6) % 7]),
                        h("span", { className: "dcw-week-date" }, k.slice(5))
                      ),
                      h(
                        "div",
                        { className: "dcw-week-meta" },
                        d2 ? "问 " + (d2.prompts ? d2.prompts.length : 0) + " · 改 " + (d2.files ? d2.files.length : 0) : "—"
                      ),
                      h(
                        "div",
                        { className: "dcw-week-list" },
                        (d2 && d2.prompts ? d2.prompts.slice(0, 3) : []).map(function (item, i2) {
                          return h("div", { key: "wkp-" + i2, className: "dcw-week-item" }, item.t + "  " + String(item.text).slice(0, 16));
                        })
                      )
                    );
                  })
                )
              : null,
            h(
              "div",
              { className: "dcw-grid" + (viewMode === "week" ? " dcw-hide" : "") },
              (lang === "en" ? WEEKDAYS_EN : WEEKDAYS).map(function (w) {
                return h("div", { key: "wd" + w, className: "dcw-wd" }, w);
              }),
              cells.map(function (cell) {
                var key = keyOfDate(cell);
                var d = days[key];
                var own = cell.getMonth() === cursor.m;
                var isToday = key === todayKey;
                var isSelected = key === selected;
                var score = scoreOf(d);
                var level = maxScore > 0 ? Math.min(4, Math.max(score > 0 ? 1 : 0, Math.round((score / maxScore) * 4))) : 0;
                var alpha = heatAlpha(level);
                var style = alpha ? { backgroundColor: "color-mix(in srgb, var(--dcw-accent) " + alpha + "%, transparent)" } : null;
                var promptCount = d && d.prompts ? d.prompts.length : 0;
                var fileCount = d && d.files ? d.files.length : 0;
                var callCount = d && d.calls ? d.calls : 0;
                var dayNotes = notes[key] || [];
                return h(
                  "button",
                  {
                    key: key,
                    type: "button",
                    className: cs("dcw-cell", !own && "dcw-out", isToday && "dcw-today", isSelected && "dcw-sel"),
                    style: style,
                    onClick: function () {
                      setSelected(key);
                      pieStore.set(null);
                      if (!own) setCursor({ y: cell.getFullYear(), m: cell.getMonth() });
                    },
                    onContextMenu: function (event) {
                      event.preventDefault();
                      setSelected(key);
                      if (!own) setCursor({ y: cell.getFullYear(), m: cell.getMonth() });
                      setCtxMenu({ key: key, x: event.clientX, y: event.clientY });
                    },
                    title:
                      (d && d.summary && d.summary.text ? d.summary.text + "\n" : "") +
                      promptCount + " 个提问 · " + callCount + " 次工具 · " + fileCount + " 个文件" +
                      (dayNotes.length ? "\n记事：" + dayNotes.map(function (note) { return note.title || "未命名"; }).join("、") : "") +
                      "\n右键记一笔",
                  },
                  h("span", { className: "dcw-daynum" }, String(cell.getDate())),
                  d
                    ? h(
                        "span",
                        { className: "dcw-mark-line" },
                        [
                          promptCount ? "问 " + promptCount : "",
                          fileCount ? "改 " + fileCount : "",
                          callCount ? "用 " + callCount : "",
                        ]
                          .filter(Boolean)
                          .join("  ")
                      )
                    : null,
                  dayNotes.length
                    ? h(
                        "span",
                        { className: cs("dcw-cell-note", dayNotes.every(function (item) { return item.done; }) && "dcw-cell-note-done") },
                        h("span", { className: "dcw-cell-note-k" }, "记事簿"),
                        h("span", { className: "dcw-cell-note-t" }, String(dayNotes[0].title || dayNotes[0].body || "未命名").slice(0, 6) + (dayNotes.length > 1 ? " +" + (dayNotes.length - 1) : ""))
                      )
                    : null
                );
              })
            ),
            monthDays
              ? h(
                  "div",
                  { className: "dcw-cal-foot" },
                  h("span", null, "本月 " + monthDays + " 天有记录"),
                  h("span", null, "提问 " + monthPrompts),
                  h("span", null, "改动 " + monthFiles),
                  monthCost > 0 ? h("span", null, "花费 ¥" + moneyOf(monthCost)) : null,
                  busiest
                    ? h(
                        "span",
                        null,
                        "最忙 " + busiest.key.slice(5) + " · " + (busiest.d.calls || 0) + " 次工具"
                      )
                    : null
                )
              : null
          ),
          h(
            "section",
            { className: "dcw-detail" },
            error
              ? h(EmptyHint, null, "读不到数据：" + error)
              : !data
              ? h(EmptyHint, null, "正在读取…")
              : h(
                  // key 换成「正在显示的那一天」：旧页先淡出，新页再滑进来。
                  "div",
                  { key: swapKey, className: cs("dcw-swap", swapOut ? "dcw-swap-out" : "dcw-swap-in") },
                  days[swapKey]
                    ? h(DayDetail, {
                    key: swapKey + "-detail",
                    day: days[swapKey] || null,
                    dateKey: swapKey,
                    todayKey: todayKey,
                    lang: lang,
                    progress: progress,
                    sessionsTotal: data.sessionsTotal,
                    cells: cells,
                    days: days,
                    monthLabel: monthLabel,
                    autoSummary: settings.autoSummary !== false,
                    onPie: function (target) {
                      pieStore.set(target);
                    },
                  })
                    : h(EmptyDay, {
                        key: swapKey + "-empty",
                        dateKey: swapKey,
                        nearest: nearestDay(swapKey),
                        onJump: jumpDay,
                        onToday: goToday,
                      })
                )
          )
        ),
        !mapFull && activeItem
          ? h(MindMap, {
              key: "map-inline",
              tasks: mapTasks,
              layout: activeItem.layout,
              sessionId: activeItem.sessionId,
              full: false,
              grow: mapGrow,
              onToggleGrow: function () {
                setMapGrow(function (v) {
                  return !v;
                });
              },
              summarizing: taskRun.running,
              onSummarize: startTaskSummary,
              onExpand: function () {
                setMapFull(true);
              },
              onLayout: saveLayout,
              onJump: jumpDay,
              onPeek: setPeekDay,
            })
          : null,
        peekDay
          ? h(DayPeek, {
              key: "peek-" + peekDay,
              dateKey: peekDay,
              sessionId: activeSession || "",
              sessionLabel: activeItem ? activeItem.title || "" : "",
              onClose: function () {
                setPeekDay("");
              },
              onSelect: jumpDay,
            })
          : null,
        pickerOpen
          ? h(FocusPicker, {
              choices: focus.choices,
              focused: focus.items.map(function (item) {
                return item.sessionId;
              }),
              out: !!outMap.picker,
              onClose: function () {
                withExit("picker", function () {
                  setPickerOpen(false);
                });
              },
              onAdd: addFocus,
            })
          : null,
        ctxMenu
          ? h(
              "div",
              {
                className: "dcw-ctx-scrim",
                onMouseDown: function () {
                  setCtxMenu(null);
                },
                onContextMenu: function (event) {
                  event.preventDefault();
                  setCtxMenu(null);
                },
              },
              h(
                "div",
                {
                  className: "dcw-ctx",
                  style: { left: ctxMenu.x + "px", top: ctxMenu.y + "px" },
                  onMouseDown: function (event) {
                    event.stopPropagation();
                  },
                },
                h(
                  "button",
                  {
                    type: "button",
                    onClick: function () {
                      setNotesDate(ctxMenu.key);
                      setCtxMenu(null);
                    },
                  },
                  h("i", null, "✎"),
                  "记事簿"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "danger",
                    onClick: function () {
                      setClearAsk(ctxMenu.key);
                      setCtxMenu(null);
                    },
                  },
                  h("i", null, "⌫"),
                  "清空"
                )
              )
            )
          : null,
        clearAsk
          ? h(
              "div",
              {
                className: cs("dcw-modal", outMap.confirm && "dcw-pop-out"),
                onMouseDown: function () {
                  closeClear();
                },
              },
              h(
                "div",
                {
                  className: "dcw-confirm",
                  onMouseDown: function (event) {
                    event.stopPropagation();
                  },
                },
                h("div", { className: "dcw-confirm-t" }, "是否清空此日记事簿？"),
                h("div", { className: "dcw-confirm-d" }, clearAsk + " 这一天的记事会全部删除，删了就找不回来。"),
                h(
                  "div",
                  { className: "dcw-confirm-a" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-btn",
                      onClick: function () {
                        closeClear();
                      },
                    },
                    "取消"
                  ),
                  h("button", { type: "button", className: "dcw-btn dcw-confirm-del", onClick: doClear }, "清空")
                )
              )
            )
          : null,
        notesDate
          ? h(NotesDock, {
              key: "notes-" + notesDate,
              dateKey: notesDate,
              notes: notes[notesDate] || [],
              out: !!outMap.notes,
              onClose: function () {
                withExit("notes", function () {
                  setNotesDate("");
                });
              },
              onSaved: function () {
                setNotesTick(function (n) {
                  return n + 1;
                });
              },
            })
          : null,
        settingsOpen
          ? h(SettingsCard, {
              key: "settings",
              settings: settings,
              onChange: patchSettings,
              out: !!outMap.settings,
              onClose: function () {
                withExit("settings", function () {
                  setSettingsOpen(false);
                });
              },
              sessionsTotal: data && data.sessionsTotal,
              days: days,
              notes: notes,
              activeItem: activeItem,
              onReload: function () {
                fetch("/daily-calendar/api/refresh", { headers: { accept: "application/json" } }).catch(function () {});
                setSettingsOpen(false);
              },
            })
          : null,
        progress.running
          ? h(
              "div",
              { className: "dcw-progress" },
              h("span", { className: "dcw-spinner" }),
              h("span", null, "正在读会话历史 " + progress.done + " / " + progress.total + "…"),
              progress.total ? h("span", { className: "dcw-hint" }, "首轮把本机会话都扫一遍会花点时间，之后只补新的。") : null
            )
          : progress.lastError
          ? h("div", { className: "dcw-progress dcw-progress-err" }, "部分会话读取失败：" + progress.lastError)
          : null
      );
    }

    /** 把工具报错的原文归成一句人话（不调模型，纯规则）。 */
    function errKind(text) {
      var raw = String(text || "");
      if (/old_string|not found in|no match/i.test(raw)) return "要改的原文没匹配上（文件可能已经被改过）";
      if (/ENOENT|no such file/i.test(raw)) return "文件或目录不存在";
      if (/EISDIR|ENOTDIR/i.test(raw)) return "把目录当文件用了";
      if (/EACCES|EPERM|permission denied/i.test(raw)) return "没有权限";
      if (/timed? ?out|timeout|ETIMEDOUT/i.test(raw)) return "超时了";
      if (/exit code|non-zero|exited with|command failed/i.test(raw)) return "命令返回了非 0 退出码";
      if (/is not a function|undefined is not|cannot read/i.test(raw)) return "参数或状态不对";
      if (/JSON|parse/i.test(raw)) return "参数不是合法 JSON";
      if (/ENOSPC/i.test(raw)) return "磁盘写满";
      var head = raw.replace(/^Error:\s*/i, "").split(/[\n。]/)[0];
      return head.length > 34 ? head.slice(0, 34) + "…" : head || "没给出原因";
    }

    /** 报错一句话总结：按「工具 + 原因」归堆，最多的三堆。 */
    function errSummary(errs) {
      var groups = {};
      (errs || []).forEach(function (err) {
        var kind = errKind(err && err.msg);
        var tool = (err && err.tool) || "tool";
        var key = tool + "|" + kind;
        if (!groups[key]) groups[key] = { tool: tool, kind: kind, n: 0 };
        groups[key].n += 1;
      });
      var list = Object.keys(groups)
        .map(function (key) {
          return groups[key];
        })
        .sort(function (a, b) {
          return b.n - a.n;
        })
        .slice(0, 3);
      if (!list.length) return "";
      return (
        "一句话：" +
        list
          .map(function (row) {
            return row.tool + " " + row.n + " 次「" + row.kind + "」";
          })
          .join("；") +
        "。"
      );
    }


    /** 这天没记录：给一句话和一个「跳到最近一天」的出口，别让右栏空着。 */
    function EmptyDay(props) {
      return h(
        "div",
        { className: "dcw-emptyday" },
        h("div", { className: "dcw-emptyday-big" }, "这一天没有记录"),
        h("div", { className: "dcw-emptyday-sm" }, props.dateKey + " 没在 DSH 里干活，或者这天的缓存还没读到。"),
        props.nearest
          ? h(
              "button",
              {
                type: "button",
                className: "dcw-btn",
                onClick: function () {
                  props.onJump(props.nearest);
                },
              },
              "跳到最近有记录的一天 · " + props.nearest.slice(5)
            )
          : null,
        props.onToday
          ? h("button", { type: "button", className: "dcw-btn dcw-btn-xs", onClick: props.onToday }, "回到今天")
          : null
      );
    }

    /** 右栏分成「概述 / 细节 / 诊断」三组，组头能收起，状态记在本机。 */
    function Group(props) {
      return h(
        "div",
        { className: cs("dcw-group", props.collapsed && "dcw-group-off") },
        h(
          "div",
          { className: "dcw-group-h" },
          h("span", { className: "dcw-group-t" }, props.title),
          props.meta ? h("span", { className: "dcw-group-m" }, props.meta) : null,
          h(
            "button",
            {
              type: "button",
              className: "dcw-group-x",
              onClick: props.onToggle,
              title: props.collapsed ? "展开这一组" : "收起这一组",
              "aria-expanded": props.collapsed ? "false" : "true",
            },
            props.collapsed ? "▾" : "▴"
          )
        ),
        props.collapsed ? null : h("div", { className: "dcw-group-b" }, props.children)
      );
    }

    function loadCollapse() {
      try {
        const raw = JSON.parse(localStorage.getItem("dcw.collapse") || "{}");
        if (!raw || typeof raw !== "object") return {};
        return raw;
      } catch (e) {
        return {};
      }
    }

    function DayDetail(props) {
      var day = props.day;
      var lang = props.lang === "en" ? "en" : "zh";
      var date = parseKey(props.dateKey);
      var isToday = props.dateKey === props.todayKey;
      var [summary, setSummary] = useState(day && day.summary ? day.summary : null);
      var [busy, setBusy] = useState(false);
      var [sumErr, setSumErr] = useState("");
      var [fileMsg, setFileMsg] = useState("");
      var [collapse, setCollapse] = useState(loadCollapse);
      var autoAsked = useRef(0);

      function toggleGroup(id, openByDefault) {
        setCollapse(function (prev) {
          var next = Object.assign({}, prev);
          var cur = prev[id] !== undefined ? prev[id] : !openByDefault;
          next[id] = !cur;
          try {
            localStorage.setItem("dcw.collapse", JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      }

      function isOpen(id, openByDefault) {
        return collapse[id] !== undefined ? !collapse[id] : openByDefault;
      }

      // 切到别的日期时，先跟着父级给的缓存总结走。
      useEffect(
        function () {
          setSummary(day && day.summary ? day.summary : null);
          setSumErr("");
          setFileMsg("");
          autoAsked.current = 0;
        },
        [props.dateKey, day && day.summary ? day.summary.at : 0]
      );

      function reveal(path) {
        setFileMsg("");
        var url = REVEAL_API + "?path=" + encodeURIComponent(path);
        fetch(url, { headers: { accept: "application/json" }, cache: "no-store" })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            if (json && json.ok) setFileMsg("已在资源管理器中定位到 " + path);
            else setFileMsg("没能定位：" + ((json && json.error) || "未知原因"));
          })
          .catch(function (err) {
            setFileMsg("没能定位：" + ((err && err.message) || err));
          });
      }

      function regenerate(force) {
        if (!day || busy) return;
        setBusy(true);
        setSumErr("");
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        var timer = controller
          ? setTimeout(function () {
              controller.abort();
            }, 90_000)
          : null;
        var url = SUMMARY_API + "?date=" + props.dateKey + (force ? "&force=1" : "");
        var options = { headers: { accept: "application/json" }, cache: "no-store" };
        if (controller) options.signal = controller.signal;
        function settle() {
          if (timer) clearTimeout(timer);
          setBusy(false);
        }
        fetch(url, options)
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (json) {
            settle();
            if (json && json.summary && json.summary.text) setSummary(json.summary);
            else setSumErr("模型这次没写出字来，点「生成总结」再试一次。");
          })
          .catch(function (err) {
            settle();
            var message = String((err && err.message) || err);
            if ((err && err.name) === "AbortError") setSumErr("等太久没等到结果，点「生成总结」重试。");
            else setSumErr("总结失败：" + message);
          });
      }

      // 完全没总结时才自动补；数据变旧只提示，不自动重写（省 token，也免得边干活边烧）。
      // 自动尝试最多两次：模型连续失败时不无限重试，按钮永远留着手动重来。
      useEffect(
        function () {
          if (!day) return;
          if (props.autoSummary === false) return;
          if (summary && summary.text) {
            autoAsked.current = 0;
            return;
          }
          if (busy || autoAsked.current >= 2) return;
          autoAsked.current += 1;
          regenerate(false);
        },
        [props.dateKey, summary && summary.text, day && day.last, props.autoSummary]
      );

      /** 把这一天的总结画成一张图存下来：不依赖任何外部库，纯 canvas。 */
/* 整页长图：上半月历，下半当天流水，导出成一张竖图。 */
      function exportLongImage() {
        try {
          var scale = 2;
          var W = 1080;
          var pad = 64;
          var font = "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei UI',sans-serif";
          var canvas = document.createElement("canvas");
          var g = canvas.getContext("2d");
          if (!g) return;

          var cells = props.cells || [];
          var dayMap = props.days || {};
          var rows = Math.max(4, Math.ceil(cells.length / 7));
          var gap = 10;
          var cellW = (W - pad * 2 - gap * 6) / 7;
          var cellH = 92;
          var gridTop = 176;
          var gridH = rows * cellH + (rows - 1) * gap;
          var y = gridTop + gridH + 44;

          var day = props.day;
          var summaryText = (summary && summary.text) || (lang === "en" ? "No summary for this day." : "这天还没有总结。");

          g.font = "19px " + font;
          var textLines = (function () {
            var out = [];
            var line = "";
            for (var i = 0; i < summaryText.length; i += 1) {
              var ch = summaryText.charAt(i);
              if (ch === "\n") { out.push(line); line = ""; continue; }
              if (g.measureText(line + ch).width > W - pad * 2 - 24 && line) { out.push(line); line = ch; }
              else line += ch;
            }
            if (line) out.push(line);
            if (out.length > 7) { out = out.slice(0, 7); out[6] = out[6].slice(0, Math.max(0, out[6].length - 1)) + "…"; }
            return out;
          })();

          var pieData = pieFromCounts((day && day.tools) || {}, (day && day.assistant) || 0);
          var sessions = ((day && day.sessions) || [])
            .filter(function (item) { return (num(item.input) || 0) + (num(item.output) || 0) + (num(item.cacheRead) || 0) > 0; })
            .sort(function (a, b) { return (num(b.input) + num(b.output) + num(b.cacheRead)) - (num(a.input) + num(a.output) + num(a.cacheRead)); })
            .slice(0, 4);
          var tools = Object.keys((day && day.tools) || {})
            .map(function (name) { return { name: name, count: num(day.tools[name]) }; })
            .filter(function (item) { return item.count > 0; })
            .sort(function (a, b) { return b.count - a.count; })
            .slice(0, 6);

          var sumTop = y;
          var sumH = textLines.length * 30 + 52;
          y = sumTop + sumH;
          var pieTop = y + 16;
          var pieH = pieData.total ? 186 : 0;
          y = pieTop + pieH;
          var sessTop = y + (sessions.length ? 16 : 0);
          var sessH = sessions.length ? 26 + sessions.length * 28 : 0;
          y = sessTop + sessH;
          var toolTop = y + (tools.length ? 16 : 0);
          var toolH = tools.length ? 26 + tools.length * 28 : 0;
          y = toolTop + toolH;
          var H = y + 96;

          canvas.width = W * scale;
          canvas.height = H * scale;
          g.scale(scale, scale);

          g.fillStyle = "#eef3fb";
          g.fillRect(0, 0, W, H);
          g.fillStyle = "#ffffff";
          g.beginPath();
          if (typeof g.roundRect === "function") g.roundRect(28, 28, W - 56, H - 56, 28);
          else g.rect(28, 28, W - 56, H - 56);
          g.fill();

          g.textAlign = "start";
          g.fillStyle = "#1b1f26";
          g.font = "700 30px " + font;
          g.fillText("日历墙", pad, 96);
          g.fillStyle = "#78818f";
          g.font = "16px " + font;
          g.fillText(props.monthLabel || "", pad + 112, 94);

          g.fillStyle = "#1b1f26";
          g.font = "600 21px " + font;
          var headSub = props.dateKey;
          var weekday = weekdayOf(parseKey(props.dateKey));
          headSub += "  " + (lang === "en" ? weekday : "周" + weekday);
          if (day && day.first) headSub += "  " + clockOf(day.first) + "—" + clockOf(day.last);
          g.fillText(headSub, pad, 140);

          // 月历
          var wd = lang === "en" ? WEEKDAYS_EN : WEEKDAYS;
          g.font = "13px " + font;
          g.fillStyle = "#9aa2ae";
          for (var c = 0; c < 7; c += 1) {
            g.fillText(wd[c], pad + c * (cellW + gap) + 8, gridTop - 14);
          }
          for (var idx = 0; idx < rows * 7; idx += 1) {
            var date = cells[idx];
            var cw = idx % 7;
            var ch2 = Math.floor(idx / 7);
            var x0 = pad + cw * (cellW + gap);
            var y0 = gridTop + ch2 * (cellH + gap);
            if (!date) continue;
            var k = keyOfDate(date);
            var dd = dayMap[k];
            var calls = dd ? dd.calls || 0 : 0;
            var heat = Math.min(0.55, calls / 700);
            g.fillStyle = k === props.dateKey ? "#dbe7ff" : "rgba(84,132,255," + (0.06 + heat * 0.5).toFixed(3) + ")";
            g.beginPath();
            if (typeof g.roundRect === "function") g.roundRect(x0, y0, cellW, cellH, 12);
            else g.rect(x0, y0, cellW, cellH);
            g.fill();
            g.fillStyle = "#26314a";
            g.font = "600 15px " + font;
            g.fillText(String(date.getDate()), x0 + 10, y0 + 24);
            if (dd) {
              g.fillStyle = "#6d7a90";
              g.font = "11px " + font;
              var meta = "问" + (dd.prompts ? dd.prompts.length : 0) + " 改" + (dd.files ? dd.files.length : 0);
              g.fillText(meta, x0 + 10, y0 + cellH - 12);
            }
          }

          // 分割线
          g.strokeStyle = "#e7ecf5";
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(pad, gridTop + gridH + 26);
          g.lineTo(W - pad, gridTop + gridH + 26);
          g.stroke();

          // 总结
          g.fillStyle = "#9aa2ae";
          g.font = "13px " + font;
          g.fillText(lang === "en" ? "SUMMARY" : "这一天的总结", pad, sumTop + 8);
          g.fillStyle = "#2a3140";
          g.font = "19px " + font;
          textLines.forEach(function (lineText, i) {
            g.fillText(lineText, pad, sumTop + 42 + i * 30);
          });

          // 数字行
          var stats = [
            (lang === "en" ? "prompts " : "提问 ") + (day ? day.prompts.length : 0),
            (lang === "en" ? "tools " : "工具 ") + (day ? day.calls : 0),
            (lang === "en" ? "errors " : "报错 ") + (day ? day.errors || 0 : 0),
            (lang === "en" ? "files " : "文件 ") + (day ? day.files.length : 0),
            (lang === "en" ? "focus " : "专注 ") + (day ? hoursOf(day) : "0"),
            day && day.cost ? "¥" + moneyOf(day.cost) : "",
          ].filter(Boolean);
          g.fillStyle = "#4b5566";
          g.font = "15px " + font;
          g.fillText(stats.join("   ·   "), pad, sumTop + sumH - 6);

          // 饼图
          if (pieData.total) {
            var cx = pad + 78;
            var cy = pieTop + 92;
            var radius = 62;
            var start = -Math.PI / 2;
            pieData.list.forEach(function (bucket) {
              var angle = bucket.share * Math.PI * 2;
              g.beginPath();
              g.arc(cx, cy, radius, start, start + angle);
              g.arc(cx, cy, radius * 0.62, start + angle, start, true);
              g.closePath();
              g.fillStyle = bucket.color;
              g.fill();
              start += angle;
            });
            g.fillStyle = "#1b1f26";
            g.font = "700 22px " + font;
            g.textAlign = "center";
            g.fillText(String(pieData.total), cx, cy + 4);
            g.fillStyle = "#9aa2ae";
            g.font = "12px " + font;
            g.fillText(lang === "en" ? "actions" : "次动作", cx, cy + 24);
            g.textAlign = "start";

            var lx = pad + 190;
            pieData.list.forEach(function (bucket, i2) {
              var ly = pieTop + 46 + i2 * 26;
              g.fillStyle = bucket.color;
              g.beginPath();
              g.arc(lx, ly - 4, 5, 0, Math.PI * 2);
              g.fill();
              g.fillStyle = "#3a4250";
              g.font = "15px " + font;
              g.fillText(bucket.name, lx + 14, ly);
              g.fillStyle = "#6d7a90";
              g.font = "14px " + font;
              g.fillText(Math.round(bucket.share * 100) + "%  ·  " + bucket.count, lx + 120, ly);
            });
          }

          // 会话 / 工具
          function bar(label, value, top, ratio, color) {
            g.fillStyle = "#33405a";
            g.font = "14px " + font;
            g.fillText(label, pad, top + 14);
            g.fillStyle = "#eef1f7";
            g.beginPath();
            if (typeof g.roundRect === "function") g.roundRect(pad + 300, top, W - pad * 2 - 400, 16, 8);
            else g.rect(pad + 300, top, W - pad * 2 - 400, 16);
            g.fill();
            g.fillStyle = color;
            g.beginPath();
            if (typeof g.roundRect === "function") g.roundRect(pad + 300, top, Math.max(10, (W - pad * 2 - 400) * ratio), 16, 8);
            else g.rect(pad + 300, top, Math.max(10, (W - pad * 2 - 400) * ratio), 16);
            g.fill();
            g.fillStyle = "#6d7a90";
            g.font = "13px " + font;
            g.textAlign = "end";
            g.fillText(value, W - pad, top + 13);
            g.textAlign = "start";
          }

          if (sessions.length) {
            g.fillStyle = "#9aa2ae";
            g.font = "13px " + font;
            g.fillText(lang === "en" ? "TOKENS BY CONVERSATION" : "对话用量", pad, sessTop + 8);
            var maxSess = 1;
            sessions.forEach(function (item) { maxSess = Math.max(maxSess, num(item.input) + num(item.output) + num(item.cacheRead)); });
            sessions.forEach(function (item, i3) {
              var total = num(item.input) + num(item.output) + num(item.cacheRead);
              bar((item.sub ? "⑂ " : "") + (item.title || String(item.id).slice(0, 10)), tokensOf(total) + (item.cost ? " · ¥" + moneyOf(item.cost) : ""), sessTop + 22 + i3 * 28, Math.max(0.03, total / maxSess), "#4176e6");
            });
          }

          if (tools.length) {
            g.fillStyle = "#9aa2ae";
            g.font = "13px " + font;
            g.fillText(lang === "en" ? "TOOL CALLS" : "调用工具", pad, toolTop + 8);
            var maxTool = 1;
            tools.forEach(function (item) { maxTool = Math.max(maxTool, item.count); });
            tools.forEach(function (item, i4) {
              bar(item.name, String(item.count) + " 次", toolTop + 22 + i4 * 28, Math.max(0.03, item.count / maxTool), "#2fa37a");
            });
          }

          g.fillStyle = "#9aa2ae";
          g.font = "13px " + font;
          g.fillText(lang === "en" ? "Generated locally from DSH session logs" : "根据本机 DSH 会话日志生成 · 只在本机", pad, H - 52);

          canvas.toBlob(function (blob) {
            if (!blob) return;
            var url = URL.createObjectURL(blob);
            var link = document.createElement("a");
            link.href = url;
            link.download = "calendar-wall-" + props.dateKey + "-long.png";
            link.click();
            setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
          }, "image/png");
        } catch (err) {
          // 画不出来就算了，别把面板弄崩。
        }
      }


      function exportImage() {
        try {
          var text = (summary && summary.text) || "";
          if (!text) return;
          var scale = 2;
          var W = 1000;
          var pad = 88;
          var canvas = document.createElement("canvas");
          var g = canvas.getContext("2d");
          if (!g) return;

          var font = "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei UI',sans-serif";
          var bodyFont = "19px " + font;
          var maxWidth = W - pad * 2;

          // 先排版正文，算出需要多少行，再决定画布高度。
          g.font = bodyFont;
          var lines = [];
          var line = "";
          for (var i = 0; i < text.length; i += 1) {
            var ch = text.charAt(i);
            if (ch === "\n") {
              lines.push(line);
              line = "";
              continue;
            }
            if (g.measureText(line + ch).width > maxWidth && line) {
              lines.push(line);
              line = ch;
            } else {
              line += ch;
            }
          }
          if (line) lines.push(line);
          if (lines.length > 12) {
            lines = lines.slice(0, 12);
            lines[11] = lines[11].slice(0, Math.max(0, lines[11].length - 2)) + "…";
          }

          var lineHeight = 30;
          var summaryTop = 212;
          var summaryH = Math.max(56, lines.length * lineHeight);

          // 三块附加内容：流程饼图 / 对话用量 / 调用工具
          var pieData = pieFromCounts((day && day.tools) || {}, (day && day.assistant) || 0);
          var sessions = (day && day.sessions ? day.sessions.slice() : []).filter(function (s) {
            return (num(s.input) || 0) + (num(s.output) || 0) + (num(s.cacheRead) || 0) > 0;
          });
          sessions.sort(function (a, b) {
            return (num(b.input) + num(b.output) + num(b.cacheRead)) - (num(a.input) + num(a.output) + num(a.cacheRead));
          });
          sessions = sessions.slice(0, 4);
          var topTools = Object.keys((day && day.tools) || {})
            .map(function (name) {
              return { name: name, count: num(day.tools[name]) };
            })
            .filter(function (t) {
              return t.count > 0;
            })
            .sort(function (a, b) {
              return b.count - a.count;
            })
            .slice(0, 6);

          var pieTop = summaryTop + summaryH + 34;
          var pieH = pieData.total ? 196 : 0;
          var sessTop = pieTop + pieH + (pieH ? 20 : 0);
          var sessH = sessions.length ? 30 + sessions.length * 30 : 0;
          var toolTop = sessTop + sessH + (sessH ? 20 : 0);
          var toolH = topTools.length ? 30 + topTools.length * 30 : 0;

          var H = toolTop + toolH + 92;

          canvas.width = W * scale;
          canvas.height = H * scale;
          g.scale(scale, scale);

          var bg = g.createLinearGradient(0, 0, W, H);
          bg.addColorStop(0, "#eaf1fb");
          bg.addColorStop(1, "#f7f8fb");
          g.fillStyle = bg;
          g.fillRect(0, 0, W, H);

          g.fillStyle = "rgba(255,255,255,0.94)";
          g.beginPath();
          if (typeof g.roundRect === "function") g.roundRect(40, 36, W - 80, H - 72, 30);
          else g.rect(40, 36, W - 80, H - 72);
          g.fill();

          g.fillStyle = "#1b1f26";
          g.font = "700 30px " + font;
          g.fillText((lang === "en" ? "Daily wall · " : "日历墙 · ") + props.dateKey, pad, 108);

          g.fillStyle = "#78818f";
          g.font = "15px " + font;
          var subline = (lang === "en" ? WEEKDAYS_EN[(date.getDay() + 6) % 7] : "周" + WEEKDAYS[(date.getDay() + 6) % 7]);
          if (day && day.first) subline += "  " + clockOf(day.first) + "—" + clockOf(day.last);
          g.fillText(subline, pad, 138);

          g.fillStyle = "#5b6472";
          g.font = "15px " + font;
          var stats = [
            (lang === "en" ? "prompts " : "提问 ") + (day ? day.prompts.length : 0),
            (lang === "en" ? "tools " : "工具 ") + (day ? day.calls : 0),
            (lang === "en" ? "errors " : "报错 ") + (day ? day.errors || 0 : 0),
            (lang === "en" ? "files " : "文件 ") + (day ? day.files.length : 0),
            (lang === "en" ? "focus " : "专注 ") + (day ? hoursOf(day) : "0"),
            day && day.cost ? "¥" + moneyOf(day.cost) : "",
          ];
          g.fillText(stats.filter(Boolean).join("   ·   "), pad, 172);

          g.fillStyle = "#232833";
          g.font = bodyFont;
          var y = summaryTop;
          lines.forEach(function (row) {
            g.fillText(row, pad, y);
            y += lineHeight;
          });

          function sectionTitle(label, top) {
            g.fillStyle = "#1b1f26";
            g.font = "700 17px " + font;
            g.fillText(label, pad, top);
          }

          function barRow(label, valueText, top, ratio, color, sub) {
            var barX = pad + 250;
            var barW = 360;
            var barH = 12;
            g.fillStyle = "#3a4250";
            g.font = "15px " + font;
            var name = label.length > 16 ? label.slice(0, 16) + "…" : label;
            g.fillText(name, pad, top + 11);
            g.fillStyle = "rgba(27,31,38,0.08)";
            if (typeof g.roundRect === "function") {
              g.beginPath();
              g.roundRect(barX, top, barW, barH, 6);
              g.fill();
            } else {
              g.fillRect(barX, top, barW, barH);
            }
            g.fillStyle = color;
            if (typeof g.roundRect === "function") {
              g.beginPath();
              g.roundRect(barX, top, Math.max(6, barW * ratio), barH, 6);
              g.fill();
            } else {
              g.fillRect(barX, top, Math.max(6, barW * ratio), barH);
            }
            g.fillStyle = "#5b6472";
            g.font = "14px " + font;
            g.fillText(valueText, barX + barW + 16, top + 12);
            if (sub) {
              g.fillStyle = "#9aa2ae";
              g.font = "12px " + font;
              g.fillText(sub, pad, top + 28);
            }
          }

          // ① 这天的流程饼图
          if (pieData.total) {
            sectionTitle(lang === "en" ? "How the day was spent" : "这一天怎么过的", pieTop);
            var cx = pad + 78;
            var cy = pieTop + 100;
            var r = 58;
            var thick = 20;
            var start = -Math.PI / 2;
            pieData.list.forEach(function (bucket) {
              var span = bucket.share * Math.PI * 2;
              g.beginPath();
              g.strokeStyle = bucket.color;
              g.lineWidth = thick;
              g.lineCap = "butt";
              g.arc(cx, cy, r, start + 0.012, start + span - 0.012);
              g.stroke();
              start += span;
            });
            g.fillStyle = "#1b1f26";
            g.font = "700 24px " + font;
            g.textAlign = "center";
            g.fillText(String(pieData.total), cx, cy + 2);
            g.fillStyle = "#9aa2ae";
            g.font = "12px " + font;
            g.fillText("次动作", cx, cy + 22);
            g.textAlign = "start";

            var legendX = pad + 190;
            pieData.list.forEach(function (bucket, index) {
              var ly = pieTop + 52 + index * 26;
              g.fillStyle = bucket.color;
              g.beginPath();
              g.arc(legendX, ly - 4, 5, 0, Math.PI * 2);
              g.fill();
              g.fillStyle = "#3a4250";
              g.font = "15px " + font;
              g.fillText(bucket.name, legendX + 14, ly);
              g.fillStyle = "#5b6472";
              g.font = "14px " + font;
              g.fillText(Math.round(bucket.share * 100) + "%", legendX + 120, ly);
              g.fillStyle = "#9aa2ae";
              g.fillText(bucket.count + " 次", legendX + 180, ly);
            });
          }

          // ② 对话用量
          if (sessions.length) {
            sectionTitle(lang === "en" ? "Tokens by conversation" : "对话用量", sessTop);
            var maxTotal = 1;
            sessions.forEach(function (s) {
              maxTotal = Math.max(maxTotal, num(s.input) + num(s.output) + num(s.cacheRead));
            });
            sessions.forEach(function (s, index) {
              var total = num(s.input) + num(s.output) + num(s.cacheRead);
              var ratio = Math.max(0.02, total / maxTotal);
              var valueText = tokensOf(total) + (s.cost ? " · ¥" + moneyOf(s.cost) : "");
              barRow((s.sub ? "⑂ " : "") + (s.title || String(s.id).slice(0, 10)), valueText, sessTop + 20 + index * 30, ratio, "#4176e6");
            });
          }

          // ③ 调用工具
          if (topTools.length) {
            sectionTitle(lang === "en" ? "Tool calls" : "调用工具", toolTop);
            var maxCalls = 1;
            topTools.forEach(function (t) {
              maxCalls = Math.max(maxCalls, t.count);
            });
            topTools.forEach(function (t, index) {
              barRow(t.name, String(t.count) + " 次", toolTop + 20 + index * 30, Math.max(0.02, t.count / maxCalls), "#2fa37a");
            });
          }

          g.fillStyle = "#9aa2ae";
          g.font = "13px " + font;
          g.fillText(lang === "en" ? "Generated locally from your DSH session logs" : "根据本机 DSH 会话日志生成 · 只在本机", pad, H - 52);

          canvas.toBlob(function (blob) {
            if (!blob) return;
            var url = URL.createObjectURL(blob);
            var link = document.createElement("a");
            link.href = url;
            link.download = "daily-wall-" + props.dateKey + ".png";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(function () {
              URL.revokeObjectURL(url);
            }, 2000);
          }, "image/png");
        } catch {
          // 导出失败就当没点过，别影响面板。
        }
      }

      var header = h(
        "div",
        { className: "dcw-dhead" },
        h("div", { className: "dcw-dtitle" }, props.dateKey),
        h(
          "div",
          { className: "dcw-dsub" },
          "周" + WEEKDAYS[(date.getDay() + 6) % 7],
          isToday ? " · 今天" : "",
          day && day.first ? " · " + clockOf(day.first) + "—" + clockOf(day.last) : "",
          day && day.nightEvents ? " · 含凌晨 " + day.nightEvents + " 条" : ""
        )
      );

      if (!day) {
        return h(
          "div",
          { className: "dcw-dpanel" },
          header,
          h(EmptyHint, null, "这一天没有在 DSH 里留下痕迹。"),
          props.progress && props.progress.running
            ? h("div", { className: "dcw-hint" }, "还在扫历史，可能稍后就有内容。")
            : null
        );
      }

      var tools = Object.keys(day.tools || {})
        .map(function (name) {
          return { name: name, count: day.tools[name] };
        })
        .sort(function (a, b) { return b.count - a.count; })
        .slice(0, 6);

      // 各对话的 token 量对比：按 total 从大到小，条长按最大值归一。
      var ranked = (day.sessions || [])
        .map(function (s) {
          var input = Number(s.input) || 0;
          var output = Number(s.output) || 0;
          var cacheRead = Number(s.cacheRead) || 0;
          return { s: s, input: input, output: output, cacheRead: cacheRead, total: input + output + cacheRead, cost: Number(s.cost) || 0 };
        })
        .sort(function (a, b) { return b.total - a.total; });
      var maxTokens = ranked.length ? Math.max(1, ranked[0].total) : 1;

      var elSum =         h(
          "div",
          { className: "dcw-sumcard" },
          h(
            "div",
            { className: "dcw-sumhead" },
            h("span", { className: "dcw-sumlabel" }, "这一天"),
            h(
              "span",
              { className: "dcw-sumright" },
              h(
                "span",
                { className: "dcw-summeta" },
                summary && summary.model && summary.model !== "rule" && summary.model !== "empty" ? "AI 总结" : summary && summary.text ? "摘要" : ""
              ),
              summary && summary.text
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "dcw-btn dcw-btn-xs",
                      onClick: exportImage,
                      title: "把这一天的总结存成图片",
                    },
                    "导出图片"
                  )
                : null,
              h(
                "button",
                {
                  type: "button",
                  className: "dcw-btn dcw-btn-xs",
                  onClick: exportLongImage,
                  title: "把月历和这一天的流水存成一张长图",
                },
                "长图"
              )
            )
          ),
          busy
            ? h("div", { className: "dcw-sumtext dcw-dim" }, h("span", { className: "dcw-spinner" }), " 正在读这一天，写总结…")
            : summary && summary.text
            ? h("div", { className: "dcw-sumtext" }, summary.text)
            : h("div", { className: "dcw-sumtext dcw-dim" }, sumErr || "还没有这一天的总结。"),
          h(
            "div",
            { className: "dcw-sumacts" },
            h(
              "button",
              { type: "button", className: "dcw-btn dcw-btn-xs", onClick: function () { regenerate(true); }, disabled: busy },
              busy ? "生成中…" : summary && summary.text ? "重新总结" : "生成总结"
            ),
            summary && summary.stale ? h("span", { className: "dcw-hint" }, "数据有更新") : null,
            sumErr && summary && summary.text ? h("span", { className: "dcw-hint" }, sumErr) : null
          )
        );
      var elStats = h(
          "div",
          { className: "dcw-statwrap" },
          h(
            "div",
            { className: "dcw-stats" },
            h(Stat, {
              value: day.prompts.length,
              label: "提问",
              title: day.sub && day.sub.prompts ? "另有子代理派活 " + day.sub.prompts + " 次（不计入提问）" : null,
            }),
            h(Stat, {
              value: day.calls,
              label: "工具",
              title: "报错 " + (day.errors || 0) + " 次 · 报错率 " + (day.errorRate || 0) + "%",
            }),
            h(Stat, { value: day.files.length, label: "文件" }),
            day.cost
              ? h(Stat, {
                  value: "¥" + moneyOf(day.cost),
                  label: "花费",
                  title: "按官方现价估算（flash / pro 分开计价，高峰价按北京时间工作日 9-12、14-18 计）",
                })
              : null
          ),
          h(
            "div",
            { className: "dcw-statline" },
            "报错 " + (day.errors || 0) + " 次 · " + (day.errorRate || 0) + "%",
            " · 专注 " + hoursOf(day) + (day.blocks ? " · " + day.blocks + " 段" : "")
          )
        );
      var elPie =         h(DayPie, { day: day, key: "daypie" });
      var elSessions =         day.sessions.length
          ? h(
              "div",
              { className: "dcw-sessions" },
              day.sessions.map(function (s) {
                return h(
                  "button",
                  {
                    key: s.id,
                    type: "button",
                    className: "dcw-chip",
                    title: (s.title || s.id) + "\n点开这段对话",
                    onClick: function () {
                      openChat(s.id);
                    },
                  },
                  (s.sub ? "⑂ " : "◇ ") + (s.title || s.id.slice(0, 10))
                );
              })
            )
          : null;
      var elSub =         day.sub && day.sub.sessions
          ? h(
              "div",
              { className: "dcw-hint" },
              "另有 " +
                day.sub.sessions +
                " 段子代理：" +
                day.sub.prompts +
                " 次派活 · " +
                day.sub.calls +
                " 次工具" +
                (day.sub.cost ? " · ¥" + moneyOf(day.sub.cost) : "")
            )
          : null;
      var elRanked =         ranked.length && ranked[0].total
          ? h(
              "div",
              { className: "dcw-sect" },
              h(
                "div",
                { className: "dcw-sect-h dcw-sect-h-plain dcw-sect-row" },
                h("span", null, "对话用量"),
                h(
                  "span",
                  { className: "dcw-sect-meta" },
                  ranked.length + " 段 · ¥" + moneyOf((day.cost || 0) + (day.sub ? day.sub.cost || 0 : 0))
                )
              ),
              h(
                "div",
                { className: "dcw-bars dcw-sessbars" },
                ranked.map(function (r) {
                  var width = Math.max(3, Math.round((r.total / maxTokens) * 100));
                  // 用量越大越偏红，条内再做一层从蓝到红的渐变。
                  var heat = Math.round(Math.min(1, r.total / maxTokens) * 100);
                  var hot = "color-mix(in srgb, #e2563f " + heat + "%, var(--dcw-accent))";
                  var fill = "linear-gradient(90deg, var(--dcw-accent), " + hot + ")";
                  return h(
                    "button",
                    {
                      key: "tk" + r.s.id,
                      type: "button",
                      className: "dcw-bar-row dcw-bar-btn" + (r.s.sub ? " dcw-sub" : ""),
                      title:
                        (r.s.title || r.s.id) +
                        (r.s.sub ? "（子代理）" : "") +
                        "\n输入 " + tokensOf(r.input) + " · 缓存命中 " + tokensOf(r.cacheRead) + " · 输出 " + tokensOf(r.output) +
                        (r.cost ? "\n约 ¥" + moneyOf(r.cost) : ""),
                      onClick: function () {
                        openChat(r.s.id);
                      },
                    },
                    h("span", { className: "dcw-bar-name" }, (r.s.sub ? "⑂ " : "") + (r.s.title || r.s.id.slice(0, 10))),
                    h(
                      "span",
                      { className: "dcw-bar-track" },
                      h("span", { className: "dcw-bar-fill", style: { width: width + "%", background: fill } })
                    ),
                    h("span", { className: "dcw-bar-count" }, tokensOf(r.total) + (r.cost ? " · ¥" + moneyOf(r.cost) : ""))
                  );
                })
              )
            )
          : null;
      var elPrompts =         day.prompts.length
          ? h(
              "div",
              { className: "dcw-sect" },
              h("div", { className: "dcw-sect-h", title: "点一句跳回那段对话；右键看它怎么花的" }, "你说的话"),
              day.prompts.map(function (p, i) {
                return h(
                  "button",
                  {
                    key: "p" + i,
                    type: "button",
                    className: "dcw-prompt",
                    title: "点一下跳到那段对话里的这句话，右键看这一小段怎么花的",
                    onClick: function () {
                      // 只切会话是「定位不到」的老毛病：要按 seq 把历史读到这句，再滚过去。
                      openChatAt(p.sessionId || (day.sessions[0] && day.sessions[0].id), p.seq, p.text);
                    },
                    onContextMenu: function (event) {
                      event.preventDefault();
                      if (props.onPie) {
                        props.onPie({
                          sessionId: p.sessionId || (day.sessions[0] && day.sessions[0].id) || "",
                          t: p.t,
                        });
                      }
                    },
                  },
                  h("span", { className: "dcw-time" }, clockOf(p.t)),
                  h("span", { className: "dcw-ptext" }, p.text)
                );
              })
            )
          : null;
      var elFiles =         day.files.length
          ? h(
              "div",
              { className: "dcw-sect" },
              h("div", { className: "dcw-sect-h", title: "点一下在资源管理器里定位" }, "改过的文件"),
              day.files.map(function (f, i) {
                return h(
                  "button",
                  {
                    key: "f" + i,
                    type: "button",
                    className: "dcw-row dcw-file",
                    title: f.path,
                    onClick: function () {
                      reveal(f.path);
                    },
                  },
                  h("span", { className: "dcw-tag" }, f.tool),
                  h("span", { className: "dcw-mono" }, shortPath(f.path))
                );
              }),
              fileMsg ? h("div", { className: "dcw-hint dcw-filemsg" }, fileMsg) : null
            )
          : null;
      var elTools =         tools.length
          ? h(
              "div",
              { className: "dcw-sect" },
              h("div", { className: "dcw-sect-h" }, "工具"),
              h(
                "div",
                { className: "dcw-bars" },
                tools.map(function (t) {
                  var width = Math.max(6, Math.round((t.count / tools[0].count) * 100));
                  return h(
                    "div",
                    { key: t.name, className: "dcw-bar-row" },
                    h("span", { className: "dcw-bar-name" }, t.name),
                    h("span", { className: "dcw-bar-track" }, h("span", { className: "dcw-bar-fill", style: { width: width + "%" } })),
                    h("span", { className: "dcw-bar-count" }, String(t.count))
                  );
                })
              )
            )
          : null;
      var elErrs =         // 报错排在最底下：先给一句「为什么」，再列现场。
        day.errs && day.errs.length
          ? h(
              "div",
              { className: "dcw-sect" },
              h(
                "div",
                { className: "dcw-sect-h dcw-sect-h-plain dcw-sect-row" },
                h("span", null, "报错"),
                h("span", { className: "dcw-sect-meta" }, (day.errors || 0) + " 次 · 报错率 " + (day.errorRate || 0) + "%")
              ),
              errSummary(day.errs) ? h("div", { className: "dcw-errsum" }, errSummary(day.errs)) : null,
              day.errs.slice(0, 8).map(function (err, index) {
                return h(
                  "div",
                  { key: "err" + index, className: "dcw-row dcw-errrow", title: err.msg },
                  h("span", { className: "dcw-tag" }, err.tool || "tool"),
                  h("span", { className: "dcw-mono" }, err.msg),
                  h("span", { className: "dcw-time" }, clockOf(err.t))
                );
              }),
              day.errs.length > 8 ? h("div", { className: "dcw-hint" }, "还有 " + (day.errs.length - 8) + " 条报错没列出来") : null
            )
          : day.errors
          ? h(
              "div",
              { className: "dcw-sect" },
              h(
                "div",
                { className: "dcw-sect-h dcw-sect-h-plain dcw-sect-row" },
                h("span", null, "报错"),
                h("span", { className: "dcw-sect-meta" }, (day.errors || 0) + " 次 · 报错率 " + (day.errorRate || 0) + "%")
              ),
              h("div", { className: "dcw-hint" }, "这条缓存里没留报错原文，点「重新总结」或右上角刷新一次就能补上原因。")
            )
          : null;

      var detailMeta = [
        day.prompts.length ? day.prompts.length + " 句" : "",
        day.files.length ? day.files.length + " 文件" : "",
        tools.length ? tools.length + " 种工具" : "",
      ]
        .filter(Boolean)
        .join(" · ");

      return h(
        "div",
        { className: "dcw-dpanel" },
        header,
        elSum,
        h(
          Group,
          {
            title: "概述",
            meta: day.sessions.length ? day.sessions.length + " 段 · ¥" + moneyOf(day.cost || 0) : "",
            collapsed: !isOpen("overview", true),
            onToggle: function () {
              toggleGroup("overview", true);
            },
          },
          elStats,
          elPie,
          elSessions,
          elSub,
          elRanked
        ),
        h(
          Group,
          {
            title: "细节",
            meta: detailMeta,
            collapsed: !isOpen("detail", true),
            onToggle: function () {
              toggleGroup("detail", true);
            },
          },
          elPrompts,
          elFiles,
          elTools
        ),
        h(
          Group,
          {
            title: "诊断",
            meta: day.errors ? day.errors + " 次报错" : "",
            collapsed: !isOpen("diag", false),
            onToggle: function () {
              toggleGroup("diag", false);
            },
          },
          elErrs
        )
      );
    }

    /* ------------------------------------------------------ 设置（工程与体验） */

    /**
     * 右上角齿轮打开的这一页：把「工程与体验」里真正做得动的几项摆出来
     * （密度、动效、自动总结），再加一条数据概况和已知边界。
     */
    var I18N = {
      zh: {
        title: "日历墙",
        sub: "每天在 DSH 里做过的事，一格一天",
        readSessions: "· 已读 {n} 个会话",
        today: "今天",
        prevMonth: "上一个月",
        nextMonth: "下一个月",
        search: "搜这个月的提问、文件、会话、记事…",
        clear: "清空",
        gear: "设置 · 工程与体验",
        addChat: "添加一段对话，专门看它的日历",
        setTitle: "工程与体验",
        setSub: "只存在本机 · 改完立刻生效",
        panel: "面板",
        density: "密度",
        densityHint: "格子高低、列表松紧",
        roomy: "宽松",
        tight: "紧凑",
        motion: "动效",
        motionHint: "弹入、淡出、饼图转一圈",
        motionOffHint: "已关：不再做弹入淡出，切页与饼图直接到位",
        autoSummary: "自动生成总结",
        autoSummaryHint: "打开某天时顺手让模型写一段",
        autoSummaryOffHint: "已关：只有你点「生成总结」才会调用模型",
        language: "语言",
        languageHint: "界面文案语言，聊天原文与 AI 总结不翻译",
        data: "数据",
        statsSessions: "已读 {n} 个会话",
        statsDays: "有记录 {n} 天",
        statsNotes: "记事 {n} 条",
        rebuild: "重建缓存",
        exportJson: "导出记录（JSON）",
        bounds: "已知边界",
        on: "开",
        off: "关",
        foot: "日历墙 0.1.0 · 数据只在本机，删掉 %DSH_HOME%\\daily-calendar 就等于清空",
      },
      en: {
        title: "Daily wall",
        sub: "What you did in DSH, one square a day",
        readSessions: " · {n} sessions read",
        today: "Today",
        prevMonth: "Previous month",
        nextMonth: "Next month",
        search: "Search prompts, files, sessions, notes…",
        clear: "Clear",
        gear: "Settings · craft & feel",
        addChat: "Pin a conversation to its own calendar",
        setTitle: "Craft & feel",
        setSub: "Stored on this machine · applies instantly",
        panel: "Panel",
        density: "Density",
        densityHint: "Cell height and list spacing",
        roomy: "Roomy",
        tight: "Compact",
        motion: "Motion",
        motionHint: "Pop-ins, fades, the pie sweep",
        motionOffHint: "Off: no pop-ins; page swaps and the pie land instantly",
        autoSummary: "Auto summaries",
        autoSummaryHint: "Let the model write when you open a day",
        autoSummaryOffHint: "Off: the model only runs when you press Generate",
        language: "Language",
        languageHint: "UI copy only; chat text and AI summaries stay as-is",
        data: "Data",
        statsSessions: "{n} sessions read",
        statsDays: "{n} days tracked",
        statsNotes: "{n} notes",
        rebuild: "Rebuild cache",
        exportJson: "Export data (JSON)",
        bounds: "Known limits",
        on: "On",
        off: "Off",
        foot: "Daily wall 0.1.0 · data stays on this machine; delete %DSH_HOME%\\daily-calendar to wipe it",
      },
    };

    /** 取一条界面文案；语言只在 zh / en 之间切，其它一律回中文。 */
    function tr(lang, key, vars) {
      var table = I18N[lang === "en" ? "en" : "zh"];
      var text = (table && table[key]) || I18N.zh[key] || key;
      if (vars) {
        Object.keys(vars).forEach(function (name) {
          text = text.split("{" + name + "}").join(String(vars[name]));
        });
      }
      return text;
    }

    /** 设置页：工程与体验。所有行都是可点的按钮，点了立刻落盘并回写界面。 */
    function SettingsCard(props) {
      var settings = props.settings || {};
      var lang = settings.language === "en" ? "en" : "zh";
      var copy = function (key) {
        return tr(lang, key);
      };
      var dayKeys = Object.keys(props.days || {});
      var noteCount = 0;
      Object.keys(props.notes || {}).forEach(function (key) {
        noteCount += (props.notes[key] || []).length;
      });

      useEffect(function () {
        function onKey(event) {
          if (event.key === "Escape") props.onClose();
        }
        window.addEventListener("keydown", onKey);
        return function () {
          window.removeEventListener("keydown", onKey);
        };
      }, []);

      function patch(key, value) {
        var next = {};
        next[key] = value;
        props.onChange(next);
      }

      function exportMonth() {
        try {
          var payload = JSON.stringify({ exportedAt: new Date().toISOString(), days: props.days || {} }, null, 2);
          var blob = new Blob([payload], { type: "application/json" });
          var url = URL.createObjectURL(blob);
          var link = document.createElement("a");
          link.href = url;
          link.download = "daily-calendar-days.json";
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          setTimeout(function () {
            URL.revokeObjectURL(url);
          }, 2000);
        } catch {
          // 导出失败不影响面板。
        }
      }

      function segRow(key, label, hint, options, current) {
        return h(
          "div",
          { className: "dcw-set-row dcw-set-row-static", key: key },
          h("div", { className: "dcw-set-label" }, h("b", null, label), h("span", { className: "dcw-hint" }, hint)),
          h(
            "div",
            { className: "dcw-seg" },
            options.map(function (option) {
              return h(
                "button",
                {
                  key: option.value,
                  type: "button",
                  className: cs("dcw-seg-btn", current === option.value && "dcw-seg-on"),
                  onClick: function () {
                    patch(key, option.value);
                  },
                },
                option.label
              );
            })
          )
        );
      }

      function toggleRow(key, label, hint, value) {
        return h(
          "button",
          {
            key: key,
            type: "button",
            className: "dcw-set-row",
            onClick: function () {
              patch(key, !value);
            },
            role: "switch",
            "aria-checked": value ? "true" : "false",
          },
          h("div", { className: "dcw-set-label" }, h("b", null, label), h("span", { className: "dcw-hint" }, hint)),
          h("span", { className: cs("dcw-switch", value && "dcw-switch-on"), "aria-hidden": "true" }, h("span", { className: "dcw-switch-dot" }))
        );
      }

      return h(
        "div",
        {
          className: cs("dcw-modal", props.out && "dcw-pop-out"),
          onClick: function (event) {
            if (event.target === event.currentTarget) props.onClose();
          },
        },
        h(
          "div",
          { className: "dcw-settings", role: "dialog", "aria-label": copy("setTitle") },
          h(
            "div",
            { className: "dcw-settings-hd" },
            h(
              "div",
              null,
              h("div", { className: "dcw-settings-title" }, copy("setTitle")),
              h("div", { className: "dcw-hint" }, copy("setSub"))
            ),
            h("button", { type: "button", className: "dcw-x", onClick: props.onClose, "aria-label": "close" }, "×")
          ),
          h(
            "div",
            { className: "dcw-settings-body" },
            h("div", { className: "dcw-set-sect" }, copy("panel")),
            segRow(
              "density",
              copy("density"),
              copy("densityHint"),
              [
                { value: "roomy", label: copy("roomy") },
                { value: "tight", label: copy("tight") },
              ],
              settings.density
            ),
            toggleRow("animation", copy("motion"), settings.animation === false ? copy("motionOffHint") : copy("motionHint"), settings.animation !== false),
            toggleRow(
              "autoSummary",
              copy("autoSummary"),
              settings.autoSummary === false ? copy("autoSummaryOffHint") : copy("autoSummaryHint"),
              settings.autoSummary !== false
            ),
            h("div", { className: "dcw-set-sect" }, copy("language")),
            segRow(
              "language",
              copy("language"),
              copy("languageHint"),
              [
                { value: "zh", label: "中文" },
                { value: "en", label: "English" },
              ],
              lang
            ),
            h("div", { className: "dcw-set-sect" }, copy("data")),
            h(
              "div",
              { className: "dcw-set-stats" },
              h("span", null, tr(lang, "statsSessions", { n: props.sessionsTotal || 0 })),
              h("span", null, tr(lang, "statsDays", { n: dayKeys.length })),
              h("span", null, tr(lang, "statsNotes", { n: noteCount })),
              props.activeItem ? h("span", null, (lang === "en" ? "Focus · " : "专注 · ") + (props.activeItem.title || "")) : null
            ),
            h(
              "div",
              { className: "dcw-set-acts" },
              h("button", { type: "button", className: "dcw-btn dcw-btn-sm", onClick: props.onReload }, copy("rebuild")),
              h("button", { type: "button", className: "dcw-btn dcw-btn-sm", onClick: exportMonth }, copy("exportJson"))
            ),
            h("div", { className: "dcw-set-sect" }, copy("bounds")),
            h(
              "ul",
              { className: "dcw-set-list" },
              lang === "en"
                ? [
                    h("li", { key: "b1" }, "Reads only DSH session logs; nothing listens to your keyboard or mouse."),
                    h("li", { key: "b2" }, "AI summaries only see a facts sheet (prompts, files, commands); long chats are trimmed."),
                    h("li", { key: "b3" }, "Cost is an estimate at current prices and will differ from your bill by a few percent."),
                    h("li", { key: "b4" }, "Late-night work is attributed by clock time; focus time is approximate."),
                  ]
                : [
                    h("li", { key: "b1" }, "数据只来自 DSH 的只读会话日志，不额外记你的键鼠。"),
                    h("li", { key: "b2" }, "AI 总结只喂事实清单（提问/文件/命令），长对话会被截断。"),
                    h("li", { key: "b3" }, "花费按现价估算，不含缓存写入与免费额度，和账单会差几个百分点。"),
                    h("li", { key: "b4" }, "跨夜按钟点归属；专注时长是近似值（读文件也算在忙）。"),
                  ]
            ),
            h("div", { className: "dcw-set-foot" }, h("span", { className: "dcw-hint" }, copy("foot")))
          )
        )
      );
    }

    /* ------------------------------------------------------ 专注模式 */

    /** 挑一段对话：搜索 + 列表，点一行就加进专注墙。 */
    function FocusPicker(props) {
      var [query, setQuery] = useState("");
      var focused = props.focused || [];
      var choices = props.choices || [];
      var needle = query.trim().toLowerCase();
      var filtered = choices.filter(function (item) {
        if (!needle) return true;
        var title = (item.title || "").toLowerCase();
        return title.indexOf(needle) >= 0 || String(item.id).toLowerCase().indexOf(needle) >= 0;
      });

      useEffect(function () {
        function onKey(event) {
          if (event.key === "Escape") props.onClose();
        }
        window.addEventListener("keydown", onKey);
        return function () {
          window.removeEventListener("keydown", onKey);
        };
      }, []);

      return h(
        "div",
        {
          className: cs("dcw-modal", props.out && "dcw-pop-out"),
          onClick: function (event) {
            if (event.target === event.currentTarget) props.onClose();
          },
        },
        h(
          "div",
          { className: "dcw-picker" },
          h(
            "div",
            { className: "dcw-peek-hd" },
            h("span", { className: "dcw-peek-title" }, "挑一段对话，专门盯它"),
            h("button", { type: "button", className: "dcw-btn dcw-icon", onClick: props.onClose, title: "关掉" }, "×")
          ),
          h("input", {
            className: "dcw-input",
            autoFocus: true,
            placeholder: "搜标题或会话 id",
            value: query,
            onChange: function (event) {
              setQuery(event.target.value);
            },
          }),
          h(
            "div",
            { className: "dcw-picker-list" },
            filtered.slice(0, 80).map(function (item) {
              var id = item.sessionId || item.id;
              var on = focused.indexOf(id) >= 0;
              return h(
                "button",
                {
                  key: item.id,
                  type: "button",
                  className: cs("dcw-picker-row", on && "dcw-picker-on"),
                  title: on ? "已经在专注里了" : "点一下，只盯它",
                  onClick: function () {
                    props.onAdd(id);
                  },
                },
                h("span", { className: "dcw-picker-title" }, (item.title || item.id.slice(0, 14)) + (item.sub ? " · 子代理" : "")),
                h(
                  "span",
                  { className: "dcw-picker-meta" },
                  item.days + " 天 · " + item.calls + " 次工具 · 最近 " + (item.last ? clockOf(item.last) : "—") + (on ? " · 已在专注里" : "")
                )
              );
            }),
            filtered.length ? null : h("div", { className: "dcw-hint" }, "没找到匹配的对话。")
          )
        )
      );
    }

    /** 双击节点时右边弹出的「那天的总结」。 */
    function DayPeek(props) {
      var [day, setDay] = useState(null);
      var [error, setError] = useState("");
      var [busy, setBusy] = useState(false);

      function load() {
        var url = DAY_API + "?date=" + props.dateKey + (props.sessionId ? "&session=" + encodeURIComponent(props.sessionId) : "");
        return fetch(url, { headers: { accept: "application/json" }, cache: "no-store" })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (json) {
            setDay(json && json.day);
            setError("");
            return json && json.day;
          })
          .catch(function (err) {
            setError(String((err && err.message) || err));
            return null;
          });
      }

      useEffect(function () {
        setDay(null);
        load();
      }, [props.dateKey, props.sessionId]);

      useEffect(function () {
        function onKey(event) {
          if (event.key === "Escape") props.onClose();
        }
        window.addEventListener("keydown", onKey);
        return function () {
          window.removeEventListener("keydown", onKey);
        };
      }, []);

      function makeSummary(force) {
        setBusy(true);
        var url =
          SUMMARY_API +
          "?date=" +
          props.dateKey +
          (force ? "&force=1" : "") +
          (props.sessionId ? "&session=" + encodeURIComponent(props.sessionId) : "");
        fetch(url, { cache: "no-store" })
          .then(function (res) {
            return res.json();
          })
          .then(function () {
            return load();
          })
          .catch(function (err) {
            setError(String((err && err.message) || err));
          })
          .finally(function () {
            setBusy(false);
          });
      }

      var summary = day && day.summary;

      return h(
        "div",
        { className: "dcw-peek" },
        h(
          "div",
          { className: "dcw-peek-hd" },
          h("span", { className: "dcw-peek-title" }, props.dateKey + (props.sessionLabel ? " · " + props.sessionLabel : "")),
          h("button", { type: "button", className: "dcw-btn dcw-icon", onClick: props.onClose, title: "关掉" }, "×")
        ),
        error ? h("div", { className: "dcw-hint" }, "读不到这天的数据：" + error) : null,
        summary && summary.text
          ? h("div", { className: "dcw-peek-text" }, summary.text)
          : h(
              "div",
              { className: "dcw-peek-empty" },
              h("div", { className: "dcw-hint" }, busy ? "正在让 AI 写这天的总结…" : "这天还没有总结。"),
              h(
                "button",
                { type: "button", className: "dcw-btn", onClick: function () { makeSummary(true); }, disabled: busy },
                busy ? "生成中…" : "让 AI 写一段"
              )
            ),
        day
          ? h(
              "div",
              { className: "dcw-peek-stats" },
              h("span", null, (day.prompts ? day.prompts.length : 0) + " 提问"),
              h("span", null, (day.calls || 0) + " 工具"),
              h("span", null, (day.files ? day.files.length : 0) + " 文件"),
              day.cost ? h("span", null, "¥" + moneyOf(day.cost)) : null
            )
          : null,
        h(
          "div",
          { className: "dcw-peek-acts" },
          h(
            "button",
            {
              type: "button",
              className: "dcw-btn",
              onClick: function () {
                props.onSelect(props.dateKey);
                props.onClose();
              },
            },
            "在日历里看这天"
          ),
          summary && summary.text
            ? h("button", { type: "button", className: "dcw-btn", onClick: function () { makeSummary(true); }, disabled: busy }, busy ? "重写中…" : "重写")
            : null
        )
      );
    }

    /**
     * 工作进度思维导图：每一步（一条提问）一个节点，可以拖动，位置存回 Host。
     * 单击跳到那天，双击看那天的总结。
     */
    /* ------------------------------------------------------------ 记事簿 */

    function toLocalInput(ms) {
      if (!ms) return "";
      var d = new Date(ms);
      return (
        d.getFullYear() +
        "-" +
        pad2(d.getMonth() + 1) +
        "-" +
        pad2(d.getDate()) +
        "T" +
        pad2(d.getHours()) +
        ":" +
        pad2(d.getMinutes())
      );
    }

    function clockLabel(ms) {
      if (!ms) return "";
      var d = new Date(ms);
      return pad2(d.getMonth() + 1) + "/" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }

    function NotesDock(props) {
      var [draft, setDraft] = useState({ id: "", title: "", body: "", remind: "" });
      var [msg, setMsg] = useState("");
      var [busy, setBusy] = useState(false);

      useEffect(
        function () {
          setDraft({ id: "", title: "", body: "", remind: "" });
          setMsg("");
        },
        [props.dateKey]
      );

      function edit(note) {
        setDraft({
          id: note.id,
          title: note.title || "",
          body: note.body || "",
          remind: toLocalInput(note.remindAt),
        });
        setMsg("");
      }

      function save() {
        if (busy) return;
        if (!draft.title.trim() && !draft.body.trim()) {
          setMsg("标题或内容写一句吧");
          return;
        }
        setBusy(true);
        var remindAt = draft.remind ? new Date(draft.remind).getTime() : 0;
        // 闹钟设到过去等于没设：直接拦下，逼着改成一个将来时间。
        if (draft.remind && (!Number.isFinite(remindAt) || remindAt <= Date.now() + 5_000)) {
          setMsg("提醒时间要晚于现在");
          return;
        }
        var payload = {
          action: draft.id ? "update" : "add",
          id: draft.id,
          date: props.dateKey,
          title: draft.title,
          body: draft.body,
          remindAt: Number.isFinite(remindAt) ? remindAt : 0,
        };
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            setBusy(false);
            if (json && json.ok) {
              setDraft({ id: "", title: "", body: "", remind: "" });
              setMsg("");
              if (props.onSaved) props.onSaved();
            } else {
              setMsg((json && json.error) || "保存失败");
            }
          })
          .catch(function () {
            setBusy(false);
            setMsg("保存失败，稍后再试");
          });
      }

      function toggleDone(note) {
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "update", id: note.id, done: !note.done }),
        })
          .then(function (res) {
            return res.json();
          })
          .then(function (json) {
            if (json && json.ok && props.onSaved) props.onSaved();
          })
          .catch(function () {});
      }

      function snooze(note) {
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "update", id: note.id, remindAt: Date.now() + 10 * 60 * 1000 }),
        })
          .then(function () {
            dismiss(note.id);
          })
          .catch(function () {});
      }

      function remove(id) {
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "remove", id: id }),
        })
          .then(function () {
            if (props.onSaved) props.onSaved();
            if (draft.id === id) setDraft({ id: "", title: "", body: "", remind: "" });
          })
          .catch(function () {});
      }

      var date = parseKey(props.dateKey);
      var weekday = weekdayOf(date);

      return h(
        "aside",
        { className: cs("dcw-dock", props.out && "dcw-pop-out"), "aria-label": "记事簿" },
        h(
          "div",
          { className: "dcw-dock-hd" },
          h(
            "div",
            { className: "dcw-dock-title" },
            "记事簿",
            h("span", { className: "dcw-dock-date" }, props.dateKey.slice(5) + " " + weekday)
          ),
          h(
            "button",
            { type: "button", className: "dcw-btn dcw-btn-xs", onClick: props.onClose, title: "收起" },
            "收起"
          )
        ),
        props.notes.length
          ? h(
              "div",
              { className: "dcw-dock-list" },
              props.notes.map(function (note) {
                return h(
                  "div",
                  { key: note.id, className: cs("dcw-note", note.done && "dcw-note-on") },
                  h(
                    "div",
                    { className: "dcw-note-hd" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: cs("dcw-note-done", note.done && "dcw-note-done-on"),
                        title: note.done ? "标成没做完" : "做完了，划掉",
                        onClick: function () {
                          toggleDone(note);
                        },
                      },
                      note.done ? "✓" : ""
                    ),
                    h("span", { className: "dcw-note-title" }, note.title || "未命名"),
                    h(
                      "span",
                      { className: "dcw-note-acts" },
                      h("button", { type: "button", className: "dcw-link", onClick: function () { edit(note); } }, "改"),
                      h("button", { type: "button", className: "dcw-link", onClick: function () { remove(note.id); } }, "删")
                    )
                  ),
                  note.body ? h("div", { className: "dcw-note-body" }, note.body) : null,
                  note.remindAt
                    ? h("div", { className: "dcw-note-remind" }, "⏰ " + clockLabel(note.remindAt) + (note.fired ? " · 已提醒" : ""))
                    : null
                );
              })
            )
          : h("div", { className: "dcw-hint" }, "这天还没记东西。写一句想法，或者设个闹钟提醒自己。"),
        h(
          "div",
          { className: "dcw-dock-form" },
          h("input", {
            className: "dcw-input",
            placeholder: "标题（比如：给插件加重置按钮）",
            value: draft.title,
            onChange: function (event) {
              setDraft(Object.assign({}, draft, { title: event.target.value }));
            },
          }),
          h("textarea", {
            className: "dcw-input dcw-textarea",
            placeholder: "想到了什么…",
            value: draft.body,
            onChange: function (event) {
              setDraft(Object.assign({}, draft, { body: event.target.value }));
            },
          }),
          h(
            "div",
            { className: "dcw-dock-row" },
            h("label", { className: "dcw-dock-label" }, "闹钟"),
            h("input", {
              className: "dcw-input",
              type: "datetime-local",
              min: toLocalInput(Date.now() + 60_000),
              value: draft.remind,
              onChange: function (event) {
                setDraft(Object.assign({}, draft, { remind: event.target.value }));
              },
            })
          ),
          h(
            "div",
            { className: "dcw-dock-row" },
            h(
              "button",
              { type: "button", className: "dcw-btn dcw-btn-accent", onClick: save, disabled: busy },
              draft.id ? "保存修改" : "记一笔"
            ),
            draft.id
              ? h(
                  "button",
                  { type: "button", className: "dcw-btn dcw-btn-xs", onClick: function () { setDraft({ id: "", title: "", body: "", remind: "" }); } },
                  "取消编辑"
                )
              : null,
            msg ? h("span", { className: "dcw-hint" }, msg) : null
          )
        )
      );
    }

    /* --------------------------------------------------------- 便签提醒 */

    function NoteBell() {
      var [cards, setCards] = useState([]);
      var dragRef = useRef(null);
      var [dragging, setDragging] = useState("");
      var [leaving, setLeaving] = useState({});

      useEffect(function () {
        var alive = true;
        var timer = 0;
        function poll() {
          fetch(NOTES_DUE_API, { headers: { accept: "application/json" }, cache: "no-store" })
            .then(function (res) {
              return res.json();
            })
            .then(function (json) {
              if (!alive) return;
              var due = (json && json.notes) || [];
              if (due.length) {
                setCards(function (prev) {
                  var next = prev.slice();
                  due.forEach(function (note) {
                    if (next.some(function (card) { return card.note.id === note.id; })) return;
                    next.push({ note: note, x: Math.max(16, window.innerWidth - 332), y: 76 + next.length * 26 });
                  });
                  return next;
                });
              }
            })
            .catch(function () {})
            .finally(function () {
              if (alive) timer = setTimeout(poll, 15000);
            });
        }
        poll();
        return function () {
          alive = false;
          clearTimeout(timer);
        };
      }, []);

      useEffect(
        function () {
          if (!dragging) return;
          function move(event) {
            var info = dragRef.current;
            if (!info) return;
            setCards(function (prev) {
              return prev.map(function (card) {
                if (card.note.id !== info.id) return card;
                return { note: card.note, x: info.px + event.clientX - info.sx, y: info.py + event.clientY - info.sy };
              });
            });
          }
          function up() {
            dragRef.current = null;
            setDragging("");
          }
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up, { once: true });
          return function () {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
          };
        },
        [dragging]
      );

      if (!cards.length) return null;

      function dismiss(id) {
        // 先播退场再摘掉，别让它一瞬间消失。
        setLeaving(function (prev) {
          var next = Object.assign({}, prev);
          next[id] = true;
          return next;
        });
        setTimeout(function () {
          setCards(function (prev) {
            return prev.filter(function (card) {
              return card.note.id !== id;
            });
          });
          setLeaving(function (prev) {
            var next = Object.assign({}, prev);
            delete next[id];
            return next;
          });
        }, 240);
      }

      function remove(id) {
        fetch(NOTES_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "remove", id: id }),
        })
          .then(function () {
            dismiss(id);
          })
          .catch(function () {});
      }

      return h(
        "div",
        { className: "dcw-bell-layer dcw-vars" },
        cards.map(function (card) {
          var note = card.note;
          return h(
            "div",
            {
              key: note.id,
              className: cs("dcw-bell", leaving[note.id] && "dcw-pop-out"),
              style: { left: card.x + "px", top: card.y + "px" },
            },
            h(
              "div",
              {
                className: "dcw-bell-hd",
                onPointerDown: function (event) {
                  if (event.button !== 0) return;
                  dragRef.current = { id: note.id, sx: event.clientX, sy: event.clientY, px: card.x, py: card.y };
                  setDragging(note.id);
                  event.preventDefault();
                },
                title: "按住可以挪",
              },
              h("span", { className: "dcw-bell-k" }, "记事提醒 · " + (note.date ? note.date.slice(5) : "")),
              h(
                "button",
                { type: "button", className: "dcw-bell-x", onClick: function () { remove(note.id); }, title: "删除这条记事" },
                "×"
              )
            ),
            h("div", { className: "dcw-bell-title" }, note.title || "未命名"),
            note.body ? h("div", { className: "dcw-bell-body" }, note.body) : null,
            h(
              "div",
              { className: "dcw-bell-ft" },
              h("span", { className: "dcw-hint" }, clockLabel(note.remindAt)),
              h(
                "button",
                { type: "button", className: "dcw-btn dcw-btn-xs", onClick: function () { snooze(note); }, title: "过 10 分钟再提醒" },
                "稍后 10 分钟"
              ),
              h("button", { type: "button", className: "dcw-btn dcw-btn-xs dcw-btn-primary", onClick: function () { dismiss(note.id); } }, "知道了")
            )
          );
        })
      );
    }

    var TASK_W = 186;
    var TASK_H = 86;
    var POINT_W = 176;
    var POINT_H = 34;

    /* ------------------------------------------------- 饼图：这一小段活怎么花的 */

    var PIE_GROUPS = [
      {
        id: "search",
        name: "检索",
        color: "#4c7cf3",
        tools: ["read", "grep", "glob", "web_search", "web_fetch", "list_dir", "list_files", "file_search", "search_files"],
      },
      {
        id: "write",
        name: "写入",
        color: "#e2563f",
        tools: ["write", "edit", "multi_edit", "apply_patch", "notebook_edit", "create_file", "write_file", "patch", "str_replace"],
      },
      {
        id: "run",
        name: "执行",
        color: "#2fa37a",
        tools: ["pwsh", "powershell", "bash", "sh", "shell", "run_command", "run_terminal_cmd", "terminal"],
      },
      { id: "think", name: "思考", color: "#9a6bd6", tools: [] },
      { id: "other", name: "其他", color: "#8b93a1", tools: [] },
    ];

    function pieGroups(task) {
      return pieFromCounts((task && task.tools) || {}, (task && task.assistant) || 0);
    }

    /** 同一套分桶规则，喂「工具次数 + 模型回话次数」，用来算整天的流程占比。 */
    function pieFromCounts(tools, assistant) {
      tools = tools || {};
      var buckets = {};
      var order = [];
      var known = {};
      PIE_GROUPS.forEach(function (group) {
        buckets[group.id] = { id: group.id, name: group.name, color: group.color, count: 0, tools: [] };
        order.push(group.id);
        group.tools.forEach(function (name) {
          known[name] = group.id;
        });
      });
      Object.keys(tools).forEach(function (name) {
        var count = Number(tools[name]) || 0;
        if (!count) return;
        var gid = known[String(name).toLowerCase()] || "other";
        buckets[gid].count += count;
        buckets[gid].tools.push([name, count]);
      });
      if (assistant) buckets.think.count += Number(assistant) || 0;
      var list = order
        .map(function (id) {
          return buckets[id];
        })
        .filter(function (bucket) {
          return bucket.count > 0;
        });
      list.forEach(function (bucket) {
        bucket.tools.sort(function (a, b) {
          return b[1] - a[1];
        });
      });
      list.sort(function (a, b) {
        return b.count - a.count;
      });
      var total = 0;
      list.forEach(function (bucket) {
        total += bucket.count;
      });
      list.forEach(function (bucket) {
        bucket.share = total ? bucket.count / total : 0;
      });
      return { list: list, total: total };
    }

    /**
     * 选中一块后，下面列成「一行一件事」：
     * 写入 / 执行按时间先后排（有具体时间），思考 / 检索 / 其他按次数排。
     * 写入的行带 path，点一下在资源管理器里定位。
     */
    function pieRows(task, bucket) {
      if (!task || !bucket) return [];
      var rows = [];
      if (bucket.id === "write") {
        var seen = {};
        var events = Array.isArray(task.fileEvents) && task.fileEvents.length ? task.fileEvents : [];
        events
          .slice()
          .sort(function (a, b) {
            return num(a.t) - num(b.t);
          })
          .forEach(function (event) {
            var path = String(event.path || "");
            if (!path) return;
            // 同一个文件反复改：只在它最后一次出现时列一行，时间取最后一次。
            seen[path] = { key: "f-" + path, t: num(event.t), tool: event.tool || "write", path, text: shortPath(path) };
          });
        rows = Object.keys(seen).map(function (path) {
          return seen[path];
        });
        rows.sort(function (a, b) {
          return a.t - b.t;
        });
        if (!rows.length) {
          (task.files || []).slice(0, 20).forEach(function (path, index) {
            rows.push({ key: "f" + index, t: 0, tool: "write", path: path, text: shortPath(path) });
          });
        }
      } else if (bucket.id === "run") {
        var cmds = Array.isArray(task.cmdEvents) && task.cmdEvents.length ? task.cmdEvents : [];
        rows = cmds
          .slice()
          .sort(function (a, b) {
            return num(a.t) - num(b.t);
          })
          .map(function (event, index) {
            return { key: "c" + index, t: num(event.t), tool: event.tool || "shell", text: String(event.cmd || "") };
          });
        if (!rows.length) {
          (task.cmds || []).forEach(function (cmd, index) {
            rows.push({ key: "c" + index, t: 0, tool: "shell", text: String(cmd || "") });
          });
        }
      } else if (bucket.id === "think") {
        var rounds = Number(task.assistant) || 0;
        var calls = Number(task.calls) || 0;
        rows = [
          { key: "t1", text: "回了 " + rounds + " 轮话（这一段一共 " + calls + " 次工具调用）" },
          {
            key: "t2",
            text: rounds ? "平均每 " + Math.round((calls / Math.max(1, rounds)) * 10) / 10 + " 次工具调用回一轮" : "没有记到回复",
          },
        ];
      } else {
        rows = bucket.tools.slice(0, 8).map(function (row, index) {
          return { key: "o" + index, tool: row[0], text: "用了 " + row[1] + " 次" };
        });
        if (!rows.length) rows = [{ key: "o0", text: "这一段没有归到已知类别" }];
      }
      if (task.sum && task.sum.title) {
        rows.push({ key: "sum", text: "这段的结论：" + task.sum.title, head: true });
      }
      return rows;
    }

    /** 点一行「改过的文件」→ 让本机资源管理器定位过去（和日历详情里那个是同一个接口）。 */
    function revealInExplorer(path) {
      return fetch(REVEAL_API + "?path=" + encodeURIComponent(path), {
        headers: { accept: "application/json" },
        cache: "no-store",
      })
        .then(function (res) {
          return res.json();
        })
        .then(function (json) {
          if (json && json.ok) return { ok: true };
          return { ok: false, error: (json && json.error) || "未知原因" };
        })
        .catch(function (err) {
          return { ok: false, error: (err && err.message) || String(err) };
        });
    }

    /**
     * 「这一小段怎么花的」浮窗：不再占着左半边日历，而是一个可以拖着走的标签小页。
     * 双击标题栏也能换位置，× 关上时先播一下收起的动画。
     */
    /**
     * 总结页里的「这天怎么过的」环形图：
     * 把整天的工具调用按 检索/写入/执行/其他 分桶，再叠上模型回话次数（思考）。
     * 点一块看这一类的明细，和上面那张浮动饼图同一套配色与规则。
     */
    function DayPie(props) {
      var day = props && props.day;
      var data = pieFromCounts((day && day.tools) || {}, (day && day.assistant) || 0);
      var initial = data.list.length ? data.list[0].id : null;
      var [pick, setPick] = useState(initial);
      if (!data.total) return null;
      var C = 2 * Math.PI * 52;
      var offset = 0;
      var active = null;
      data.list.forEach(function (bucket) {
        if (bucket.id === pick) active = bucket;
      });
      if (!active) active = data.list[0];
      return h(
        "div",
        { className: "dcw-daypie" },
        h(
          "div",
          { className: "dcw-daypie-figure" },
          h(
            "svg",
            { viewBox: "0 0 132 132", className: "dcw-daypie-svg", role: "img", "aria-label": "这一天的工作流程占比" },
            h("circle", { cx: 66, cy: 66, r: 52, fill: "none", stroke: "color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)", strokeWidth: 18 }),
            data.list.map(function (bucket) {
              var len = bucket.share * C;
              var dash = { strokeDasharray: len + " " + (C - len), strokeDashoffset: -offset, strokeWidth: bucket.id === active.id ? 23 : 18 };
              offset += len;
              return h("circle", {
                key: bucket.id,
                cx: 66,
                cy: 66,
                r: 52,
                fill: "none",
                stroke: bucket.color,
                transform: "rotate(-90 66 66)",
                style: {
                  transition: "stroke-width .2s var(--dcw-spring), opacity .2s ease, filter .2s ease",
                  opacity: bucket.id === active.id ? 1 : 0.72,
                  cursor: "pointer",
                  filter: bucket.id === active.id ? "drop-shadow(0 0 7px " + bucket.color + "66)" : "none",
                },
                onMouseEnter: function () {
                  setPick(bucket.id);
                },
                onClick: function () {
                  setPick(bucket.id);
                },
                ...dash,
              });
            }),
            h("text", { x: 66, y: 62, textAnchor: "middle", className: "dcw-daypie-num" }, String(data.total)),
            h("text", { x: 66, y: 78, textAnchor: "middle", className: "dcw-daypie-cap" }, "次动作")
          )
        ),
        h(
          "div",
          { className: "dcw-daypie-side" },
          h(
            "div",
            { className: "dcw-daypie-legend" },
            data.list.map(function (bucket) {
              return h(
                "button",
                {
                  key: bucket.id,
                  type: "button",
                  className: "dcw-daypie-row" + (bucket.id === active.id ? " dcw-daypie-row-on" : ""),
                  onClick: function () {
                    setPick(bucket.id);
                  },
                },
                h("i", { className: "dcw-daypie-dot", style: { background: bucket.color } }),
                h("span", { className: "dcw-daypie-name" }, bucket.name),
                h("span", { className: "dcw-daypie-val" }, Math.round(bucket.share * 100) + "%"),
                h("span", { className: "dcw-daypie-count" }, String(bucket.count))
              );
            })
          ),
          h(
            "div",
            { className: "dcw-daypie-detail" },
            active.name +
              " · " +
              Math.round(active.share * 100) +
              "% · " +
              active.count +
              " 次" +
              (active.tools.length
                ? "：" +
                  active.tools
                    .slice(0, 4)
                    .map(function (pair) {
                      return pair[0] + " ×" + pair[1];
                    })
                    .join("、")
                : "")
          )
        )
      );
    }

    function PieCard(props) {
      var [state, setState] = useState({ loading: true, error: "", task: null, title: "" });
      var [pick, setPick] = useState("");
      var [notice, setNotice] = useState("");
      var [grow, setGrow] = useState(false);
      var [closing, setClosing] = useState(false);
      var [pos, setPos] = useState(null);
      var dragRef = useRef(null);

      useEffect(
        function () {
          var raf = requestAnimationFrame(function () {
            setGrow(true);
          });
          return function () {
            cancelAnimationFrame(raf);
          };
        },
        []
      );

      // 默认摆在大日历右侧偏上；第一次拿到视口尺寸后再定位，避免算出负数。
      useEffect(
        function () {
          if (pos) return;
          var width = Math.min(468, (window.innerWidth || 1200) - 80);
          setPos({
            x: Math.max(24, Math.round(((window.innerWidth || 1200) - width) / 2)),
            y: Math.max(72, Math.round(((window.innerHeight || 800) - 460) / 2)),
          });
        },
        [pos]
      );

      function close() {
        if (closing) return;
        setClosing(true);
        setTimeout(function () {
          if (props.onClose) props.onClose();
        }, 170);
      }

      function onGrab(event) {
        if (event.button !== 0) return;
        // 标题栏里的按钮（尤其右上角 ×）不能当拖拽把手：pointer capture 会把 click 抢走，点了没反应。
        var target = event.target;
        if (target && target.closest && target.closest("button")) return;
        var pointerId = event.pointerId;
        var startX = event.clientX;
        var startY = event.clientY;
        var origin = pos || { x: 0, y: 0 };
        dragRef.current = { pointerId, startX, startY, origin };
        try {
          event.currentTarget.setPointerCapture(pointerId);
        } catch {
          // 某些环境不支持捕获，忽略即可，仍然靠 move 事件拖。
        }
      }

      function onGrabMove(event) {
        var drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        var width = Math.min(468, (window.innerWidth || 1200) - 40);
        var x = drag.origin.x + (event.clientX - drag.startX);
        var y = drag.origin.y + (event.clientY - drag.startY);
        var maxX = Math.max(8, (window.innerWidth || 1200) - width - 8);
        var maxY = Math.max(8, (window.innerHeight || 800) - 80);
        setPos({ x: Math.min(maxX, Math.max(8, x)), y: Math.min(maxY, Math.max(8, y)) });
      }

      function onGrabEnd(event) {
        var drag = dragRef.current;
        if (!drag) return;
        try {
          event.currentTarget.releasePointerCapture(drag.pointerId);
        } catch {
          // ignore
        }
        dragRef.current = null;
      }

      useEffect(
        function () {
          function onKey(event) {
            if (event.key === "Escape") close();
          }
          window.addEventListener("keydown", onKey);
          return function () {
            window.removeEventListener("keydown", onKey);
          };
        },
        [closing]
      );

      // 换片区时把「已定位到…」之类的提示收掉，免得张冠李戴。
      useEffect(
        function () {
          setNotice("");
        },
        [pick, props.t]
      );

      useEffect(
        function () {
          var alive = true;
          var url =
            TASK_API + "?session=" + encodeURIComponent(props.sessionId || "") + "&t=" + encodeURIComponent(String(props.t || ""));
          fetch(url, { headers: { accept: "application/json" }, cache: "no-store" })
            .then(function (res) {
              return res.json();
            })
            .then(function (json) {
              if (!alive) return;
              if (json && json.ok && json.task) {
                setState({ loading: false, error: "", task: json.task, title: json.sessionTitle || "" });
              } else {
                setState({ loading: false, error: (json && json.error) || "读不到这一小段", task: null, title: "" });
              }
            })
            .catch(function () {
              if (alive) setState({ loading: false, error: "读不到这一小段", task: null, title: "" });
            });
          return function () {
            alive = false;
          };
        },
        [props.sessionId, props.t]
      );

      var task = state.task;
      var groups = pieGroups(task);
      var active = null;
      for (var i = 0; i < groups.list.length; i += 1) {
        if (groups.list[i].id === pick) active = groups.list[i];
      }
      if (!active && groups.list.length) active = groups.list[0];

      var R = 62;
      var C = 2 * Math.PI * R;
      var offset = 0;
      var segs = groups.list.map(function (bucket) {
        var len = Math.max(0, C * bucket.share);
        var row = { bucket: bucket, len: len, offset: offset };
        offset += len;
        return row;
      });

      return h(
        "aside",
        {
          className: cs("dcw-piecard dcw-vars", grow && "dcw-piecard-grow", closing && "dcw-piecard-out"),
          style: pos ? { left: pos.x + "px", top: pos.y + "px" } : { left: "20%", top: "20%", opacity: 0 },
          "aria-label": "这一段的时间分布",
        },
        h(
          "div",
          {
            className: "dcw-piecard-hd",
            onPointerDown: onGrab,
            onPointerMove: onGrabMove,
            onPointerUp: onGrabEnd,
            onPointerCancel: onGrabEnd,
          },
          h(
            "div",
            { className: "dcw-piepage-title" },
            "这一段怎么花的",
            h(
              "span",
              { className: "dcw-piepage-kicker" },
              (state.title ? state.title + " · " : "") + (task && task.t ? clockOf(task.t) : "")
            )
          ),
          h(
            "button",
            {
              type: "button",
              className: "dcw-x",
              "aria-label": "关闭",
              title: "关闭",
              onClick: function (event) {
                event.stopPropagation();
                close();
              },
            },
            "×"
          )
        ),
        state.loading
          ? h("div", { className: "dcw-hint" }, "正在读这一小段…")
          : state.error
          ? h(EmptyHint, null, state.error)
          : !groups.total
          ? h(EmptyHint, null, "这一小段没有工具调用记录。")
          : h(
              "div",
              { className: "dcw-piepage-body" },
              h(
                "div",
                { className: "dcw-pie-wrap" },
                h(
                  "svg",
                  { viewBox: "0 0 160 160", className: "dcw-pie" },
                  h("circle", {
                    cx: 80,
                    cy: 80,
                    r: R,
                    fill: "none",
                    stroke: "color-mix(in srgb, var(--dsw-alias-bg-layer-3) 72%, transparent)",
                    strokeWidth: 24,
                  }),
                  segs.map(function (row) {
                    var on = active && active.id === row.bucket.id;
                    return h("circle", {
                      key: row.bucket.id,
                      cx: 80,
                      cy: 80,
                      r: R,
                      fill: "none",
                      stroke: row.bucket.color,
                      strokeWidth: on ? 30 : 24,
                      strokeDasharray: grow ? row.len + " " + (C - row.len) : "0 " + C,
                      strokeDashoffset: -row.offset,
                      transform: "rotate(-90 80 80)",
                      className: cs("dcw-pie-seg", on && "dcw-pie-seg-on"),
                      onClick: function () {
                        setPick(row.bucket.id);
                      },
                    });
                  })
                ),
                h(
                  "div",
                  { className: "dcw-pie-center" },
                  h("b", null, String(groups.total)),
                  h("span", null, "次动作")
                )
              ),
              h(
                "div",
                { className: "dcw-pie-legend" },
                groups.list.map(function (bucket) {
                  var on = active && active.id === bucket.id;
                  return h(
                    "button",
                    {
                      key: bucket.id,
                      type: "button",
                      className: cs("dcw-pie-row", on && "dcw-pie-row-on"),
                      onClick: function () {
                        setPick(bucket.id);
                      },
                    },
                    h("span", { className: "dcw-pie-dot", style: { background: bucket.color } }),
                    h("span", { className: "dcw-pie-name" }, bucket.name),
                    h("span", { className: "dcw-pie-pct" }, Math.round(bucket.share * 100) + "%"),
                    h("span", { className: "dcw-pie-count" }, String(bucket.count))
                  );
                })
              ),
              active
                ? h(
                    "div",
                    { className: "dcw-pie-detail" },
                    h(
                      "div",
                      { className: "dcw-pie-detail-hd" },
                      h("span", { className: "dcw-pie-dot", style: { background: active.color } }),
                      h("span", { className: "dcw-pie-detail-title" }, active.name + " · " + Math.round(active.share * 100) + "%"),
                      h("span", { className: "dcw-hint" }, active.count + " 次")
                    ),
                    // key 换掉 → 每次换片区都重播一次「一行一行落下来」的动画。
                    h(
                      "div",
                      { key: "rows-" + active.id, className: "dcw-pie-rows" },
                      pieRows(task, active).map(function (row, index) {
                        var style = { animationDelay: Math.min(index * 34, 340) + "ms" };
                        if (row.path) {
                          return h(
                            "button",
                            {
                              key: row.key,
                              type: "button",
                              className: "dcw-pie-line dcw-pie-file",
                              style: style,
                              title: row.path + "\n点一下在资源管理器里定位",
                              onClick: function () {
                                revealInExplorer(row.path).then(function (result) {
                                  setNotice(result.ok ? "已在资源管理器里定位：" + shortPath(row.path) : "没能定位：" + result.error);
                                });
                              },
                            },
                            h("span", { className: "dcw-pie-line-t" }, row.t ? clockOf(row.t) : ""),
                            h("span", { className: "dcw-pie-line-k" }, row.tool || ""),
                            h("span", { className: "dcw-pie-line-x" }, row.text),
                            h("span", { className: "dcw-pie-line-go" }, "↗")
                          );
                        }
                        return h(
                          "div",
                          { key: row.key, className: cs("dcw-pie-line", row.head && "dcw-pie-line-head"), style: style },
                          row.t ? h("span", { className: "dcw-pie-line-t" }, clockOf(row.t)) : null,
                          row.tool ? h("span", { className: "dcw-pie-line-k" }, row.tool) : null,
                          h("span", { className: "dcw-pie-line-x" }, row.text)
                        );
                      })
                    ),
                    notice ? h("div", { className: "dcw-hint" }, notice) : null,
                    task && task.text ? h("div", { className: "dcw-pie-quote" }, "「" + task.text + "」") : null
                  )
                : null,
              h(
                "div",
                { className: "dcw-sect" },
                h("div", { className: "dcw-sect-h" }, "工具明细"),
                h(
                  "div",
                  { className: "dcw-pie-tools" },
                  Object.keys((task && task.tools) || {})
                    .sort(function (a, b) {
                      return Number(task.tools[b]) - Number(task.tools[a]);
                    })
                    .slice(0, 10)
                    .map(function (name) {
                      return h("span", { key: "t" + name, className: "dcw-tag" }, name + " " + task.tools[name]);
                    })
                )
              ),
              h("div", { className: "dcw-hint" }, "点上面任意一块（或左边一行），下面换这一块的总结。")
            )
      );
    }

    function MindMap(props) {
      var tasks = props.tasks || [];
      var [pos, setPos] = useState({});
      var [dragId, setDragId] = useState("");
      var posRef = useRef({});
      var dragRef = useRef(null);
      var movedRef = useRef(false);

      posRef.current = pos;

      useEffect(
        function () {
          setPos(props.layout && typeof props.layout === "object" ? props.layout : {});
        },
        [props.sessionId]
      );

      // 大项按 5 列网格排；小项挂在各自大项下面，跟着大项一起挪。
      function baseOf(index) {
        var col = index % 5;
        var row = Math.floor(index / 5);
        return { x: 24 + col * 206 + (row % 2 ? 26 : 0), y: 20 + row * 236 };
      }

      var nodes = [];
      tasks.forEach(function (task, index) {
        var base = baseOf(index);
        var points = task.sum && Array.isArray(task.sum.points) ? task.sum.points : [];
        nodes.push({
          key: "p" + task.id,
          task: task,
          index: index,
          kind: "task",
          base: base,
          text: (task.sum && task.sum.title) || task.text,
        });
        points.slice(0, 4).forEach(function (text, i) {
          nodes.push({
            key: "c" + task.id + "-" + i,
            task: task,
            index: index,
            kind: "point",
            base: { x: base.x + 26, y: base.y + TASK_H + 12 + i * (POINT_H + 6) },
            text: text,
          });
        });
      });

      function at(node) {
        var saved = pos[node.key];
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return saved;
        return node.base;
      }

      function startDrag(event, node) {
        if (event.button !== 0) return;
        var point = at(node);
        // 用「按下时的指针位置 + 当时节点位置」算增量，避免画布滚动/缩放时坐标系错位。
        dragRef.current = { id: node.key, sx: event.clientX, sy: event.clientY, px: point.x, py: point.y };
        movedRef.current = false;
        setDragId(node.key);
        event.preventDefault();
      }

      useEffect(
        function () {
          if (!dragId) return;
          function move(event) {
            var info = dragRef.current;
            if (!info) return;
            movedRef.current = true;
            setPos(function (prev) {
              var next = Object.assign({}, prev);
              next[info.id] = {
                x: Math.max(2, Math.round(info.px + event.clientX - info.sx)),
                y: Math.max(2, Math.round(info.py + event.clientY - info.sy)),
              };
              posRef.current = next;
              return next;
            });
          }
          function up() {
            var info = dragRef.current;
            dragRef.current = null;
            setDragId("");
            if (info && movedRef.current && typeof props.onLayout === "function") props.onLayout(posRef.current);
          }
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up, { once: true });
          return function () {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
          };
        },
        [dragId]
      );

      var placed = nodes.map(function (node) {
        return { node: node, p: at(node) };
      });
      var width = 520;
      var height = 240;
      placed.forEach(function (row) {
        if (row.p.x + TASK_W + 20 > width) width = row.p.x + TASK_W + 20;
        if (row.p.y + TASK_H + 60 > height) height = row.p.y + TASK_H + 60;
      });

      var byKey = {};
      placed.forEach(function (row) {
        byKey[row.node.key] = row.p;
      });
      var edges = [];
      placed.forEach(function (row) {
        if (row.node.kind !== "task") return;
        var parentPoint = row.p;
        placed.forEach(function (child) {
          if (child.node.kind !== "point" || child.node.task.id !== row.node.task.id) return;
          edges.push({ key: row.node.key + ">" + child.node.key, from: parentPoint, to: child.p, dotted: true });
        });
      });

      var lastTaskId = tasks.length ? String(tasks[tasks.length - 1].id) : "";
      var missing = tasks.filter(function (task) {
        return !(task.sum && task.sum.title);
      }).length;

      return h(
        "div",
        {
          className: cs("dcw-map", props.full && "dcw-map-full", !props.full && props.grow && "dcw-map-grow"),
          onDoubleClick: function (event) {
            // 双击节点是「看那天的总结」，别把面板也一起收起来。
            var target = event.target;
            if (target && target.closest && target.closest(".dcw-node")) return;
            if (props.full) {
              if (props.onExpand) props.onExpand();
              return;
            }
            if (props.onToggleGrow) props.onToggleGrow();
          },
          title: props.full ? "双击回到日历" : props.grow ? "双击往上收" : "双击往下拉",
        },
        h(
          "div",
          { className: "dcw-map-hd" },
          h("span", { className: "dcw-map-title" }, "工作进度"),
          h(
            "span",
            { className: "dcw-hint" },
            tasks.length + " 步" + (missing ? " · " + missing + " 步还没归纳" : "") + " · 拖动可挪，双击看那天的总结"
          ),
          missing ? h("button", { type: "button", className: "dcw-btn dcw-btn-xs", onClick: props.onSummarize, disabled: props.summarizing }, props.summarizing ? "AI 归纳中…" : "AI 归纳") : null,
          h(
            "button",
            {
              type: "button",
              className: "dcw-btn dcw-btn-xs",
              onClick: props.full ? props.onExpand : props.onToggleGrow,
              title: props.full ? "回到日历" : props.grow ? "收回一截" : "往下拉高",
            },
            props.full ? "收起" : props.grow ? "收一截" : "拉高"
          )
        ),
        tasks.length
          ? h(
              "div",
              { className: "dcw-map-canvas" },
              h(
                "div",
                {
                  className: "dcw-map-stage",
                  // 内容比框小的时候铺满整框，比框大就撑开让画布自己滚。
                  style: { width: "max(100%, " + width + "px)", height: "max(100%, " + height + "px)" },
                },
                h(
                "svg",
                { className: "dcw-map-edges", width: width, height: height, "aria-hidden": "true" },
                edges.map(function (edge) {
                  return h("path", {
                    key: edge.key,
                    d:
                      "M " + (edge.from.x + 28) + " " + (edge.from.y + TASK_H - 10) +
                      " C " + (edge.from.x + 28) + " " + (edge.from.y + TASK_H + 22) +
                      ", " + (edge.to.x - 6) + " " + (edge.to.y - 6) +
                      ", " + (edge.to.x - 6) + " " + (edge.to.y + 2),
                    fill: "none",
                    stroke: "var(--dcw-accent)",
                    "stroke-opacity": "0.34",
                    "stroke-width": "1.4",
                    "stroke-linecap": "round",
                  });
                })
              ),
              placed.map(function (row) {
                var node = row.node;
                var point = row.p;
                var isLive = node.kind === "task" && String(node.task.id) === lastTaskId;
                var style = { left: point.x + "px", top: point.y + "px" };
                if (node.kind === "task") {
                  style.width = TASK_W + "px";
                  style.minHeight = TASK_H + "px";
                } else {
                  style.width = POINT_W + "px";
                  style.minHeight = POINT_H + "px";
                }
                return h(
                  "button",
                  {
                    key: node.key,
                    type: "button",
                    className: cs(
                      "dcw-node",
                      node.kind === "point" && "dcw-node-point",
                      dragId === node.key && "dcw-node-drag",
                      node.kind === "task" && node.task.errors > 0 && "dcw-node-err",
                      isLive && "dcw-node-live"
                    ),
                    style: style,
                    onPointerDown: function (event) {
                      startDrag(event, node);
                    },
                    onClick: function () {
                      if (movedRef.current) return;
                      if (props.onJump) props.onJump(node.task.day);
                    },
                    onDoubleClick: function () {
                      if (props.onPeek) props.onPeek(node.task.day);
                    },
                    title: node.text,
                  },
                  node.kind === "task"
                    ? [
                        h("span", { key: "t", className: "dcw-node-step" }, "第 " + (node.index + 1) + " 步 · " + clockOf(node.task.t)),
                        h("span", { key: "x", className: "dcw-node-text" }, node.text.length > 48 ? node.text.slice(0, 48) + "…" : node.text),
                        h(
                          "span",
                          { key: "m", className: "dcw-node-meta" },
                          node.task.calls + " 工具",
                          node.task.files.length ? " · " + node.task.files.length + " 文件" : "",
                          node.task.errors ? " · " + node.task.errors + " 次报错" : ""
                        ),
                      ]
                    : [h("span", { key: "d", className: "dcw-node-dot" }), h("span", { key: "x", className: "dcw-node-point-text" }, node.text)]
                );
              })
              )
            )
          : h("div", { className: "dcw-hint" }, "这段对话还没有可画进导图的步骤。")
      );
    }

    /* ------------------------------------------------------------ 图标 */

    function CalendarIcon() {
      // 左侧栏那颗图标：直接用插件图标（/daily-calendar/api/icon 由 host 直出）
      return h(
        "img",
        {
          className: "dcw-navicon",
          src: "/daily-calendar/api/icon",
          alt: "",
          "aria-hidden": "true",
          draggable: false,
        }
      );
    }

    /* ------------------------------------------------------------ 样式 */

    var CSS = [
      ".dcw-root{display:flex;flex-direction:column;--dcw-accent:var(--dsw-static-deepseek-500, rgb(65, 118, 230));--dcw-accent-2:var(--dsw-static-deepseek-400, var(--dcw-accent));height:100%;min-height:0;box-sizing:border-box;padding:22px 26px 14px;gap:16px;color:var(--dsw-alias-label-primary);font:inherit;position:relative;}",
      ".dcw-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;}",
      ".dcw-title{font-size:19px;font-weight:600;letter-spacing:.01em;}",
      ".dcw-sub{font-size:12px;color:var(--dsw-alias-label-tertiary);margin-top:3px;}",
      ".dcw-nav{display:flex;align-items:center;gap:8px;}",
      ".dcw-month{font-size:13px;font-weight:600;min-width:104px;text-align:center;color:var(--dsw-alias-label-secondary);}",
      ".dcw-btn{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);border-radius:9px;padding:5px 11px;font:inherit;font-size:12px;cursor:pointer;transition:background .12s ease,color .12s ease,border-color .12s ease;}",
      ".dcw-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}",
      ".dcw-icon{padding:4px 10px;font-size:14px;line-height:1.2;}",
      ".dcw-btn-xs{padding:3px 9px;font-size:11.5px;border-radius:7px;}",
      ".dcw-btn:disabled{opacity:.55;cursor:default;}",
      ".dcw-sumcard{border:1px solid var(--dsw-alias-border-l3);border-left:2px solid var(--dcw-accent);background:var(--dsw-alias-bg-layer-2);border-radius:16px;padding:11px 13px;display:flex;flex-direction:column;gap:7px;}",
      ".dcw-sumhead{display:flex;align-items:center;justify-content:space-between;gap:8px;}",
      ".dcw-sumright{display:inline-flex;align-items:center;gap:8px;}",
    ".dcw-daypie{display:flex;gap:16px;align-items:center;margin:12px 0 4px;padding:12px 14px;border-radius:18px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-base) 72%, transparent);}",
    ".dcw-daypie-figure{flex:0 0 auto;width:118px;height:118px;}",
    ".dcw-daypie-svg{width:118px;height:118px;display:block;}",
    ".dcw-daypie-num{font-size:20px;font-weight:700;fill:var(--dsw-alias-label-primary);}",
    ".dcw-daypie-cap{font-size:9.5px;fill:var(--dsw-alias-label-tertiary);}",
    ".dcw-daypie-side{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:6px;}",
    ".dcw-daypie-legend{display:flex;flex-direction:column;gap:1px;max-width:360px;}",
    ".dcw-daypie-row{display:flex;align-items:center;gap:8px;padding:3px 6px;width:100%;border:0;border-radius:9px;background:transparent;cursor:pointer;font-family:inherit;font-size:11.5px;color:var(--dsw-alias-label-secondary);text-align:left;}",
    ".dcw-daypie-row:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);}",
    ".dcw-daypie-row-on{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);color:var(--dsw-alias-label-primary);}",
    ".dcw-daypie-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;}",
    ".dcw-daypie-name{flex:1 1 auto;min-width:0;}",
    ".dcw-daypie-val{font-variant-numeric:tabular-nums;}",
    ".dcw-daypie-count{min-width:34px;text-align:right;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}",
    ".dcw-daypie-detail{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-sumlabel{font-size:11.5px;letter-spacing:.08em;color:var(--dsw-alias-label-caption);text-transform:uppercase;}",
      ".dcw-summeta{font-size:10.5px;color:var(--dsw-alias-label-dimmed);}",
      ".dcw-sumtext{font-size:13px;line-height:1.62;color:var(--dsw-alias-label-primary);word-break:break-word;}",
      ".dcw-sumtext.dcw-dim{color:var(--dsw-alias-label-tertiary);}",
      ".dcw-sumacts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}",
      ".dcw-body{display:flex;gap:16px;min-height:0;flex:1;align-items:stretch;}",
      ".dcw-cal{flex:1 1 56%;min-width:0;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;}",
      ".dcw-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;padding:10px 12px 12px;overflow:auto;flex:1;align-content:start;}",
      ".dcw-wd{font-size:11.5px;color:var(--dsw-alias-label-caption);text-align:center;padding:4px 0 2px;letter-spacing:.06em;}",
      ".dcw-cell{position:relative;min-height:76px;border-radius:11px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base);padding:7px 8px;display:flex;flex-direction:column;gap:5px;cursor:pointer;text-align:left;font:inherit;color:inherit;transition:border-color .12s ease,background .12s ease;}",
      ".dcw-cell:hover{border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-interactive-bg-hover);}",
      ".dcw-out{opacity:.42;}",
      ".dcw-today{box-shadow:inset 0 0 0 1.5px var(--dcw-accent);}",
      ".dcw-sel{border-color:var(--dcw-accent);}",
      ".dcw-daynum{font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary);}",
      ".dcw-today .dcw-daynum{color:var(--dcw-accent);}",
      ".dcw-marks{display:flex;flex-direction:column;gap:2px;margin-top:auto;}",
      ".dcw-mark{font-size:10.5px;line-height:1.35;color:var(--dsw-alias-label-tertiary);white-space:nowrap;}",
      ".dcw-detail{flex:1 1 44%;min-width:0;display:flex;border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;}",
      ".dcw-dpanel{flex:1;min-width:0;overflow:auto;padding:16px 18px 18px;display:flex;flex-direction:column;gap:14px;}",
      ".dcw-dhead{display:flex;flex-direction:column;gap:2px;}",
      ".dcw-dtitle{font-size:15px;font-weight:600;letter-spacing:.02em;}",
      ".dcw-dsub{font-size:12px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-stats{display:flex;flex-wrap:wrap;gap:8px;}",
      ".dcw-stat{display:flex;flex-direction:column;align-items:flex-start;gap:1px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);border-radius:10px;padding:6px 10px;min-width:58px;}",
      ".dcw-stat-v{font-size:15px;font-weight:600;line-height:1.1;}",
      ".dcw-stat-k{font-size:10.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-sessions{display:flex;flex-wrap:wrap;gap:6px;}",
      ".dcw-chip{font-size:11.5px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l3);border-radius:999px;padding:3px 9px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:transparent;font-family:inherit;cursor:pointer;transition:border-color .12s ease,color .12s ease,background .12s ease;}",
      ".dcw-chip:hover{border-color:var(--dcw-accent);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);}",
      ".dcw-sect{display:flex;flex-direction:column;gap:6px;}",
      ".dcw-sect-h{font-size:11.5px;letter-spacing:.08em;color:var(--dsw-alias-label-caption);text-transform:uppercase;}",
      ".dcw-prompt{display:flex;gap:8px;width:100%;text-align:left;font-family:inherit;font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-primary);background:transparent;border:0;border-radius:7px;padding:2px 4px;margin:0 -4px;cursor:pointer;transition:background .12s ease;}",
      ".dcw-prompt:hover{background:var(--dsw-alias-interactive-bg-hover);}",
      ".dcw-time{flex:0 0 auto;font-size:11.5px;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums;padding-top:2px;}",
      ".dcw-ptext{min-width:0;word-break:break-word;}",
      ".dcw-row{display:flex;gap:8px;align-items:baseline;font-size:12px;}",
      ".dcw-tag{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l3);border-radius:5px;padding:1px 5px;}",
      ".dcw-mono{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);}",
      ".dcw-cmd{display:flex;gap:8px;align-items:baseline;}",
      ".dcw-cmd code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-radius:6px;padding:2px 7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}",
      ".dcw-bars{display:flex;flex-direction:column;gap:5px;}",
    ".dcw-file{width:100%;border:0;background:transparent;padding:3px 8px;border-radius:10px;text-align:left;cursor:pointer;font-family:inherit;font-size:12px;color:inherit;transition:background .18s var(--dcw-spring),transform .18s var(--dcw-spring);overflow:hidden;}",
    ".dcw-file .dcw-mono{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    ".dcw-file:hover{background:var(--dsw-alias-interactive-bg-hover);}",
    ".dcw-file:active{transform:scale(.995);}",
    ".dcw-filemsg{margin-top:4px;}",
      ".dcw-bar-row{display:flex;align-items:center;gap:8px;font-size:11.5px;}",
      ".dcw-bar-name{flex:0 0 84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}",
      ".dcw-bar-track{flex:1;height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);overflow:hidden;}",
      ".dcw-bar-fill{display:block;height:100%;border-radius:999px;background:var(--dcw-accent);opacity:.75;}",
      ".dcw-bar-count{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}",
      ".dcw-empty{font-size:12.5px;color:var(--dsw-alias-label-tertiary);padding:8px 0;}",
      ".dcw-hint{font-size:11.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-progress{display:flex;align-items:center;gap:9px;font-size:11.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-progress-err{color:var(--dsw-alias-state-error-primary);}",
      ".dcw-spinner{width:11px;height:11px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2);border-top-color:var(--dcw-accent);animation:dcw-spin .9s linear infinite;}",
      "@keyframes dcw-spin{to{transform:rotate(360deg);}}",
      "@media (max-width:1080px){.dcw-body{flex-direction:column;}.dcw-cal{flex:0 0 auto;}.dcw-detail{flex:1 1 auto;min-height:220px;}.dcw-cell{min-height:64px;}}",
    ].join("\n");

    // iOS 26「Liquid Glass」风格覆盖层：叠在基础样式之后，同选择器后者生效。
    var IOS_CSS = [
      ".dcw-root{--dcw-accent:var(--dsw-static-deepseek-500, rgb(65, 118, 230));--dcw-accent-2:var(--dsw-static-deepseek-400, var(--dcw-accent));--dcw-hair:color-mix(in srgb, var(--dsw-alias-border-l3) 58%, transparent);--dcw-glass:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent);--dcw-glass-2:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 76%, transparent);--dcw-shadow:0 1px 1px rgba(0,0,0,.04),0 18px 40px -24px rgba(0,0,0,.32);--dcw-spring:cubic-bezier(.22,1,.28,1);--dcw-row:112px;--dcw-gap:8px;--dcw-cellpad:9px 10px;",
      "font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','SF Pro Display','PingFang SC','HarmonyOS Sans SC','Microsoft YaHei UI',sans-serif;-webkit-font-smoothing:antialiased;padding:26px 30px 18px;gap:18px;",
      "background:radial-gradient(1000px 520px at 8% -18%, color-mix(in srgb, var(--dcw-accent) 20%, transparent), transparent 70%),radial-gradient(820px 460px at 96% 2%, color-mix(in srgb, var(--dcw-accent-2) 15%, transparent), transparent 74%),linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-base) 96%, transparent), color-mix(in srgb, var(--dsw-alias-bg-layer-2) 90%, transparent));}",
      ".dcw-head{padding:0 2px;gap:14px;}",
      ".dcw-title{font-size:22px;font-weight:700;letter-spacing:-.015em;}",
      ".dcw-sub{font-size:12.5px;letter-spacing:.004em;margin-top:4px;}",
      ".dcw-nav{background:var(--dcw-glass-2);-webkit-backdrop-filter:blur(24px) saturate(170%);backdrop-filter:blur(24px) saturate(170%);border:1px solid var(--dcw-hair);border-radius:999px;padding:4px;gap:2px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 34%, transparent),0 10px 24px -18px rgba(0,0,0,.4);}",
      ".dcw-nav .dcw-btn{border:0;background:transparent;border-radius:999px;padding:6px 12px;font-size:12.5px;box-shadow:none;}",
      ".dcw-nav .dcw-btn:hover{background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 65%, transparent);}",
      ".dcw-nav .dcw-btn:last-child{background:color-mix(in srgb, var(--dcw-accent) 18%, transparent);color:var(--dcw-accent);font-weight:600;}",
      ".dcw-nav .dcw-btn:last-child:hover{background:color-mix(in srgb, var(--dcw-accent) 26%, transparent);}",
      ".dcw-month{font-size:13.5px;font-weight:600;min-width:92px;letter-spacing:.01em;}",
      ".dcw-btn{border:1px solid var(--dcw-hair);background:var(--dcw-glass-2);-webkit-backdrop-filter:blur(18px) saturate(160%);backdrop-filter:blur(18px) saturate(160%);border-radius:999px;padding:6px 13px;font-size:12.5px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 26%, transparent);transition:transform .22s var(--dcw-spring),background .18s ease,color .18s ease,border-color .18s ease,box-shadow .22s ease;}",
      ".dcw-btn:hover{transform:translateY(-1px);box-shadow:inset 0 1px 0 color-mix(in srgb, white 30%, transparent),0 10px 22px -16px rgba(0,0,0,.45);}",
      ".dcw-btn:active{transform:scale(.97);}",
      ".dcw-body{gap:18px;}",
      ".dcw-cal,.dcw-detail{border-radius:26px;border:1px solid var(--dcw-hair);background:transparent;box-shadow:inset 0 1px 0 color-mix(in srgb, white 30%, transparent),var(--dcw-shadow);position:relative;}",
      ".dcw-cal::before,.dcw-detail::before{content:'';position:absolute;inset:0;border-radius:inherit;background:var(--dcw-glass);-webkit-backdrop-filter:blur(30px) saturate(175%);backdrop-filter:blur(30px) saturate(175%);pointer-events:none;z-index:0;}",
      ".dcw-cal>*,.dcw-detail>*{position:relative;z-index:1;}",
      ".dcw-grid{gap:var(--dcw-gap,8px);padding:12px 14px 16px;grid-auto-rows:minmax(84px,var(--dcw-row,108px));align-content:start;}",
      ".dcw-cal-foot{display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px;margin-top:auto;padding:9px 15px 11px;border-top:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 38%, transparent);font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;letter-spacing:.01em;}",
      ".dcw-wd{font-size:10.5px;letter-spacing:.12em;padding:6px 0 4px;text-transform:uppercase;}",
      ".dcw-cell{min-height:78px;border-radius:18px;border:1px solid transparent;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 46%, transparent);padding:8px 9px;gap:6px;overflow:hidden;transition:transform .24s var(--dcw-spring),box-shadow .24s var(--dcw-spring),background .18s ease,border-color .18s ease;box-shadow:inset 0 1px 0 color-mix(in srgb, white 22%, transparent);}",
      ".dcw-cell:hover{transform:translateY(-2px) scale(1.015);border-color:color-mix(in srgb, var(--dcw-accent) 34%, transparent);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent);box-shadow:0 12px 26px -18px rgba(0,0,0,.5);}",
      ".dcw-cell:active{transform:scale(.975);}",
      ".dcw-out{opacity:.36;}",
      ".dcw-today{box-shadow:inset 0 0 0 1.5px color-mix(in srgb, var(--dcw-accent) 62%, transparent),inset 0 1px 0 color-mix(in srgb, white 25%, transparent);}",
      ".dcw-sel{box-shadow:0 0 0 2px color-mix(in srgb, var(--dcw-accent) 48%, transparent),0 14px 28px -20px rgba(0,0,0,.55);border-color:transparent;}",
      ".dcw-daynum{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.01em;}",
      ".dcw-marks{flex-direction:row;gap:6px;flex-wrap:nowrap;overflow:hidden;line-height:1.3;}",
      ".dcw-mark-line{font-size:9.5px;line-height:1.3;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}",
      ".dcw-dpanel{padding:18px 20px 20px;gap:15px;}",
      ".dcw-dtitle{font-size:16px;font-weight:650;letter-spacing:-.005em;}",
      ".dcw-sumcard{border-radius:22px;border:1px solid color-mix(in srgb, var(--dcw-accent) 24%, var(--dcw-hair));background:linear-gradient(180deg,color-mix(in srgb, var(--dcw-accent) 10%, var(--dsw-alias-bg-layer-2)),color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, var(--dcw-accent)));padding:14px 16px;gap:9px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 34%, transparent),0 12px 26px -22px color-mix(in srgb, var(--dcw-accent) 50%, transparent);}",
      ".dcw-sumtext{font-size:13.5px;line-height:1.7;letter-spacing:.002em;position:relative;}",
      ".dcw-sumlabel{font-size:10.5px;letter-spacing:.14em;}",
      ".dcw-summeta{font-size:10.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-stats{gap:8px;}",
      ".dcw-stat{border-radius:16px;border:1px solid color-mix(in srgb, var(--dsw-alias-border-l3) 45%, transparent);background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 88%, transparent);padding:7px 12px;min-width:60px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 24%, transparent);}",
      ".dcw-stat-v{font-size:17px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.01em;}",
      ".dcw-chip{border-radius:999px;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 84%, transparent);padding:4px 11px;font-size:11.5px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 22%, transparent);}",
      ".dcw-chip:hover{transform:translateY(-1px);}",
      ".dcw-prompt{border-radius:12px;padding:5px 6px;margin:0 -6px;transition:background .18s ease,transform .2s var(--dcw-spring);}",
      ".dcw-prompt:hover{background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 70%, transparent);}",
      ".dcw-prompt:active{transform:scale(.995);}",
      ".dcw-sect-h{font-size:10.5px;letter-spacing:.12em;}",
      ".dcw-tag{border-radius:999px;padding:1px 7px;font-size:9.5px;letter-spacing:.04em;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent);}",
      ".dcw-cmd code{background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 72%, transparent);border-radius:8px;padding:3px 8px;}",
      ".dcw-bar-track{height:6px;background:color-mix(in srgb, var(--dsw-alias-bg-layer-3) 70%, transparent);}",
      ".dcw-bar-fill{background:linear-gradient(90deg,var(--dcw-accent),color-mix(in srgb, var(--dcw-accent-2) 80%, var(--dcw-accent)));opacity:.9;}",
    ".dcw-sessbars .dcw-bar-track{display:flex;gap:0;}",
    ".dcw-sessbars .dcw-bar-name{flex:0 0 160px;}",
    ".dcw-sect-h-plain{text-transform:none;letter-spacing:.02em;font-size:11.5px;}",
    ".dcw-group{display:flex;flex-direction:column;gap:8px;}",
      ".dcw-group-h{display:flex;align-items:center;gap:8px;padding:2px 2px 0;}",
      ".dcw-group-t{font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-group-m{font-size:11.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-group-x{margin-left:auto;border:none;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:12px;line-height:1;padding:3px 7px;border-radius:7px;}",
      ".dcw-group-x:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}",
      ".dcw-group-b{display:flex;flex-direction:column;gap:14px;}",
      ".dcw-statwrap{display:flex;flex-direction:column;gap:7px;}",
      ".dcw-statline{font-size:11.5px;color:var(--dsw-alias-label-caption);padding-left:2px;}",
      ".dcw-emptyday{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:48px 20px;text-align:center;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-emptyday-big{font-size:15px;color:var(--dsw-alias-label-secondary);}",
      ".dcw-emptyday-sm{font-size:12px;}",
      ".dcw-gear{width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:10px;}",
      ".dcw-tight .dcw-mark-line{display:none;}",
      ".dcw-tight .dcw-cell{min-height:58px;}",
      "@keyframes dcw-rise{from{opacity:0;transform:translateY(7px);}to{opacity:1;transform:none;}}",
      ".dcw-anim .dcw-group-b > *{animation:dcw-rise .34s cubic-bezier(.22,.8,.3,1) both;}",
      ".dcw-anim .dcw-group-b > *:nth-child(2){animation-delay:.045s;}",
      ".dcw-anim .dcw-group-b > *:nth-child(3){animation-delay:.09s;}",
      ".dcw-anim .dcw-group-b > *:nth-child(4){animation-delay:.135s;}",
      ".dcw-anim .dcw-group-b > *:nth-child(5){animation-delay:.18s;}",
      ".dcw-anim .dcw-group-b > *:nth-child(6){animation-delay:.225s;}",
    ".dcw-sect-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;}",
    ".dcw-sect-meta{font-size:10.5px;letter-spacing:0;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;}",
    ".dcw-sub .dcw-bar-name{color:var(--dsw-alias-label-secondary);}",
    ".dcw-sessbars .dcw-bar-fill{border-radius:0;opacity:.9;}",
    ".dcw-sessbars .dcw-bar-out{opacity:.38;}",
    ".dcw-bar-btn{width:100%;background:none;border:0;padding:3px 4px;margin:0 -4px;border-radius:10px;text-align:left;cursor:pointer;font:inherit;color:inherit;text-decoration:none;transition:background .18s var(--dcw-spring);}",
    ".dcw-bar-btn:hover{background:var(--dsw-alias-interactive-bg-hover);}",
    ".dcw-bar-btn:active{transform:scale(.995);}",
      ".dcw-progress{padding:8px 14px;border-radius:999px;align-self:flex-start;border:1px solid var(--dcw-hair);background:var(--dcw-glass-2);font-size:11.5px;box-shadow:inset 0 1px 0 color-mix(in srgb, white 26%, transparent);}",
      ".dcw-dpanel::-webkit-scrollbar,.dcw-grid::-webkit-scrollbar{width:8px;height:8px;}",
      ".dcw-dpanel::-webkit-scrollbar-thumb,.dcw-grid::-webkit-scrollbar-thumb{background:color-mix(in srgb, var(--dsw-alias-border-l2) 70%, transparent);border-radius:999px;border:2px solid transparent;background-clip:content-box;}",
      ".dcw-dpanel::-webkit-scrollbar-track,.dcw-grid::-webkit-scrollbar-track{background:transparent;}",
      "@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.dcw-cal,.dcw-detail,.dcw-btn,.dcw-stat,.dcw-chip,.dcw-sumcard,.dcw-progress{background:var(--dsw-alias-bg-layer-1);}}",
      "@media (prefers-reduced-motion:reduce){.dcw-cell,.dcw-btn,.dcw-chip,.dcw-prompt{transition:none;}.dcw-cell:hover{transform:none;}}",
      "@media (max-width:1080px){.dcw-cell{min-height:66px;}.dcw-root{padding:20px 20px 14px;}}",

      /* ---------------- 专注模式 ---------------- */
      ".dcw-brandrow{display:flex;align-items:center;gap:10px;}",
      ".dcw-navicon{width:20px;height:20px;border-radius:6px;object-fit:cover;display:block;}",
      ".dcw-logo{width:30px;height:30px;border-radius:9px;object-fit:cover;box-shadow:0 1px 2px rgba(15,23,42,.10);flex:0 0 auto;}",
      ".dcw-pop-out{animation:dcw-pop-out .22s cubic-bezier(.4,0,.6,1) forwards;pointer-events:none;}",
      ".dcw-ctx-scrim{position:fixed;inset:0;z-index:59;}",
      ".dcw-confirm{width:min(420px,86vw);border-radius:20px;border:1px solid var(--dcw-hair);background:var(--dsw-alias-bg-layer-1);padding:22px 24px 18px;box-shadow:0 26px 60px -26px rgba(15,23,42,.5);animation:dcw-pop-in .2s var(--dcw-spring);}",
      "@keyframes dcw-pop-in{0%{opacity:0;transform:translateY(8px) scale(.97)}100%{opacity:1;transform:none}}",
      ".dcw-confirm-t{font-size:16px;font-weight:700;color:var(--dsw-alias-label-primary);}",
      ".dcw-confirm-d{margin-top:8px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-confirm-a{display:flex;justify-content:flex-end;gap:9px;margin-top:18px;}",
      ".dcw-confirm-del{background:var(--dsw-alias-state-error-primary);border-color:transparent;color:#fff;}",
      ".dcw-confirm-del:hover{filter:brightness(1.05);}",
      ".dcw-ctx-scrim + .dcw-modal .dcw-confirm{animation:none;}",
      "@keyframes dcw-pop-out{0%{opacity:1;transform:translateY(0) scale(1)}100%{opacity:0;transform:translateY(8px) scale(.97)}}",
      ".dcw-noanim .dcw-pop-out{animation:none;opacity:0;}",
      ".dcw-ctx{position:fixed;z-index:60;min-width:150px;padding:6px;border-radius:14px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 96%, transparent);backdrop-filter:blur(20px) saturate(160%);box-shadow:0 18px 44px -18px rgba(15,23,42,.35);animation:dcw-menu-in .16s var(--dcw-spring);}",
      "@keyframes dcw-menu-in{0%{opacity:0;transform:translateY(-4px) scale(.97)}100%{opacity:1;transform:none}}",
      ".dcw-ctx button{display:flex;align-items:center;gap:9px;width:100%;border:0;background:transparent;border-radius:9px;padding:8px 10px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left;}",
      ".dcw-ctx button:hover{background:var(--dsw-alias-interactive-bg-hover);}",
      ".dcw-ctx button.danger{color:var(--dsw-alias-state-error-primary);}",
      ".dcw-ctx i{width:14px;height:14px;display:inline-block;opacity:.7;font-style:normal;text-align:center;}",
      ".dcw-add{width:26px;height:26px;border-radius:999px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent);color:var(--dsw-alias-label-secondary);font-size:15px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;transition:transform .16s var(--dcw-spring),background .16s var(--dcw-spring);}",
      ".dcw-add:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}",
      ".dcw-add:active{transform:scale(.92);}",
      ".dcw-focusbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:0 2px;}",
      ".dcw-focus-label{font-size:10.5px;letter-spacing:.12em;color:var(--dsw-alias-label-caption);}",
      ".dcw-fchip{display:inline-flex;align-items:center;gap:3px;padding:3px 4px 3px 11px;border-radius:999px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent);transition:border-color .18s var(--dcw-spring),background .18s var(--dcw-spring);}",
      ".dcw-fchip-on{background:color-mix(in srgb, var(--dcw-accent) 16%, var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb, var(--dcw-accent) 42%, transparent);}",
      ".dcw-fchip-main{max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;background:transparent;padding:0;font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;}",
      ".dcw-fchip-on .dcw-fchip-main{color:var(--dsw-alias-label-primary);font-weight:600;}",
      ".dcw-fchip-x{border:0;background:transparent;color:var(--dsw-alias-label-caption);font-size:12px;line-height:1;width:18px;height:18px;border-radius:999px;cursor:pointer;padding:0;}",
      ".dcw-fchip-x:hover{background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);color:var(--dsw-alias-state-error-primary);}",
      ".dcw-btn-sm{padding:4px 10px;font-size:11.5px;}",

      /* 思维导图 */
      ".dcw-map{display:flex;flex-direction:column;gap:8px;border:1px solid var(--dcw-hair);border-radius:22px;background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent);padding:10px 12px 12px;min-height:0;}",
      ".dcw-map-full{flex:1 1 auto;overflow:hidden;}",
      ".dcw-map-hd{display:flex;align-items:center;gap:10px;cursor:zoom-in;}",
      ".dcw-map-full .dcw-map-hd{cursor:zoom-out;}",
      ".dcw-map-title{font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary);}",
      ".dcw-map-hd .dcw-hint{flex:1 1 auto;}",
      ".dcw-map-canvas{position:relative;min-height:190px;overflow:auto;border-radius:16px;background-color:color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent);background-image:repeating-linear-gradient(45deg, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent) 0 1.5px, transparent 1.5px 13px);flex:1 1 auto;min-width:0;min-height:0;width:100%;}",
      ".dcw-map-stage{position:relative;min-width:100%;min-height:100%;}",
      ".dcw-map-full .dcw-map-canvas{min-height:0;}",
      ".dcw-map-edges{position:absolute;inset:0;pointer-events:none;overflow:visible;}",
      ".dcw-node{position:absolute;width:182px;min-height:64px;display:flex;flex-direction:column;gap:3px;text-align:left;padding:8px 10px;border-radius:14px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 92%, transparent);box-shadow:0 1px 1px rgba(0,0,0,.04),0 10px 22px -18px rgba(0,0,0,.4);cursor:grab;touch-action:none;transition:box-shadow .16s var(--dcw-spring),transform .16s var(--dcw-spring),border-color .16s var(--dcw-spring);font:inherit;color:inherit;overflow:hidden;}",
      ".dcw-node:hover{border-color:color-mix(in srgb, var(--dcw-accent) 40%, transparent);transform:translateY(-1px);}",
      ".dcw-node-drag{cursor:grabbing;z-index:3;box-shadow:0 18px 36px -20px rgba(0,0,0,.5);}",
      ".dcw-node-err{border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 46%, transparent);}",
      ".dcw-node-live{border-color:color-mix(in srgb, var(--dcw-accent) 55%, transparent);background:color-mix(in srgb, var(--dcw-accent) 10%, var(--dsw-alias-bg-layer-1));}",
      ".dcw-node-step{font-size:10px;letter-spacing:.06em;color:var(--dsw-alias-label-caption);}",
      ".dcw-node-text{font-size:12px;line-height:1.35;color:var(--dsw-alias-label-primary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}",
      ".dcw-node-meta{font-size:10.5px;color:var(--dsw-alias-label-tertiary);}",
      "@media (max-width:1080px){.dcw-map-canvas{min-height:230px;}}",

      /* 添加对话 / 弹出总结 */
      ".dcw-modal{position:absolute;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.28);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);}",
      ".dcw-picker{width:min(560px,86vw);max-height:min(70vh,560px);display:flex;flex-direction:column;gap:10px;padding:16px 16px 12px;border-radius:24px;border:1px solid var(--dcw-hair);background:var(--dsw-alias-bg-layer-1);box-shadow:0 30px 70px -30px rgba(0,0,0,.55);}",
      ".dcw-input{border:1px solid var(--dcw-hair);border-radius:12px;background:var(--dsw-alias-bg-input);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:8px 12px;outline:none;}",
      ".dcw-input:focus{border-color:color-mix(in srgb, var(--dcw-accent) 50%, transparent);}",
      ".dcw-picker-list{display:flex;flex-direction:column;gap:2px;overflow:auto;min-height:0;}",
      ".dcw-picker-row{display:flex;flex-direction:column;gap:2px;text-align:left;padding:8px 10px;border-radius:12px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;}",
      ".dcw-picker-row:hover{background:var(--dsw-alias-interactive-bg-hover);}",
      ".dcw-picker-on{opacity:.55;}",
      ".dcw-picker-on .dcw-picker-title{text-decoration:none;}",
      ".dcw-picker-title{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcw-picker-meta{font-size:10.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-peek{position:fixed;right:26px;top:96px;z-index:30;width:min(360px,84vw);max-height:min(64vh,540px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:14px 14px 12px;border-radius:22px;border:1px solid var(--dcw-hair);background:var(--dsw-alias-bg-layer-1);box-shadow:0 30px 70px -28px rgba(0,0,0,.5);}",
      ".dcw-peek-hd{display:flex;align-items:center;gap:8px;}",
      ".dcw-peek-title{flex:1 1 auto;font-size:13px;font-weight:600;letter-spacing:.01em;}",
      ".dcw-peek-text{font-size:12.5px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;}",
      ".dcw-peek-empty{display:flex;flex-direction:column;gap:8px;align-items:flex-start;}",
      ".dcw-peek-stats{display:flex;flex-wrap:wrap;gap:10px;font-size:11.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-peek-acts{display:flex;gap:8px;flex-wrap:wrap;}",

      /* 记事簿：右下角抽屉 */
      ".dcw-cell-note{display:flex;flex-direction:row;align-items:baseline;gap:4px;margin-top:auto;padding:1px 6px;border-radius:7px;background:color-mix(in srgb, var(--dcw-accent) 12%, transparent);overflow:hidden;white-space:nowrap;}",
      ".dcw-cell-note-k{font-size:8.5px;letter-spacing:.04em;flex:0 0 auto;color:color-mix(in srgb, var(--dcw-accent) 82%, var(--dsw-alias-label-primary));}",
      ".dcw-cell-note-t{font-size:9.5px;line-height:1.35;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}",
      ".dcw-dock{position:absolute;right:22px;bottom:18px;z-index:26;width:min(336px,86vw);max-height:min(64%,560px);overflow:auto;display:flex;flex-direction:column;gap:10px;padding:13px 14px 12px;border-radius:22px;border:1px solid var(--dcw-hair);background:var(--dcw-glass-2);-webkit-backdrop-filter:blur(28px) saturate(175%);backdrop-filter:blur(28px) saturate(175%);box-shadow:0 26px 60px -30px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.4);}",
      ".dcw-dock-hd{display:flex;align-items:center;gap:10px;}",
      ".dcw-dock-title{flex:1 1 auto;display:flex;align-items:baseline;gap:8px;font-size:13px;font-weight:600;}",
      ".dcw-dock-date{font-size:11.5px;font-weight:500;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-dock-list{display:flex;flex-direction:column;gap:8px;}",
      ".dcw-note{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:14px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-base) 70%, transparent);}",
      ".dcw-note-hd{display:flex;align-items:center;gap:8px;}",
      ".dcw-viewbar{display:flex;align-items:center;gap:6px;margin:2px 0 12px 16px;}",
      ".dcw-vbtn{border:1px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;padding:3px 12px;border-radius:999px;cursor:pointer;transition:background .16s ease,color .16s ease;}",
      ".dcw-vbtn-on{background:var(--dcw-accent);border-color:var(--dcw-accent);color:#fff;}",
      ".dcw-viewbar-hint{margin-left:auto;font-size:11.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-hide{display:none !important;}",
      ".dcw-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;}",
      ".dcw-week-day{display:flex;flex-direction:column;gap:6px;text-align:left;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);border-radius:14px;padding:10px 9px;min-height:150px;cursor:pointer;transition:border-color .16s ease,box-shadow .16s ease,transform .16s var(--dcw-spring);}",
      ".dcw-week-day:hover{border-color:var(--dcw-accent);transform:translateY(-1px);}",
      ".dcw-week-day-on{border-color:var(--dcw-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dcw-accent) 18%,transparent);}",
      ".dcw-week-day-today .dcw-week-date{color:var(--dcw-accent);font-weight:700;}",
      ".dcw-week-hd{display:flex;align-items:baseline;justify-content:space-between;gap:4px;}",
      ".dcw-week-wd{font-size:11.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-week-date{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);}",
      ".dcw-week-meta{font-size:10.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-week-list{display:flex;flex-direction:column;gap:4px;}",
      ".dcw-week-item{font-size:10.5px;line-height:1.45;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}",
      ".dcw-note-done{width:16px;height:16px;flex:0 0 auto;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l3);background:transparent;color:#fff;font-size:10px;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;transition:background .16s ease,border-color .16s ease;}",
      ".dcw-note-done:hover{border-color:var(--dcw-accent);}",
      ".dcw-note-done-on{background:var(--dcw-accent);border-color:var(--dcw-accent);}",
      ".dcw-note-on .dcw-note-title{text-decoration:line-through;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-cell-note-done .dcw-cell-note-t{text-decoration:line-through;opacity:.55;}",
      ".dcw-note-title{flex:1 1 auto;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcw-note-acts{display:flex;gap:8px;}",
      ".dcw-link{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11.5px;padding:0;cursor:pointer;}",
      ".dcw-link:hover{color:var(--dcw-accent);}",
      ".dcw-note-body{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;}",
      ".dcw-note-remind{font-size:10.5px;color:var(--dsw-alias-label-caption);}",
      ".dcw-dock-form{display:flex;flex-direction:column;gap:7px;padding-top:4px;border-top:1px solid var(--dcw-hair);}",
      ".dcw-textarea{min-height:60px;resize:vertical;font:inherit;font-size:12.5px;line-height:1.5;}",
      ".dcw-dock-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}",
      ".dcw-dock-label{font-size:11.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-dock-row .dcw-input{flex:1 1 140px;min-width:0;}",
      ".dcw-btn-accent{border-color:transparent;background:var(--dcw-accent);color:#fff;}",
      ".dcw-btn-accent:hover{background:color-mix(in srgb, var(--dcw-accent) 88%, #fff);color:#fff;}",

      /* 便签提醒：全局浮层，可拖可删 */
      ".dcw-bell-layer{position:fixed;inset:0;z-index:60;pointer-events:none;}",
      ".dcw-bell{position:fixed;pointer-events:auto;width:min(300px,84vw);display:flex;flex-direction:column;gap:6px;padding:12px 14px 11px;border-radius:20px;border:1px solid var(--dcw-hair);background:var(--dcw-glass-2);-webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);box-shadow:0 26px 60px -26px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.45);}",
      ".dcw-bell-hd{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;touch-action:none;}",
      ".dcw-bell-k{flex:1 1 auto;font-size:10px;letter-spacing:.08em;color:color-mix(in srgb, var(--dcw-accent) 80%, var(--dsw-alias-label-primary));}",
      ".dcw-bell-x{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1;padding:0 2px;cursor:pointer;}",
      ".dcw-bell-x:hover{color:var(--dsw-alias-state-error-primary);}",
      ".dcw-bell-title{font-size:13px;font-weight:600;line-height:1.35;}",
      ".dcw-bell-body{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto;}",
      ".dcw-bell-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;}",

      /* 导图小项（大项下面挂的实质产出） */
      ".dcw-node-point{padding:5px 9px;border-radius:11px;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 74%, transparent);flex-direction:row;align-items:center;gap:6px;cursor:grab;}",
      ".dcw-node-dot{width:5px;height:5px;border-radius:50%;background:var(--dcw-accent);flex:0 0 auto;}",
      ".dcw-node-point-text{font-size:11.5px;line-height:1.35;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",

      /* 饼图页：右键一句提问 → 左边单独一页看这一段怎么花的 */
      ".dcw-piepage{flex:1 1 50%;min-width:0;display:flex;flex-direction:column;gap:12px;padding:16px 18px 18px;border-radius:26px;border:1px solid var(--dcw-hair);box-shadow:var(--dcw-shadow);position:relative;isolation:auto;overflow:auto;}",
      ".dcw-piepage::before{content:'';position:absolute;inset:0;border-radius:inherit;background:var(--dcw-glass);backdrop-filter:blur(30px) saturate(175%);-webkit-backdrop-filter:blur(30px) saturate(175%);pointer-events:none;z-index:0;}",
      ".dcw-piepage>*{position:relative;z-index:1;}",
      ".dcw-piepage-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;}",
      ".dcw-piepage-title{font-size:15px;font-weight:650;letter-spacing:-.012em;display:flex;flex-direction:column;gap:2px;}",
      ".dcw-piepage-kicker{font-size:11.5px;font-weight:450;letter-spacing:0;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-piepage-body{display:flex;flex-direction:column;gap:14px;min-height:0;}",
      ".dcw-pie-wrap{position:relative;width:180px;height:180px;align-self:center;flex:0 0 auto;}",
      ".dcw-pie{width:100%;height:100%;display:block;}",
      ".dcw-pie-seg{cursor:pointer;transition:stroke-width .18s var(--dcw-spring),opacity .18s ease;stroke-linecap:butt;}",
      ".dcw-pie-seg:hover{stroke-width:30;}",
      ".dcw-pie-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;pointer-events:none;}",
      ".dcw-pie-center b{font-size:24px;font-weight:680;letter-spacing:-.02em;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;}",
      ".dcw-pie-center span{font-size:10.5px;color:var(--dsw-alias-label-tertiary);}",
      ".dcw-pie-legend{display:flex;flex-direction:column;gap:4px;}",
      ".dcw-pie-row{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;border-radius:12px;padding:6px 8px;font-family:inherit;font-size:12.5px;color:inherit;cursor:pointer;text-align:left;transition:background .16s ease;}",
      ".dcw-pie-row:hover{background:color-mix(in srgb, var(--dsw-alias-bg-base) 58%, transparent);}",
      ".dcw-pie-row-on{background:color-mix(in srgb, var(--dsw-alias-bg-base) 78%, transparent);}",
      ".dcw-pie-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;}",
      ".dcw-pie-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcw-pie-pct{flex:0 0 auto;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);font-size:12px;}",
      ".dcw-pie-count{flex:0 0 44px;text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-caption);font-size:11.5px;}",
      ".dcw-pie-detail{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:16px;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 62%, transparent);border:1px solid var(--dcw-hair);}",
      ".dcw-pie-detail-hd{display:flex;align-items:center;gap:8px;}",
      ".dcw-pie-detail-title{font-size:12.5px;font-weight:600;}",
      ".dcw-pie-detail-text{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);word-break:break-word;}",

      /* 片区总结：一行一件事，换片区时逐行落下来 */
      ".dcw-pie-rows{display:flex;flex-direction:column;gap:4px;}",
      "@keyframes dcw-line-in{from{opacity:0;transform:translateX(12px);}to{opacity:1;transform:none;}}",
      ".dcw-pie-line{display:flex;align-items:baseline;gap:8px;padding:4px 6px;border-radius:9px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);animation:dcw-line-in .3s var(--dcw-spring) both;text-align:left;}",
      ".dcw-pie-file{border:0;background:transparent;width:100%;cursor:pointer;font-family:inherit;}",
      ".dcw-pie-file:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);}",
      ".dcw-pie-line-t{flex:0 0 38px;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-caption);}",
      ".dcw-pie-line-k{flex:0 0 auto;font-size:10.5px;padding:1px 6px;border-radius:6px;background:color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);color:var(--dsw-alias-label-tertiary);}",
      ".dcw-pie-line-x{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcw-pie-line-go{flex:0 0 auto;font-size:11.5px;color:var(--dsw-alias-label-dimmed);opacity:0;transition:opacity .16s ease,color .16s ease;}",
      ".dcw-pie-file:hover .dcw-pie-line-go{opacity:1;color:var(--dcw-accent);}",
      ".dcw-pie-line-head{color:var(--dsw-alias-label-primary);background:color-mix(in srgb, var(--dcw-accent) 10%, transparent);}",
      ".dcw-pie-detail{max-height:min(42vh,360px);overflow:auto;}",
      ".dcw-pie-quote{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary);border-left:2px solid color-mix(in srgb, var(--dcw-accent) 40%, transparent);padding-left:8px;}",
      ".dcw-pie-tools{display:flex;flex-wrap:wrap;gap:6px;}",

      /* 面板整体不许画到外面：思维导图再怎么拉，也不会盖住日历和总结栏 */
      /* 挂在框架浮层（shell.overlay）里的组件不在 .dcw-root 里，这些变量得自己带上，否则玻璃/动画全失效。 */
      ".dcw-vars{--dcw-accent:var(--dsw-static-deepseek-500, rgb(65, 118, 230));--dcw-accent-2:var(--dsw-static-deepseek-400, var(--dcw-accent));--dcw-hair:color-mix(in srgb, var(--dsw-alias-border-l3) 58%, transparent);--dcw-glass:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent);--dcw-glass-2:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 76%, transparent);--dcw-shadow:0 1px 1px rgba(0,0,0,.04),0 18px 40px -24px rgba(0,0,0,.32);--dcw-spring:cubic-bezier(.22,1,.28,1);}",

      /* 弹入 / 弹出：设置、选择器、记事簿、那天的速览都套一层统一的动效。 */
      "@keyframes dcw-pop{from{opacity:0;transform:translateY(14px) scale(.965);}to{opacity:1;transform:none;}}",
      "@keyframes dcw-fade{from{opacity:0;}to{opacity:1;}}",
      "@keyframes dcw-slide-r{from{opacity:0;transform:translateX(22px);}to{opacity:1;transform:none;}}",
      ".dcw-modal{animation:dcw-fade .18s ease both;}",
      ".dcw-picker{animation:dcw-pop .26s var(--dcw-spring) both;}",
      ".dcw-dock{animation:dcw-slide-r .26s var(--dcw-spring) both;}",
      ".dcw-peek{animation:dcw-pop .24s var(--dcw-spring) both;}",
      ".dcw-bell{animation:dcw-pop .3s var(--dcw-spring) both;}",
      ".dcw-settings{animation:dcw-pop .26s var(--dcw-spring) both;}",

      ".dcw-root{overflow:hidden;}",
      ".dcw-tight{--dcw-row:86px;--dcw-gap:6px;--dcw-cellpad:6px 8px;}",
      ".dcw-tight .dcw-cell{padding:var(--dcw-cellpad);border-radius:14px;}",
      ".dcw-tight .dcw-detail{gap:9px;}",
      ".dcw-tight .dcw-grid{padding:10px 12px 12px;}",
      ".dcw-noanim *, .dcw-noanim *::before, .dcw-noanim *::after{animation-duration:.001s !important;transition-duration:.001s !important;}",

      /* 搜索条 */
      ".dcw-searchwrap{position:relative;z-index:6;}",
      ".dcw-search{display:flex;align-items:center;gap:8px;height:34px;padding:0 10px;border-radius:12px;border:1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 13%, transparent);background:color-mix(in srgb, var(--dsw-alias-bg-base) 74%, transparent);transition:border-color .18s ease,background .18s ease;}",
      ".dcw-search:focus-within{border-color:color-mix(in srgb, var(--dcw-accent) 46%, transparent);background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 92%, transparent);}",
      ".dcw-search-ico{font-size:14px;color:var(--dsw-alias-label-caption);flex:0 0 auto;}",
      ".dcw-search-input{flex:1 1 auto;min-width:0;border:0;outline:0;background:transparent;font-family:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary);}",
      ".dcw-search-input::placeholder{color:var(--dsw-alias-label-caption);}",
      ".dcw-search-x{width:20px;height:20px;font-size:13px;flex:0 0 auto;}",
      ".dcw-results{position:absolute;left:0;top:40px;width:min(560px,100%);max-height:min(46vh,340px);overflow:auto;padding:6px;border-radius:16px;border:1px solid var(--dcw-hair);background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, transparent);box-shadow:var(--dcw-shadow);backdrop-filter:blur(20px) saturate(160%);animation:dcw-pop .2s var(--dcw-spring) both;display:flex;flex-direction:column;gap:2px;}",
      ".dcw-results-empty{padding:12px;color:var(--dsw-alias-label-tertiary);font-size:12px;}",
      ".dcw-result{display:flex;align-items:center;gap:4px;border-radius:10px;}",
      ".dcw-result:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);}",
      ".dcw-result-main{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:8px;padding:6px 8px;border:0;background:transparent;border-radius:10px;font-family:inherit;font-size:12px;color:inherit;text-align:left;cursor:pointer;}",
      ".dcw-result-tag{flex:0 0 auto;font-size:10px;padding:1px 6px;border-radius:6px;background:color-mix(in srgb, var(--dcw-accent) 12%, transparent);color:var(--dsw-alias-label-secondary);}",
      ".dcw-result-day{flex:0 0 auto;font-size:11.5px;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums;}",
      ".dcw-result-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}",
      ".dcw-result-go{flex:0 0 auto;border:0;background:transparent;font-family:inherit;font-size:11.5px;color:var(--dcw-accent);padding:4px 8px;border-radius:8px;cursor:pointer;}",
      ".dcw-result-go:hover{background:color-mix(in srgb, var(--dcw-accent) 12%, transparent);}",

      /* 设置页 */
      ".dcw-settings{position:relative;width:min(560px,92vw);max-height:min(82vh,720px);display:flex;flex-direction:column;border-radius:26px;border:1px solid var(--dcw-hair);background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-1) 96%, transparent), color-mix(in srgb, var(--dsw-alias-bg-layer-2) 92%, transparent));box-shadow:0 24px 70px -30px rgba(0,0,0,.45);overflow:hidden;}",
      ".dcw-settings-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 20px 12px;border-bottom:1px solid var(--dcw-hair);}",
      ".dcw-settings-title{font-size:15px;font-weight:650;letter-spacing:-.01em;}",
      ".dcw-settings-body{display:flex;flex-direction:column;gap:10px;padding:14px 20px 18px;overflow:auto;}",
      ".dcw-set-sect{margin-top:8px;font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-caption);}",
      ".dcw-set-row{display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;padding:9px 12px;border-radius:14px;border:1px solid transparent;background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent);text-align:left;font:inherit;color:inherit;cursor:pointer;transition:background .18s ease,border-color .18s ease,transform .18s var(--dcw-spring);}",
      ".dcw-set-row:hover{background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 82%, transparent);border-color:var(--dcw-hair);}",
      ".dcw-set-row:active{transform:scale(.996);}",
      ".dcw-set-row-static{cursor:default;}",
      ".dcw-set-val{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}",
      ".dcw-set-label{display:flex;flex-direction:column;gap:2px;font-size:12.5px;}",
      ".dcw-set-label b{font-weight:600;}",
      ".dcw-seg{display:inline-flex;padding:2px;border-radius:11px;background:color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);}",
      ".dcw-seg-btn{border:0;background:transparent;font-family:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);padding:5px 13px;border-radius:9px;cursor:pointer;transition:background .16s ease,color .16s ease,box-shadow .16s ease;}",
      ".dcw-seg-on{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:0 1px 3px rgba(0,0,0,.1);}",
      ".dcw-switch{position:relative;display:inline-flex;align-items:center;width:47px;height:28px;padding:2px;flex:0 0 auto;box-sizing:border-box;border-radius:999px;border:0;cursor:pointer;background:rgba(120,120,128,.32);transition:background .26s ease;}",
      ".dcw-switch-on{background:#34c759;}",
      ".dcw-switch-dot{display:block;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2),0 3px 8px -2px rgba(0,0,0,.3);transition:transform .26s var(--dcw-spring);}",
      ".dcw-switch-on .dcw-switch-dot{transform:translateX(19px);}",
      ".dcw-set-stats{display:flex;flex-wrap:wrap;gap:6px;}",
      ".dcw-set-stats span{font-size:11.5px;padding:3px 9px;border-radius:8px;background:color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);color:var(--dsw-alias-label-secondary);}",
      ".dcw-set-acts{display:flex;flex-wrap:wrap;gap:8px;}",
      ".dcw-set-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;}",
      ".dcw-set-list li{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);}",
      ".dcw-set-keys{display:flex;flex-wrap:wrap;gap:12px;font-size:11.5px;color:var(--dsw-alias-label-secondary);}",
      ".dcw-set-keys span{display:inline-flex;align-items:center;gap:6px;}",
      ".dcw-set-foot{padding-top:8px;border-top:1px solid var(--dcw-hair);}",
      ".dcw-gear-on{background:color-mix(in srgb, var(--dcw-accent) 16%, transparent);color:var(--dcw-accent);}",

      "@media (prefers-reduced-motion:reduce){.dcw-modal,.dcw-picker,.dcw-dock,.dcw-peek,.dcw-bell,.dcw-settings,.dcw-results,.dcw-pie-line{animation:none !important;}}",
      ".dcw-body{min-height:0;}",

      /* 思维导图：贴底 / 往下拉高两档，双击切换 */
      ".dcw-map{flex:0 0 auto;height:244px;overflow:hidden;transition:height .34s var(--dcw-spring),padding .34s var(--dcw-spring);}",
      ".dcw-map-grow{height:min(58%,560px);}",
      ".dcw-map-full{flex:1 1 auto;height:auto;overflow:hidden;}",
      ".dcw-map,.dcw-map *{-webkit-user-select:none;user-select:none;}",
      ".dcw-map-hd{cursor:pointer;}",

      /* 总结栏换日：旧的先淡出，新的从右边滑进来 */
      ".dcw-swap{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;width:100%;}",
      ".dcw-swap-out{opacity:0;transform:translateX(-10px);transition:opacity .13s ease,transform .13s ease;}",
      "@keyframes dcw-swap-in{from{opacity:0;transform:translateX(18px);}to{opacity:1;transform:none;}}",
      ".dcw-swap-in{animation:dcw-swap-in .28s var(--dcw-spring);}",

      /* 「你说的话」一行：hover 给跟别的可点项一样的灰底 */
      ".dcw-prompt:hover{background:color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent);}",

      /* 报错小节 */
      ".dcw-errrow{margin-right:0;}",
      ".dcw-errrow .dcw-mono{white-space:normal;overflow:visible;text-overflow:clip;line-height:1.45;color:var(--dsw-alias-label-secondary);}",
      ".dcw-errrow .dcw-tag{flex:0 0 auto;color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 34%, transparent);}",
      ".dcw-errsum{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent);border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent);border-radius:12px;padding:8px 10px;margin-bottom:2px;}",

      /* 饼图浮窗：像便签一样可拖，比便签大；弹出/收起都有动画 */
      ".dcw-piecard{position:fixed;z-index:70;width:min(468px,92vw);max-height:min(78vh,700px);display:flex;flex-direction:column;gap:11px;padding:15px 17px 16px;border-radius:26px;border:1px solid var(--dcw-hair);background:var(--dcw-glass-2);-webkit-backdrop-filter:blur(34px) saturate(185%);backdrop-filter:blur(34px) saturate(185%);box-shadow:0 34px 80px -34px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.5);overflow:auto;overscroll-behavior:contain;opacity:0;transform:translateY(10px) scale(.96);transition:opacity .22s ease,transform .28s var(--dcw-spring),filter .2s ease;}",
      ".dcw-piecard-grow{opacity:1;transform:none;}",
      ".dcw-piecard-out{opacity:0;transform:translateY(8px) scale(.95);filter:blur(2px);}",
      ".dcw-piecard-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none;position:sticky;top:0;z-index:2;padding-bottom:4px;background:linear-gradient(180deg,color-mix(in srgb, var(--dsw-alias-bg-layer-2) 88%, transparent),transparent);}",
      ".dcw-piecard-hd:active{cursor:grabbing;}",
      ".dcw-x{flex:0 0 auto;width:24px;height:24px;border:0;border-radius:50%;background:color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);color:var(--dsw-alias-label-secondary);font-size:15px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .16s ease,color .16s ease;}",
      ".dcw-x:hover{background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);color:var(--dsw-alias-state-error-primary);}",
      ".dcw-pie-seg{transition:stroke-dasharray .85s var(--dcw-spring),stroke-width .18s var(--dcw-spring),opacity .18s ease;}",
    ].join("\n");

    function installStyle() {
      if (typeof document === "undefined") return function () {};
      if (document.getElementById(STYLE_ID)) return function () {};
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS + "\n" + IOS_CSS;
      document.head.appendChild(style);
      return function () {
        style.remove();
      };
    }

    /* ------------------------------------------------------------ 注册 */

    exports.inject = ["slots"];

    exports.apply = function apply(ctx) {
      runtimeCtx = ctx;
      var disposeStyle = installStyle();
      ctx.effect(function () {
        return disposeStyle;
      });

      ctx.slots.inject("sidebar.panellist", function () {
        return ctx.slots.register(
          {
            name: "sidebar.panellist",
            id: PANEL_ID,
            order: 20,
            label: function () {
              return "日历墙";
            },
          },
          CalendarIcon
        );
      });

      ctx.slots.inject("main", function () {
        return ctx.slots.register(
          {
            name: "main",
            key: PANEL_ID,
            inject: function () {
              return { variant: "page" };
            },
          },
          CalendarPanel
        );
      });

      ctx.slots.inject("shell.overlay", function () {
        return ctx.slots.register(
          {
            name: "shell.overlay",
            id: "daily-calendar-bell",
            order: 60,
            label: "记事提醒",
          },
          NoteBell
        );
      });

      // 饼图浮窗也走框架级浮层：面板里 position:fixed 的元素会被滚动容器/窗口合成拖出「穿模」。
      ctx.slots.inject("shell.overlay", function () {
        return ctx.slots.register(
          {
            name: "shell.overlay",
            id: "daily-calendar-pie",
            order: 58,
            label: "时间段分布",
          },
          PieLayer
        );
      });
    };

    return module.exports;
  },
});

