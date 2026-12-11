# 日历墙 · dsh-calendar-wall

> A DeepSeek Harness plugin that turns your daily DSH activity into a month calendar:
> what you asked, which tools ran, which files changed, how many tokens each conversation burned
> and what it cost — with an AI daily recap, a focus mode with a draggable work mind-map, and a
> calendar notebook with reminders. Read-only, local-only, no extra dependencies.

把「每天在 DSH 里干了什么」铺成一张月历：左边栏一个日历图标，点进去就是一整月，
每格一天，格子里写当天的提问数 / 改动文件数 / 工具调用数，颜色深浅代表那天有多忙；
点开某一天，右边先给一段**当天总结**，再列出那天你说过的话、动过的文件、
各对话的 token 量与花费、工具用量和涉及到的会话——点会话、点某一句提问跳回那段对话，
点某个文件直接在本机资源管理器里定位到它。

一个 DSH 插件（bundle）：Host 半只读会话日志并自己起几条 HTTP 路由，Client 半占左侧栏一个图标 + 一个主面板，
没有任何额外依赖、不写 DSH 的数据库。

![日历墙](docs/screenshot.png)

## 安装

1. 把仓库 clone 到本机任意目录（下文用 `<repo>` 指代这个目录）：

   ```
   git clone https://github.com/wuzkey/dsh-calendar-wall.git
   ```

2. 在 DSH 里对这个目录执行 bundle 安装：`plugin_manager` 的 `install_bundle`，`target` 传 `<repo>` 的绝对路径。
3. 装完 Host 行会出现在 profile 的 `dsh.profile.bundles` 里；左侧栏出现「日历墙」（`order: 20`）。
   页面没反应就刷新一次（Client 半随客户端模块表生效）。

改完代码不生效时，把这一行关掉再打开即可重载，不用重启 DSH：

```
plugin_manager { action: "set_plugin", target: "include:dsh-calendar-wall", enabled: false }
plugin_manager { action: "set_plugin", target: "include:dsh-calendar-wall", enabled: true }
```

卸载：`plugin_manager { action: "remove_bundle", target: "<repo>" }`。

## 它长什么样

- **月历**：一格一天，格子里是当天的提问 / 改动文件 / 工具次数，颜色越深那天越忙；今天与选中的一天描边加深。
- **当天详情**：AI 写的一段总结（可重写、可导出成图片）、六项统计（提问 / 工具 / 报错 / 文件 / 专注 / 花费）、
  「这一天怎么过的」流程饼图、涉及会话、对话用量对比（越高越红）、你说过的话、改过的文件、工具用量、报错归因。
- **专注模式**：标题右边 `＋` 挑几段对话固定住，只看它们；下方「工作进度」把每句请求画成一个节点，拖动摆位、单击跳日、双击看那天的总结。
- **思维导图**：大项下面挂 AI 归纳的小项（这条请求实际产出了什么），双击画布在「拉高 / 铺满」之间切换。
- **记事簿与闹钟**：右键日历格记当天想法，可设提醒；到点 DSH 右上角浮出一张可拖动的便签。
- **设置**：右上角齿轮，密度 / 动效 / 自动总结 / 语言，只存本机 `localStorage`。


## 数据从哪来

只读 DSH 自己的会话日志，通过官方 Host 服务 `sessionQuery`：

- `listSessions()` 拿会话清单；
- `readSession(id)` 拿会话事件流（已由 DSH 解码并校验，插件不碰 `session.v4.jsonl.zstd`）；
- `readTitle(id)` 拿会话标题。

「你说过的话」只收 `user/message` 里 `source.kind === "user"` 的事件——
工具回填、系统注入、子代理转述都不算你做的事。

汇总结果缓存在 `$DSH_HOME/daily-calendar/cache.json`（纯派生数据，删掉会自动重建）。
此后靠 `session/event` 事件做增量追加，所以正在聊的这一天会实时长出来。

## 每天那段总结怎么写

打开某一天时，Host 把这一天的事实（会话标题、提问原文、改过的文件、跑过的命令、
工具用量、报错数、token）压成一份清单，交给 DSH 的 `llm` 服务用
`agent-default-model`（本机是 `deepseek-account/deepseek-flash`）写 2–3 句中文总结，
存进缓存。数据后来又长了，旧总结会标成「数据有更新」，点「重新总结」才重写——
不会边干活边烧 token。模型不可用时退回规则拼句，不会空着。

最近三天会在构建完成后自动补总结（有 10 分钟冷却），更早的日子点开时再生成。

## 定位回聊天

Client 半拿 `ctx.get("uiWorkspace").openSession(sessionId)` 直接切到那段会话的对话：

- 详情顶部会话 chip 点一下就跳；
- 「你说过的话」每一行都可以点：先切到那段会话，再用 `sessions.retain` + `binding.session.loadThrough(seq)` 把日志读到你说话的位置，最后在页面上找那句原文 `scrollIntoView` 并高亮 1.8 秒（找不到会重试，最多约 3 秒）。

DSH 是状态驱动的，没有 URL 深链；定位靠的是「会话 + 事件 seq + 原文匹配」三件套，
所以原文如果被后来的总结/引用改写，会退化成只跳会话、不再高亮。

## 定位到文件

「动过的文件」里每一行都可以点。Client 调 `GET /daily-calendar/api/reveal?path=…`，
Host 用系统命令把文件选中（Windows：`cmd /c start "" explorer.exe /select,"<path>"`，
macOS：`open -R`，其它：`xdg-open <目录>`），成功后那行下面会提示「已在资源管理器中定位到 …」。

这里刻意只接受**缓存里记录过的文件路径**：随便传一个别的路径会被拒（400），
文件被删了也会拒，所以它不能被当成任意「打开本机文件」的入口。

## 搜索

标题下方一条搜索框，搜这个月的：提问原文、改过的文件、会话标题、记事标题与正文。
每行都带日期，点主体跳到那一天；提问行右边多一个「去对话」，直接切到那句话所在的会话并高亮。
（搜索在已缓存的数据上做，不额外扫盘；清空输入就收起结果。）

## 设置页

标题栏最右边一个齿轮：在页面中间弹出「工程与体验」小页，内容只存在本机（`localStorage` 的 `dcw-settings`）：

- 面板：密度（宽松 / 紧凑，直接改格子行高与间距）、动效（关掉后弹入淡出与饼图动画一起停）、自动生成总结（关掉只在你点「生成总结」时调用模型）；开关是普通的 iOS 样式（绿色轨道 + 白色圆钮，拨动时有弹簧过渡）；
- 语言：中文 / English（只换界面框架文案：标题、按钮、小节名、设置页；聊天原文与 AI 总结保持原样）；
- 数据：已读会话数、有记录天数、记事条数、当前专注的会话；两个按钮「重建缓存」「导出记录（JSON）」；
- 已知边界；Esc 关闭。

每一行都是整行可点的按钮，点完立刻落盘并回写到界面上，没有“点了没反应”的中间态。

## 导出总结图片

总结卡右上角一个「导出图片」：把这一天画进一张 `1000×N` 的 PNG，内容包括日期/星期/时间范围与六项统计、
「这一天」的总结正文、「这一天怎么过的」流程饼图（检索 / 写入 / 执行 / 思考 / 其他，与浮动饼图同色同规则）、
「对话用量」（按会话，条长按 token 量相对值，带 `¥` 花费）、「调用工具」（前 6 个工具，条长按次数）与页脚。
纯 canvas 绘制、不引入任何库，存成 `daily-wall-2026-12-06.png` 落到下载目录。没有总结时按钮不出现。

## 界面

- 左边栏：鲸鱼娘图标（排在 WorkRally 之类的面板前面，`order: 20`），点击进入主面板；图标来自包里的 `icon.png`，
  主面板标题前面也摆同一张（走 `GET /daily-calendar/api/icon`）。
- 标题右边一个 `＋`：把某段对话拉进「专注」，加进去以后标题下方多一排专注胶囊（可切换、可移出）。
- 月历：周一开头；今天描边加深，选中的一天整格描边；跨月格子淡化；悬停显示当天总结。
- 详情：总结卡（可重新总结、可导出图片）、当天概览（提问 / 工具 / 报错 / 文件 / 专注 / 花费）、
  「这一天怎么过的」流程饼图（点片区看明细）、涉及会话（可点）、
  对话用量对比（按 token 量从大到小，**越高的条越红**，可点）、提问时间线（可点）、
  改过的文件（可点定位）、工具用量条形图、报错（一句话归因 + 现场）。
- 底部进度条：第一次打开会把本机会话扫一遍，扫的时候边扫边显示，扫完自动停。
- 月历底部一行「本月小结」：这个月有几天留了痕迹、提问/改动合计、花了多少钱、最忙的是哪天（按工具次数）。
- 键盘：`←` `→` 换一天，`Esc` 关浮层；双击导图容器在「拉高 / 收一截」之间切换。
- 所有弹层（设置、挑对话、记事簿、便签、饼图、清空确认）都是**进出都有动画**：
  进场弹入，关闭时先淡出 240ms 再卸载；设置里关掉「动效」就都直接到位。
- 专注只收没归档的会话：`%DSH_HOME%\storages\workspace.json` 里 `archivedSessionIds` 列出的那些不会出现在选择器、也不留在专注条上。

## 统计口径

数字都是按事件现算的，没有猜测，随手记下口径方便对账：

| 指标 | 口径 |
| --- | --- |
| 提问 | `user/message` 里 `source.kind === 'user'` 的消息（注入给模型的提示词、工具回灌都不算） |
| 工具 | `tool/call` 的次数；同名工具再聚合成条形图 |
| 报错 | `tool/result` 带 `error` 或 `message.isError === true`；报错率 = 报错 / 工具调用 |
| 文件 | 写类工具（write / edit / multi_edit / notebook_edit / apply_patch …）参数里的路径，同一天同一路径只算一次 |
| 专注 | 相邻事件间隔 ≤ 30 分钟就算一直在干活，间隔超了就断开算一段；「专注」= 这些间隔的总和，悬停能看到段数 |
| 凌晨 | 时间按钟点归属日历日（凌晨干到 3 点就算今天的），但 0–6 点的事件会单独标出「含凌晨 N 条」 |
| 子代理 | `origin === 'subagent'` 或 `delegationDepth > 0` 的会话单独统计，不混进「我的提问/我的工具」；详情里单独一行说明 |
| 花费 | 每条 `assistant/message` 按**产生它的模型**（`message.source.model`）套对应价目：flash 用一张表、pro 用另一张，混用不会算错 |

## 花了多少钱

费用是按 token 量估算的，口径取自 DSH 的 `assistant/message` 事件里每次调用的 `usage`
（`inputTokens` 是没命中缓存的输入、`cacheReadTokens` 是命中缓存的输入、`outputTokens` 是输出），
再按模型套官方价（人民币 / 百万 tokens，2026-12 现价）。deepseek-flash：

| | 空闲时段 | 高峰时段 |
| --- | --- | --- |
| 输入（缓存命中） | 0.02 元 | 0.04 元 |
| 输入（未命中） | 1 元 | 2 元 |
| 输出 | 4 元 | 8 元 |

deepseek-v4-pro 是另一张表：命中 0.15 / 0.30，未命中 4.5 / 9，输出 13.5 / 27。

高峰时段是北京时间周一至周五 9:00–12:00、14:00–18:00；其余（含周末）空闲，按半价。
法定节假日没有单独排除，会按高峰算，略微高估。换模型要改 `lib/index.js` 里的
`PRICE_BY_MODEL`；表格里显示的是两位小数的估算值，不是账单。

## 外观：iOS 26 的「液态玻璃」

样式全部走 DSH 主题 token，深浅色自动跟随，硬编码的颜色只出现在阴影和高光的透明度里：

- 面板和卡片是半透明玻璃：`backdrop-filter: blur() saturate()` + 1px 内高光 + 低对比投影；
- 大圆角（卡片 26px、日期格 18px、控件全胶囊），标题用负字距、数字用等宽数字；
- 悬停是弹簧曲线（`cubic-bezier(.22,1,.28,1)`）的轻微上浮 + 放大，点下去缩回；
- 当天是内描边、选中是外环，热力色用强调色的 8/16/27/38% 四档透明度叠在格子上；
- 浏览器不支持 `backdrop-filter` 时自动退回不透明底色，`prefers-reduced-motion` 下关掉动效。

强调色没有直接用 `--dsw-alias-accent`（DSH 主题里并没有这个 token，`var()` 会整条失效），
而是插件里定义 `--dcw-accent`，优先取 `--dsw-static-deepseek-500`、再退回轨迹蓝。

## 自带 HTTP 路由（只读，本机）

- `GET /daily-calendar/api/summary?from=YYYY-MM-DD&to=YYYY-MM-DD`（可带 `&session=<id>` 只看一段对话）
- `GET /daily-calendar/api/day?date=YYYY-MM-DD`（可带 `&session=<id>`）
- `GET /daily-calendar/api/summarize?date=YYYY-MM-DD[&force=1]`（生成/重写当天总结）
- `GET /daily-calendar/api/sessions`（有记录的全部对话，挑专注时用）
- `GET|POST /daily-calendar/api/focus`（专注清单：`add` / `remove` / `layout`）
- `GET|POST /daily-calendar/api/notes`（记事簿：`from`/`to` 取；`add` / `update` / `remove` / `clear` 写；`remindAt` 必须是将来时间）
- `GET /daily-calendar/api/notes/due`（到点的提醒；读到即标记已提醒）
- `GET /daily-calendar/api/icon`（插件图标 PNG，标题前和插件列表里都用它）
- `GET|POST /daily-calendar/api/tasks-summary?session=<id>`（思维导图小项：取缓存 / 触发排队归纳）
- `GET /daily-calendar/api/task?session=<id>&t=<时间戳或步数>`（单步的工具分解，饼图用它）
- `GET /daily-calendar/api/reveal?path=<绝对路径>`（在资源管理器里定位，仅限缓存里出现过的文件）
- `GET /daily-calendar/api/refresh`（强制重扫全部会话）

路径是 `kind: "prefix"` 注册的，注意 **WebRoute 的 path 不能带尾斜杠**，否则永远不命中
（`dsh-host-webserver` 的匹配规则是「等于前缀，或以 `前缀/` 开头」）。

`webServer` 不在 `inject` 里（否则 headless 会话会一直等它），但路由用 `ctx.inject(["webServer"], …)`
等服务就绪后再挂——**不能**在 `apply()` 里 `ctx.get("webServer")` 拿不到就直接 return：
启动顺序不保证它在 apply 前就绪，那样开机后所有接口都是 404，面板只会显示「读不到数据」。

## 专注模式

标题右边的 `＋` 挑一段对话加进来，标题下面就会多一行「专注」胶囊：

- 点胶囊 → 日历只显示**这一段对话**的日子，右边详情也只算它。
- 再点一次胶囊（或点 `看全部`）→ 回到全部对话的日历。
- `×` 把它移出专注；清单存在 `%DSH_HOME%\daily-calendar\focus.json`，重启也在。

进入某段对话的专注视图后，日历下方多一条**工作进度**：

- 每个节点是「你说过的一句话」＝一项活（带步数、动过的文件数、报错数）。
- 画布底是 45° 细条纹（`repeating-linear-gradient`），挪节点时更容易对位置；节点可以拖动，位置存回 `focus.json` 的 `layout`。
- 节点可以随便拖，位置会存回 Host，下次打开还是你摆的样子。
- 单击节点 → 左边日历跳到那一天；双击 → 右侧弹出那天（那段对话）的总结，可以就地重写或跳回日历。
- 点「铺满」→ 思维导图盖住整个日历；再点「收起」回来。
- 也可以**双击**思维导图：一次往下拉高（日历收一截、图变高），再双击往上收回去；「铺满」是第三档。
  面板本身 `overflow:hidden`，图再怎么拉都只在自己的槽里伸缩，不会盖住日历和总结栏。
- 每个节点还能往下分**小项**：点节点上方的「AI 归纳」，Host 会让模型读这一项的事实（工具次数、动过的文件、报错），
  归纳出 `title` + 2~4 条 `points`，小项挂在节点下面、跟着节点一起拖。
  归纳结果按「会话 + 那一问」缓存在 `%DSH_HOME%\daily-calendar\cache.json` 的 `tasksum` 段，不会每次重算。

## 记事簿与提醒

日历上**右键**任意一天 → 弹一个小菜单，两项：

- **记事簿**：右下角弹出记事面板，写这一天想到的事。
- **清空**：先问一句「是否清空此日记事簿？」再整天的记事一起删（删了找不回来）。

记事簿里：

- 记事可以命名（标题），没起名就用正文前 40 字。
- 可以设**闹钟**（`datetime-local`）；时间必须是**将来**——选到过去或现在，保存时会直接拦下并提示「提醒时间要晚于现在」，
  Host 侧也会再挡一次，免得把提醒设成「一保存就弹」。
- 到点后 DSH 主界面**右上角**会蹦出便签，可以拖着挪位置、`×` 直接删、`知道了` 收起（关掉时也带淡出，不是瞬间消失）。
- 便签挂在 `shell.overlay` 上，所以不在日历墙这个面板里也会弹。
- 有记事的那一天，格子里会多一行小字：`记事簿` + 记事的标题（多条时显示 `+N`）。
- 数据存在 `%DSH_HOME%\daily-calendar\notes.json`；同一时刻只弹一次（读过就标记 `fired`，刷新页面不会重复弹）。

## 这一小段怎么花的（饼图）

在右边「你说的话」里**右键**任意一句 → 弹出一张**可拖动的浮窗**（不吃掉日历那一栏），把这个「小段」拆成五块：

- **检索**（read / grep / glob / web_search / read_image …）、**写入**（write / edit / apply_patch …）、
  **执行**（pwsh / bash / shell …）、**思考**（模型回了多少次话）、**其他**（剩下没归类的工具）。
- 环上每块都能点，下面一行图例也能点；换一块，下面的「总结」跟着换：
  写入列出改动过的文件、执行列出跑过的命令、思考给出轮次、检索列出翻得最多的工具。
- 总结是**一行一件事**：写入/执行按时间从早到晚排（每行前面是 `HH:MM`），
  写入的每一行都能点——直接在本机资源管理器里选中那个文件；换片区时这些行会依次落下来。
- 每块的比例按**次数**算（思考按回复轮次），所以是「动作分布」不是精确耗时。
- 浮窗跟记事便签一样：按住标题栏拖走，右上角 `×` 关闭（有收起动画），`Esc` 也能关；
  打开时环会从 0 转一圈长出来。
- 浮窗挂在框架级浮层（`shell.overlay`）里，不跟面板的滚动容器互相盖；
  面板滚动时它稳在屏幕上，不会「穿模」。
- 数据来自 `GET /daily-calendar/api/task?session=…&t=…`，只用缓存里的那一小段，不重新扫会话。

## 报错

每段对话里的工具失败会留一条现场（工具名 + 报错正文 + 时间），排在详情**最底下**：

- 标题带「N 次 · 报错率 X%」，紧跟着一句人话总结，比如
  「一句话：edit 9 次「要改的原文没匹配上（文件可能已经被改过）」；pwsh 3 次「命令返回了非 0 退出码」。」
  ——按「工具 + 原因」归堆，取最多的三堆，不调模型（纯规则）。
- 下面是最多 8 条现场，多的收成一句「还有 N 条」。
- 报错正文取的是工具结果里的文字（像 `Error: old_string was not found in …`），
  没正文时退回错误名（`FsError` 这种），再没有就写「工具返回了错误（没有附原因）」。
- 只留最近 40 条现场；如果缓存是旧版本生成的，刷新一次就会补出来。


## 已知边界

- 会话标题是 DSH 自动生成的，没起标题的会话在详情里显示 id 前 10 位。
- 工具参数解析失败（模型发来非 JSON）时不会记文件/命令，只记调用次数。
- 缓存保留 420 天；更老的日子不再出现在月历里。
- 首次构建要读全部会话（本机约 50 个、压缩后 70MB 上下），首屏可能等十几秒，
  之后刷新只补最近三天和正在跑的会话。
- 面板每 60 秒自己轮询一次（构建中 1.2 秒一次），所以今天正在发生的事会慢慢长出来。
- 总结由模型生成，读的是事实清单；某天事实特别多时会截断（提问取最近 24 条、文件 24 个、命令 10 条）。
- 「专注」是近似值：只看事件间隔，读文件刷屏的时间也算在里面，不能当工时。
- 子代理的提问/工具/花费不并进当天主数字，只单列一行；所以「提问」永远只数你亲自说的。
- 花费按价格表估算，没算缓存写入费、也没扣免费额度，和真实账单可能有几个百分点出入。
- 闹钟靠前端每 15 秒问一次 `/notes/due`，所以要点是「页面开着」；DSH 完全关掉的时候不会响，
  下次打开会把过期但没读过的提醒补弹出来。
- 「AI 归纳」会用掉的 token 记在当天的事实统计里，但自身开销不计入当天的 `¥` 花费。



## 隐私

- 所有数据都留在本机：`$DSH_HOME/daily-calendar/` 下的 `cache.json`（派生缓存）、`focus.json`（专注清单）、`notes.json`（记事），删掉即清空。
- 面板里没有任何联网请求；唯一会把文本发出去的地方是「AI 总结 / AI 归纳」，它走 DSH 自己的 `llm` 服务（用你配置的模型）。
- 设置只写浏览器 `localStorage` 的 `dcw-settings`。

## 开发

仓库结构：

```
lib/index.js      Host 半：读 sessionQuery、聚合、缓存、HTTP 路由
lib/client.js     Client 半：左侧栏图标 + 主面板（月历 / 详情 / 专注导图 / 记事便签 / 设置）
locale/           面板名与描述（zh / en）
cordis.patch.yml  bundle patch（insert 一行）
icon.svg          左侧栏图标
```

- Host 改完：`node --check lib/index.js`，再用 `plugin_manager` 关开 `include:dsh-calendar-wall` 重载。
- Client 改完：`node --check lib/client.js`，刷新页面。
- 本地调试用的静态预览脚本放在仓库外的 `probe/`（从 `lib/client.js` 抽出真 CSS 拼静态页再截图），没有随仓库发布。

## License

[MIT](LICENSE)
