# business-graph

> **给 AI 用的工具。** 让 AI 在几分钟内讲清一个产品的业务交互链路，并把这条业务链路和它所在的
> 代码链路绑在一起——每条规则都带着它被读到的那个文件和那一行。

[English](README.md) · [npm](https://www.npmjs.com/package/business-graph) ·
[DSH 插件](https://github.com/crazy3water/dsh-business-graph) ·
[插件市场](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) ·
[CodeGraph](https://github.com/colbymchenry/codegraph)（它读的那份索引）

![一条业务链读成泳道图：交易台，两步，每步的分支](docs/images/chain-swimlane.png)

`business-graph` 是业务地图背后的引擎：它是一个库，也是一个命令行工具，不认识任何 harness、GUI
或 IDE。DSH 插件 [`dsh-business-graph`](https://github.com/crazy3water/dsh-business-graph) 只是看这张图
的一种方式，命令行和导出的 `index.html` 是另外两种——核心不是其中任何一个。

## 它是为了什么

读者是 AI。有了这张图，它能做三件原本做不到的事：

| | 没有它 | 有它 |
| --- | --- | --- |
| **业务逻辑交接**——新同事或新会话问“这个功能到底怎么做的” | 重读一遍代码再猜，答案取决于问的是谁 | 那条链、它的步骤、已经被人确认过的规则——每条都带 `file:line` |
| **业务流程快速了解**——“下单这条流程一步步是怎么走的” | 读八个文件把顺序拼出来 | 一张泳道图：每一步归谁负责、什么顺序、代码在哪分叉、每步把什么交给下一步 |
| **迭代中的系统性评估**——“改这个业务点还会牵动什么” | 凭记忆回想上次说过的话，赌它还成立 | 从记下来的规则和记下来的交接里读：会动的是哪条链、碰到哪些入口 |

靠的是两件事，也就是全部的想法：

- **业务链被写成一条“门”的链。** 一步就是一个入口——路由、RPC 服务、队列消费者、定时任务——它带着
  泳道（这一步谁负责）、代码在哪儿分叉、以及它把什么交给下一步。一条链有三种读法：**泳道图**、
  **时序图**、**步骤与规则**。
- **每一步都绑在它背后的代码链上。** 调用链是真的——它来自 CodeGraph 的索引，带着文件、行和角色；
  每条规则都和它被读到的那一行一起存下来。业务链和代码链是同一件事的两个视图，不是两份各自漂移
  的文档。

## 它接下来往哪走

项目今天把场景锁定在**交接**。但底下的那张图没有这样被限定，从它长出来的四个方向之所以便宜，是因为那些边
已经在图里了：

| 方向 | 图里今天有什么 | 还缺什么 |
| --- | --- | --- |
| **改动点定位**——给定一个产品功能或业务规则，反查它背后的入口、代码符号和决策点 | `rule_evidenced_at_decision` / `_symbol`、`entry_invokes_symbol`、`symbol_calls_symbol`——这条追溯链已经在图里 | 没有；这正是今天 `business_paths` 走的那条路 |
| **影响范围分析**——改这条规则，会动什么 | `rule_depends_on_rule`、`capability_served_by_entry`、`entry_reads_resource` / `entry_writes_resource` | 依赖边只和「被人确认过的规则」一样可靠；**还没有测试映射** |
| **需求评估辅助**——这事有多大、在哪 | 调用链上的文件、每个入口的决策点数量 | **历史变更频率**（图里没有 git 历史）和**测试覆盖**（没有测试 → 入口的映射） |
| **一张图，两份活**——交接把知识留住，迭代把它花出去 | 交接和评估读的是同一批节点；再画一张图只会让记账翻倍 | —— |

缺的两样是**数据，不是功能**：每个文件的 git 历史，以及一张测试 → 入口的映射表。采一次，一整类问题就变成
查询。第三样最诱人——一个能告诉你需求「工作量多大」的评分——等谁问过两次评分再说。

## 六十秒

```bash
npm i -g business-graph @colbymchenry/codegraph

cd /path/to/your-repo && codegraph init                     # 索引代码
business-graph init --project /path/to/your-repo             # 登记仓库
business-graph analyze --all --project /path/to/your-repo    # 读出调用链和决策点
business-graph export --project /path/to/your-repo --out ./bg # 出图：打开 bg/index.html
```

导出的页面就是那张图：每个入口、每条规则（连同它来自的行）、代码的每个判断点，以及这些入口属于
哪条业务链。

![一个小产品的图：3 个入口、6 条规则、10 个判断点](docs/images/graph-view.png)

能跑通的例子在 [`examples/trading-desk`](examples/trading-desk)：四个文件、三个接口、六条业务规则、
两条链。把它变成上面那两张图的命令，写在[它的 README](examples/trading-desk/README.md)里。

## 它解决什么

一个需求说“告警按策略口径展示”，实现它的代码在 `alerts.py` 的第 112 行；另一个需求说“涨跌幅以收盘
价为准”，代码在另一个仓库的另一个文件里。

**业务含义和代码实现之间的绑定**，通常只存在于少数几个人的脑子里，或者躺在没有上下文的注释里。
这个工具把绑定显式写出来，而且每条规则都带着它被读到时的 `file:line`：

- **入口是锚点。** 业务入口就是一个 HTTP 路由（`GET /api/alerts`），你不需要先知道“业务逻辑”
  是哪个函数。
- **调用链是真的。** 它来自 CodeGraph 的索引，不是模型的猜测，带着文件、行和角色
  （handler / service / repository / util）。
- **判断点是候选，不是判决。** 所有可能承载业务含义的分支（`if`、`switch case`、三元）都被列出来，
  按重要性排序。哪一条是规则，是人或者读过代码的 AI 的事——工具不替人决定。
- **存下来的是证据。** 确认过的规则连同它被读到的那行代码一起存下来，于是下一次评估需求时读的是
  规则，而不是重新读一遍代码再猜一次。
- **边界是链的开头。** HTTP 路由、RPC 服务、队列消费者、定时任务——每一个都是一段业务的开始。
  CodeGraph 只看得见路由，看不见的门写在仓库里的**边界规则**（`.business-graph/boundaries.yaml`）里，
  就放在它描述的那段代码旁边。
- **代码不知道的事，由人或 AI 写下来。** 一个仓库的代码没法说明两个入口其实是同一件事：跨进程、跨
  队列、跨表的那一段，正是**连接**（link）存在的地方——一个等人点头的请求，带着理由和证据。

工具不替人决定哪一条分支是规则——那是读过那行代码的 AI 或人的事。它做的是让 AI 给出的答案**有据可查**，
并且让 AI 走的那条链，就是产品真正有的那条链。

## 图模型

六种节点，十六种边：

```text
  capability ──served_by──▶ entry ──invokes──▶ symbol ──calls──▶ symbol
       ▲                      │                  │
       │                      │                  └──contains──▶ decision
       │                      │                                 ▲
       ├──expresses── rule ───┘             rule ──evidenced_at┘
       │            │
       │            └──entry_contains_rule
       │
       └──rule_depends_on_rule
```

| 节点 | 是什么 |
| --- | --- |
| `entry` | 产品的主要入口，今天是一个 HTTP 路由 |
| `capability` | 一项业务能力，用户想做的事 |
| `rule` | 一条确认过的业务规则，用产品自己的话说 |
| `decision` | 代码做决定的地方；可能带规则，也可能不带 |
| `symbol` | 代码里的函数或方法 |
| `resource` | 表、文件、服务或代码碰到的别的东西 |

节点 id 由它指向的东西推出来（`entry:GET /api/alerts`、`decision:backend/app/api/alerts.py:113`），
所以两个人分析同一个仓库会得到同一套 id，两份图文档可以 diff、合并、放进版本控制。

### 边界：链的开头

边界是产品的一道门：HTTP 路由、RPC 服务、队列消费者、定时任务。CodeGraph 看得见路由，看不见别的，
所以那些门由**边界规则**描述——仓库里一个小文件：

```yaml
# .business-graph/boundaries.yaml
version: 1
rules:
  - name: rpc-classes
    kind: rpc
    scope: class
    match:
      annotations: ['@RPC', '@DubboService']
      path: '**/rpc/**'
    identity: '{package}.{class}#{method}'
    chain: '订单'
```

意思是：像这样的文件里，带这些注解的符号就是门。规则也可以不靠注解，而是靠“实现了哪个接口”：

```bash
business-graph boundary rule add --name order-port --kind rpc \
  --implements OrderPort --scope method --chain 订单
```

`business-graph boundary scan` 按这些规则扫一遍代码，把找到的门写进图里。

### 业务链

一条业务链是一段业务的步骤和顺序。链的顺序有两种来路：

| 来路 | 顺序从哪来 |
| --- | --- |
| **推出来的** | 缝，加上业务通常的先后：它写、它读、它删 |
| **写定的** | 有人说了哪一道门在前，链就按这个顺序站 |

写定的链是存下来的：链存名字、标题和说明，链上的步骤存门和它们站的顺序。没人写过的链，就是把
各个入口放在一起读时看到的样子，所以它不会和事实走偏。

```bash
business-graph chain create 监控规则 --title "监控规则" --summary "从规则到下单"
business-graph chain add 监控规则 GET /api/monitor-rules --at 1
business-graph chain move 监控规则 POST /api/simulations --to 2
business-graph chain rm 监控规则 DELETE /api/monitor-rules
business-graph chain set 监控规则 --title "监控与下单"
business-graph chain delete 监控规则        # 链没了，门还在
```

手工加一道门，就等于开一条链——因为门就是链的开始：

```bash
business-graph boundary add --kind job --identity nightly.run \
  --file app/jobs/nightly.py --line 1 --chain 夜班管道
```

### 看起来是一件事的两半

`business-graph seams` 列出那些“可能该连上、但还没连上”的入口对：

| 种类 | 判断依据 |
| --- | --- |
| `code` | 两个入口在代码上挨着（共用 handler、文件相邻），或者一个能走到另一个 |
| `missing` | 同一条链上相邻的两步，中间什么都没写 |
| `no_reason` | 同一条链上顺序写定了，但交接还没写 |

工具只说该去哪儿看，不替人决定这两者之间是什么关系。

### 一步把什么交给了下一步

写定链说的是哪道门在前，不说前一道门把什么交给了后一道——这个只有读过代码的人知道。工具会问，
并把该敲的命令行打出来：

```bash
business-graph seams
# [还没写为什么] JOB nightly.run  ↔  JOB morning.run
#   → business-graph propose link "夜班管道" --from-method JOB --from-path nightly.run \
#       --to-method JOB --to-path morning.run --reason "这一步把什么交给了下一步"
```

把两条链连起来，是一个等人点头的请求：

```bash
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" --via user_data/monitor_rules
business-graph proposals                     # 等着人拍板的
business-graph approve <id>                  # 通过其中一条
business-graph approve --all                 # 全通过
business-graph reject <id>                   # 否决一条
```

请求变成一条提案：两��链、理由、证据和一个状态。没点头就不连；否决过的组合会被记住，不再拿来当
候选。第一次的决定算数。

### 一条链有三种读法

| 读法 | 回答什么问题 |
| --- | --- |
| **泳道流程图** | 每一步谁负责、什么顺序、代码在哪里分叉 |
| **交互时序图** | 步骤之间怎么说话、通过什么说话、没回音怎么办 |
| **步骤与规则** | 已经写下来的东西（连同它来自的代码），和还不知道的东西 |

**泳道**是步骤画在哪一行。它写的是团队、服务或组件的名字，这是业务事实，所以要被写下来：

```bash
business-graph describe --method GET --path /api/monitor-rules --lane "监控服务"
```

没人写泳道时，代码所在文件名就是代码能给的最接近的答案：`monitor_rules.py` 比 `backend/app` 更能
回答“谁管这一步”。视图里分得清：写下来的泳道独立站着，读出来的会标着「（按模块）」。

**时序图**画出代码看不见的东西：哪一次调用真的过网、答案没回来会怎样。这些和交接一起写下来：

```bash
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" \
  --via user_data/monitor_rules --channel mq --retry "重试 3 次，每次隔 10 秒"
```

### 接线台

`business-graph serve` 会再开一页 `/wiring`：手工接线的地方。导出时同一页写成 `wiring.html`。

台子上能做四件事：把两条链连上（写明哪两步交接、为什么是一条、通过什么交接）；改一条链（名字、
说明、步骤顺序、拿掉一步）；给一步定它画在哪一行；回答等着拍板的请求。

台子上没有任何东西在你背后被写掉：每个按钮都发到本地服务器，静态页面则退回打印要敲的命令行。

## 判断一轮，以及知道还缺什么

**`reviewCandidates`** 一次判一整轮判断点：确认成规则，或者标记为“这里没有产品知识”。

```ts
const result = reviewCandidates(store, {
  method: 'GET',
  path: '/api/alerts',
  projectRoot: '/path/to/repo',
  items: [
    { decision: 'backend/app/api/alerts.py:113', action: 'confirm',
      title: '策略告警无涨跌幅', statement: '策略来源的告警不展示涨跌幅', kind: 'business' },
    { decision: 'backend/app/api/alerts.py:140', action: 'dismiss', reason: '只是空值兜底' },
  ],
})
```

被标记掉的点会被记住——**看过了，这里没有产品知识**——所以下一轮不会再把同一行拿出来问。已经带
规则的点不能标记为无关：两个事实会互相打架，工具会拒绝，而不是替人选一个。

**`buildCoverageMap`** 回答图自己答不了的问题：*团队还有什么不知道？* 它量五个维度——入口、能力、
规则、判断点、链——每个入口一行，最不熟的行排在最前面：

```text
state    method  path               rules  decisions          gaps
blank    GET     /api/alerts        0      –                  not_analysed
draft    GET     /api/alerts/list   0      2/5 unreviewed     no_rule, unreviewed_decisions
confirmed POST   /api/alerts        3      5/5 reviewed       –
```

从没分析过的路由是 **blank**（空白），不是 empty（空）：空白是一句“去看看”，空会让人以为没什么。
它和代码覆盖率不是一回事：代码覆盖率问“哪行跑过”，知识覆盖率问“产品的哪部分人讲过一遍”。

## 安装

```bash
npm i -g business-graph

# 底层：CodeGraph 读代码，这个工具读它的索引
npm i -g @colbymchenry/codegraph

# 索引要分析的仓库（在仓库里跑）
cd /path/to/your-repo && codegraph init
```

包在 [npm](https://www.npmjs.com/package/business-graph) 和 [GitHub](https://github.com/crazy3water/business-graph) 上。
国内默认走 npm 镜像，几分钟内能跟上；想让它快点同步：
`curl -X PUT https://registry.npmmirror.com/business-graph/sync`。

如果它替你省下了一个下午，点个 star 能帮下一个人找到它。

### 和 CodeGraph 说话

命令行按名字 `codegraph` 在 `PATH` 上找。两个设置能动它：

| 设置 | 管什么 |
| --- | --- |
| `CODEGRAPH_BIN` | 不在 `PATH` 上（或在别处）时用哪个 CLI。`--codegraph-bin` 是单条命令的同名开关。 |
| `CODEGRAPH_TIMEOUT_MS` | 一次调用最多等多久，默认 60 秒。`--codegraph-timeout` 是单条命令的同名开关。 |

大仓库读索引要几十秒，所以这个上限属于项目而不是工具。超时时错误会说明等了多久、该调哪个设置。

Windows 上 CLI 装成 `codegraph.cmd`，Node 不能直接跑它，也没有 `codegraph.exe`；工具会用自带的
Node 去启动 npm 装的那个包的 JavaScript 入口，`CODEGRAPH_BIN` 仍然是给非常规安装留的出口。

## 命令行

```bash
business-graph init --project /path/to/your-repo     # 登记仓库，读索引
business-graph catalog --contains alerts              # 这个产品对外有哪些入口
business-graph analyze GET /api/alerts                # 调用链 + 候选判断点
business-graph resolve 额度上限                        # 这个业务词指的是产品的哪一块
business-graph paths 额度上限                          # 改它会碰到什么
business-graph confirm --method GET --path /api/alerts \
  --decision backend/app/api/alerts.py:113 \
  --title 策略告警无涨跌幅 --statement 策略来源的告警不展示涨跌幅 --kind business
business-graph review --method GET --path /api/alerts --items '[{"decision":"...","action":"dismiss","reason":"..."}]'
business-graph coverage                            # 还有什么没人讲清楚
business-graph describe --method GET --path /api/alerts \
  --chain 预警中心 --title 读取预警列表 --summary "把落盘的预警按时间倒序读出来"
business-graph boundary rule list                   # 门长什么样的规则
business-graph boundary scan                       # 按规则找门
business-graph chains                                   # 项目里的业务链
business-graph chain 监控规则                           # 一条链：步骤、缝和空缺
business-graph seams                                    # 看起来是一件事的两半
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" --via user_data/monitor_rules
business-graph proposals                                # 等着拍板的请求
business-graph approve --all                            # 全通过
business-graph reject <id>                              # 否决一条
business-graph serve --port 7317                        # 本地页面，带「连接」按钮
business-graph export --out ./graph                   # index.html + graph.json + paths.md
business-graph uninit --keep                          # 忘掉代码说过的话，留下规则
business-graph uninit --yes                           # 连项目一起忘掉
```

全局选项：`--home <dir>`（数据目录，默认 `~/.business-graph`）、`--project <path>`、`--json`。

## 作为库用

```ts
import {
  GraphService, KnowledgeStore, openDatabase,
  buildGraph, resolveTerm, tracePaths, confirmTerm,
  reviewCandidates, buildCoverageMap, renderGraphHtml, exportGraph,
} from 'business-graph'

const database = openDatabase({ path: '~/.business-graph/business-graph.db' })
const store = new KnowledgeStore(database.db)
const service = new GraphService({ store, codeGraph })

const { graph } = buildGraph(store, { projectRoot: '/path/to/repo', includeChain: true })
const impact = tracePaths(store, codeGraph, '额度上限', { projectRoot: '/path/to/repo' })
```

主要入口：

| 导出 | 做什么 |
| --- | --- |
| `buildGraph(store, options)` | 组装一个项目的图文档 |
| `resolveTerm(store, term, options)` | 把业务词解析成节点和入口 |
| `tracePaths(store, codeGraph, term, options)` | 追一个词上的改动会碰到什么 |
| `confirmTerm(store, input)` | 存一条规则，连同它的证据 |
| `reviewCandidates(store, input)` | 一次判一整轮判断点 |
| `buildCoverageMap(store, options)` | 知识覆盖率地图 |
| `loadBoundaryRules(root)` / `saveBoundaryRules(root, rules)` | 读写 `.business-graph/boundaries.yaml` |
| `renderGraphHtml(graph, options)` | 渲染成一份独立的 HTML |
| `exportGraph(graph, options)` | 写出 `index.html`、`graph.json`（还有 `paths.md`） |
| `GraphService` | 插件用的门面：catalog、analyze、describe、uninit、stats、project list |

子路径导出：`business-graph/model` 是图的类型，`business-graph/html` 是渲染器。

## 导出的文件

`business-graph export` 写出的目录可以提交、发邮件、直接用浏览器打开：

- `index.html` —— 一份自包含的页面，把图画出来。不需要服务器、不需要构建、不依赖任何东西，从本地
  打开就行。
- `wiring.html` —— 接线台：手工连线的那一页。静态页面没有服务器可说话，所以它的按钮打印要敲的命令行。
- `graph.json` —— 图文档本身。
- `paths.md` —— 一个业务词的路径追踪（外加给机器看的 `paths.ndjson`）。

## 数据在哪

`~/.business-graph/business-graph.db`（SQLite）。目录可以用环境变量 `BUSINESS_GRAPH_HOME` 或
`--home` 改。

有一件东西住在仓库里而不是这里：边界规则，在 `.business-graph/boundaries.yaml`。它描述的是**这段
代码**的门，所以该跟代码在一起，`business-graph uninit` 不会碰它。

每条规则都有一行证据，所以“这条规则在哪个文件”是一次查询；存下来的知识上有全文索引。同一个入口
（project + method + path）再存一次是**更新**，不会堆出重复。

## 诚实的边界

- **这是静态分析。** 工具告诉你“代码在这里做决定”，不是“这次请求走了那条分支”。覆盖分支需要每个
  分支一份载荷和一次真实运行——那是动态层，这个工具**没有**实现。
- **有些关系工具找不到。** 两个入口属于同一件事，是因为共用一张表，或者一个跨队列喂给另一个，静态
  分析器看不见：一件事的两半通常在两个仓库里。工具不猜——它问。调用方（有数据库连接的 AI、懂产品
  的人）给出事实和理由，请求等着人拍板。
- **候选是吵的。** 它们靠启发式挑出来（`if` / `case` / 三元，明显是技术性的条件先滤掉），但“这一行
  是不是业务规则”仍然要人确认——所以图里保存着“已确认”这个状态。
- **它依赖 CodeGraph 索引。** 索引落后于工作区时，分析结果里带着一条让你去跑 `codegraph sync` 的
  警告。
- **它不替你评估需求。** 它让评估有据可依：调用方不再凭记忆说“这个大概很难”，而是说“它碰到
  `alerts.py:112` 和 `alert_store.py:81`，其中一个是约定”。
- **它不知道自己不知道什么。** 没人记下来的规则就是不存在——所以才有 `buildCoverageMap`：它按入口
  数哪些讲过了、哪些还黑着，并把没人分析过的路由标成 *blank* 而不是 *empty*。

## 开发

```bash
npm install
npm run build       # tsc -> lib/
npm run typecheck
npm test            # node --test
```

## 许可

MIT
