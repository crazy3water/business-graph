# business-graph

> **A tool for the agent.** It lets an AI explain a product's business interaction chain in minutes,
> and binds that business chain to the chain of code it lives in — every rule carrying the file and
> the line it was read from.

[中文说明](README.zh-CN.md) · [npm](https://www.npmjs.com/package/business-graph) ·
[DSH plugin](https://github.com/crazy3water/dsh-business-graph) ·
[plugin market](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) ·
[CodeGraph](https://github.com/colbymchenry/codegraph), the index it reads

![A business chain read as a swimlane: the trading desk, two steps, the branches of each](docs/images/chain-swimlane.png)

`business-graph` is the engine behind the business graph. It is a library and a command line tool;
it knows nothing about any harness, GUI or IDE. The DSH plugin
([`dsh-business-graph`](https://github.com/crazy3water/dsh-business-graph)) is one way to look at the
graph it produces — the command line and the exported `index.html` are the other two, and none of
them is the core.

## What it is for

The agent is the reader. Three things it can do with the graph that it cannot do without it:

| | Without it | With it |
| --- | --- | --- |
| **Handover** — a new engineer, or a fresh session, asks "how does this actually work?" | Re-read the code and guess; the answer depends on who is asked | The chain, its steps, and the rules someone already confirmed — each with `file:line` |
| **Understanding a process** — "what does the order flow do, step by step?" | Read eight files to reconstruct the order | The swimlane: who owns each step, in what order, where the code forks, and what each step hands to the next |
| **Assessment while iterating** — "if we change this business point, what else moves?" | Remember what was said last time, and hope it still holds | Read off the recorded rules and the recorded handovers: the chain that moves, the entries it touches |

Two things make that possible, and they are the whole idea:

- **The business chain is written down as a chain of doors.** A step is an entry — a route, an RPC
  service, a queue consumer, a scheduled job — and it carries a lane (who is answerable for it), the
  places the code forks, and what it hands to the next step. A chain can be read three ways: as a
  **swimlane**, as a **sequence**, and as **steps and rules**.
- **Every step is bound to the code chain behind it.** The call chain is real — it comes from the
  CodeGraph index, with file, line and role — and every rule is stored together with the line it
  was read from. The business chain and the code chain are two views of one thing, not two documents
  that drift apart.

## Where this goes next

The scenario the project is scoped to today is **handover**. The graph underneath it is not scoped
that way, and the four directions that grow out of it are cheap because the edges are already
there:

| Direction | What the graph holds today | What is missing |
| --- | --- | --- |
| **Locating the change** — given a feature or a rule, find the entries, symbols and decisions behind it | `rule_evidenced_at_decision` / `_symbol`, `entry_invokes_symbol`, `symbol_calls_symbol` — the trace is in the graph | nothing; this is what `business_paths` walks today |
| **Impact of a change** — change this rule, what moves? | `rule_depends_on_rule`, `capability_served_by_entry`, `entry_reads_resource` / `entry_writes_resource` | the dependency edges are only as good as the rules somebody confirmed; **no test mapping** yet |
| **Assessment signals** — how big is this, and where | the files of the call chain, the number of decision points per entry | **change frequency** (the graph holds no git history) and **test coverage** (no test → entry mapping) |
| **One graph, two jobs** — handover keeps the knowledge, iteration spends it | handover and assessment read the same nodes; a second graph would double the bookkeeping | — |

Two of the missing pieces are **data, not features**: git history per file, and a test → entry map.
Captured once, they turn a family of questions into lookups. The tempting third piece — a score that
tells you how much work a requirement is — should wait until somebody has asked for a score twice.

## Sixty seconds

```bash
npm i -g business-graph @colbymchenry/codegraph

cd /path/to/your-repo && codegraph init                     # index the code
business-graph init --project /path/to/your-repo             # register the repo
business-graph analyze --all --project /path/to/your-repo    # read the chains and the branches
business-graph export --project /path/to/your-repo --out ./bg # draw it: open bg/index.html
```

The exported page is the graph: every entry, every rule with the line it came from, every branch the
code takes, and the chains the entries belong to.

![The graph of a small product: three entries, six rules, ten branches](docs/images/graph-view.png)

A runnable example lives in [`examples/trading-desk`](examples/trading-desk) — four files, three
endpoints, six business rules and two chains. The commands that turn it into the picture above are
in [its README](examples/trading-desk/README.md).

## What it solves

A requirement says "alerts are shown by strategy convention". The code that implements it is on
line 112 of `alerts.py`. Another requirement says "change is measured against the close", and that
code lives in a different file of a different repository.

The binding between **business meaning** and **code implementation** usually lives in the heads of a
few people, or in comments without context. This tool makes that binding explicit, and every rule
carries `file:line` evidence:

- **The entry point is the anchor.** The business entry is an HTTP route (`GET /api/alerts`); you do
  not have to know which function is "the business logic" before you start.
- **The call chain is real.** It comes from the CodeGraph index, not from a model's guess, and it
  carries file, line and role (handler / service / repository / util).
- **Decision points are candidates, not verdicts.** Every branch that could carry business meaning
  (`if`, `switch case`, ternary) is listed, ranked by importance. Deciding which one is a rule is
  the work of a human, or of an AI that has read the code — the tool does not decide.
- **What gets stored is evidence.** Confirmed rules are stored together with the code location they
  were read from, so the next requirement assessment reads them instead of re-reading the code.
- **A boundary is the start of a chain.** An HTTP route, an RPC service, a queue consumer — each one
  starts a piece of business. CodeGraph knows the routes; the doors it cannot see are written down
  as **boundary rules** in the repository (`.business-graph/boundaries.yaml`), next to the code they
  talk about.
- **What the code does not know, a person or an AI writes down.** The code of one repository cannot
  show that two entries are one business: that is what crosses a process boundary, a queue or a
  table. The graph has a place for exactly that: the **link** — a request that waits for a person
  to accept it, with the reason and the evidence attached.

The wedge this engine is built for today is **product knowledge handover**: when a product changes
hands, the team needs the business rules and the lines they sit on. Requirement assessment is a
branch of that scenario. The plugin's README carries the three metrics that tell whether the
handover actually got easier.

## The graph model

Six kinds of node, sixteen kinds of edge:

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

| Node | What it is |
| --- | --- |
| `entry` | A product's core entrance, today an HTTP route |
| `capability` | A business capability, the thing a user wants to do |
| `rule` | A confirmed business rule, in the product's own wording |
| `decision` | A place where the code decides something; may or may not carry a rule |
| `symbol` | A function or method in the code |
| `resource` | A table, file, service or other thing the code touches |

Node ids are derived from what they point at (`entry:GET /api/alerts`,
`decision:backend/app/api/alerts.py:113`), so two people analysing the same repository produce the
same ids and two graph documents can be diffed, merged and kept in version control.

### The boundary: the start of a chain

A boundary is a door of the product: an HTTP route, an RPC service, a queue consumer, a scheduled
job. CodeGraph sees the routes and nothing else, so the other doors are described by **boundary
rules** — a small file in the repository:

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

The rule says: in the files that look like this, the symbols that carry this annotation are
boundaries of this kind. The tool reads the file; it writes it when you ask it to. The file lives in
the repository, so it is reviewed, versioned and shipped with the code it describes.

The rules have their own verb, so that they are never confused with the doors they find:

```bash
business-graph boundary rule add --name rpc-classes --kind rpc \
  --annotation @RPC --glob '**/rpc/**' --scope class --chain 订单
business-graph boundary rule list      # what the repository says
business-graph boundary rule rm rpc-classes
```

Many doors wear no annotation at all: they are the methods of a class that implements a known
interface — an RPC port, a job contract, a handler SPI. A rule may name that interface instead,
and the scan finds the classes that implement it (Java, C#, Kotlin, TypeScript, Python):

```bash
business-graph boundary rule add --name order-port --kind rpc \
  --implements OrderPort --scope method \
  --identity '{package}.{class}#{method}' --chain 订单
```

The interface is written as the code writes it: `OrderPort` finds
`com.example.spi.OrderPort`, and `com.example.spi.OrderPort` finds `OrderPort` too.

One command puts the doors the rules point at into the graph:

```bash
business-graph boundary scan          # read the rules, find the doors, write them down
business-graph boundary scan --dry-run # look, write nothing
```

A big repository is read within limits, and the limits are said out loud when they are reached:

```bash
business-graph boundary scan --max-files 50000 --max-per-rule 5000
```

The defaults are 20000 files and 1000 doors per rule.

A door that a rule found keeps the name and the chain the rule gave it. A door a person wrote
down is never renamed by a later scan — only the code behind it is refreshed.

### A door nobody can point at with a rule

A rule only finds doors whose shape the code already wears: a decorator, an annotation. A business
knows its doors in another way — somebody says "this is where the message comes in". Putting one
in by hand is not a lookup, it is **the beginning of a chain**:

```bash
business-graph boundary add --kind job \
  --identity nightly.pipeline --file backend/app/jobs/nightly.py --line 192 \
  --chain 盘后管道 --title 盘后同步管道
```

The door gets its name, its place in a chain, and the call chain CodeGraph knows behind it. A later
scan refreshes the code behind it but never renames it. A door that was put in by hand can be
taken out again — with the rules that hang on it:

```bash
business-graph boundary rm --method JOB --path nightly.pipeline
```

## The business chain

A product is rarely one endpoint. It is a line of work: read the rules, decide, place the order.
The entries that carry the same `product` name are **one chain**, and the seams between them
decide the order.

A chain has two forms:

| Form | Where the order comes from |
| --- | --- |
| **Worked out** | The seams, and the order the business usually happens in — it writes, it reads, it deletes |
| **Written down** | A person said which door comes first, and the chain keeps that order |

A chain that was written down is stored: the chain holds the name, the title and the summary, and
the chain steps hold the doors and the order they stand in. A chain nobody wrote down is what the
profiles look like when they are read together, so it cannot drift away from the facts:

```text
  监控规则                                    模拟盘
  ─────────────────────────────────  ─────────────────────────────────
  GET  /api/monitor-rules      ──┐
                                 │  规则命中后下单
  POST /api/simulations        ──┘
```

Writing a chain down is what makes the order somebody's decision instead of the tool's guess:

```bash
business-graph chain create 监控规则 --title "监控规则" --summary "从规则到下单"
business-graph chain add 监控规则 GET /api/monitor-rules --at 1
business-graph chain move 监控规则 POST /api/simulations --to 2
business-graph chain rm 监控规则 DELETE /api/monitor-rules
business-graph chain set 监控规则 --title "监控与下单"
business-graph chain delete 监控规则        # the doors stay; they leave the chain
```

Putting a door in by hand starts a chain, because a door is the start of a chain:

```bash
business-graph boundary new --kind job --identity nightly.run \
  --file app/jobs/nightly.py --line 1 --chain 夜班管道
```

The seam between two steps is one of two kinds:

| Seam | What it means |
| --- | --- |
| `code` | The two entries stand next to each other in the code, or one reaches the other |
| `link` | A person decided that the two chains are one |

A chain that is not joined yet falls back to the order the business happens in — it writes, it
reads, it deletes — and every step without a seam says so, with what would close it.

### The pairs that look like one thing

`business-graph seams` lists the pairs that should probably be joined but are not:

| Kind | The judgement |
| --- | --- |
| `code` | The two entries stand next to each other in the code (a shared handler, adjacent files) |
| `missing` | Two steps of the same chain, with nothing written between them |
| `no_reason` | Two steps of a chain whose order was written down, but whose handover was not |

The tool says where to look; it does not decide what the relation means.

### What one step hands to the next

Writing a chain down says which door comes first. It does not say what the first door hands to the
second one — that only somebody who read the code knows. The tool asks, and prints the command that
answers it:

```bash
business-graph seams
# [还没写为什么] JOB nightly.run  ↔  JOB morning.run
#   「nightly.run」和「morning.run」在「夜班管道」这条链上挨着，顺序是写定的，但还没写它们之间是什么关系。
#   → business-graph propose link "夜班管道" --from-method JOB --from-path nightly.run \
#       --to-method JOB --to-path morning.run --reason "这一步把什么交给了下一步"
```

One chain name is enough when the two steps are of that same chain; the request still waits for a
person, and once it is approved the chain shows the reason and stops asking:

```bash
business-graph propose link 夜班管道 --from-method JOB --from-path nightly.run \
  --to-method JOB --to-path morning.run --reason "夜里的盘后结果交给早班"
business-graph approve <id>
```

The page that `business-graph serve` opens asks the same question in the place where it belongs:
between the two steps. A pair that was refused is not offered again.

### Asking for two chains to be joined

Joining two chains is a request that waits for a person:

```bash
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" \
  --via user_data/monitor_rules
business-graph proposals                     # what waits for a decision
business-graph approve <id>                  # one of them
business-graph approve --all                 # all of them
business-graph reject <id>                   # refuse one
```

A request becomes a proposal — a row with the two chains, the reason, the evidence and a status.
Nothing is joined until the request is approved; a refused pair is remembered, so it is not
offered again as a candidate. The first decision stands.

The exported page carries the same thing: every chain has a box that lists the other chains and a
**连接** button, and the page lists the requests that wait for a decision with the exact command
line to approve or refuse them. `business-graph serve` serves that page live, and the button
posts the request to the local server, so a decision made in another terminal shows up on the
next reload.

### Reading a chain three ways

A chain answers three different questions, and the page shows all three:

| View | The question it answers |
| --- | --- |
| **泳道流程图** — the swimlane | Who is answerable for each step, in which order, and where the code forks |
| **交互时序图** — the sequence | How the steps talk to each other, over what, and what happens when nothing comes back |
| **步骤与规则** — the steps and the rules | What is written down, next to the code it came from, and what is still unknown |

The **lane** is the row a step is drawn in. A lane names the team, the service or the component
that owns the door, and it is a business fact — so it is written down:

```bash
business-graph describe --method GET --path /api/monitor-rules --lane "监控服务"
```

When nobody wrote a lane down, the name of the file the code lives in is the closest thing the
code can say: `monitor_rules.py` answers "who looks after this step" better than `backend/app`
does. The view tells the two apart — a written lane stands on its own, a read one says
`（按模块）`.

The **sequence** shows what the code cannot: which call goes over the wire, and what happens when
the answer does not arrive. Both are written down with the handover:

```bash
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" \
  --via user_data/monitor_rules --channel mq --retry "重试 3 次，每次隔 10 秒"
```

Every chain is a card that can be folded away, and there is a button that opens or closes all of
them — a repository with thirty chains is readable again.

### The wiring desk

`business-graph serve` opens a second page at `/wiring`: the place where the chains are joined by
hand. The export writes the same page as `wiring.html`.

On the desk:

- **Two chains are joined** — with the two steps that hand over, why they are one, and what they
  hand over through (`via`, `channel`, `retry`). It submits a request; a person still decides.
- **A chain is changed** — its name and its summary, the order of its steps, and a step taken out.
- **A step is given its lane** — the row it is drawn in.
- **A request is answered** — approved or refused, in the place where the question was asked.

Nothing on the desk is written behind your back: every button posts to the local server, and the
static page falls back to printing the command line to run.

## Judging a round, and knowing what is still dark

Two pieces of the engine exist for the handover loop itself.

**`reviewCandidates`** judges a whole round of decision points in one call:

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

A confirmed point becomes a rule with its evidence. A dismissed point is remembered as *looked at,
and there is no product knowledge in it*, so the next round does not raise the same line again. A
point that already carries a rule cannot be dismissed — the two facts would contradict each other,
and the tool refuses instead of picking one. Each item succeeds or fails on its own; one bad item
does not spoil the round.

**`buildCoverageMap`** answers the question the graph itself cannot: *what does the team still not
know?* It measures five dimensions — entry, capability, rules, decisions, chain — and gives one
row per entry, the worst-known first:

```text
state    method  path               rules  decisions          gaps
blank    GET     /api/alerts        0      –                  not_analysed
draft    GET     /api/alerts/list   0      2/5 unreviewed     no_rule, unreviewed_decisions
confirmed POST   /api/alerts        3      5/5 reviewed       –
```

A route that was never analysed is a **blank** row, not an empty one: a blank row is an instruction
to go and look, while an empty row would say there is nothing there. Do not confuse this with code
coverage: code coverage asks "which line ran", knowledge coverage asks "which part of the business a
person has explained".

The map's warnings carry a code and the numbers they talk about, so a program that shows the map to
a person can write the sentence again in that person's language:

```ts
{ code: 'entries-omitted', text: '146 entries were left out of the map; raise the limit to see them',
  values: { count: 146, limit: 200 } }
```

## Install

```bash
npm i -g business-graph

# the foundation: CodeGraph reads the code, this tool reads the index
npm i -g @colbymchenry/codegraph

# index the repository you want to analyse (run inside it)
cd /path/to/your-repo && codegraph init
```

The package is on [npm](https://www.npmjs.com/package/business-graph) and on
[GitHub](https://github.com/crazy3water/business-graph). In China the npm mirror is the default; it
picks a new release up within minutes — ask it to catch up with `curl -X PUT
https://registry.npmmirror.com/business-graph/sync`.

If it saved you an afternoon, a star helps the next person find it.

### Talking to CodeGraph

The CLI is found on the `PATH` by the name `codegraph`. Two settings move it:

| Setting | What it does |
| --- | --- |
| `CODEGRAPH_BIN` | The CLI to run, when it is not on the `PATH` (or is somewhere else). `--codegraph-bin` says the same for one command. |
| `CODEGRAPH_TIMEOUT_MS` | How long one call may take. The default is 60 seconds; `--codegraph-timeout` says the same for one command. |

A large repository makes the CLI slow — reading its index can take tens of seconds — so the limit
belongs to the project, not to the tool. When a call runs out of time, the error says how long it
waited and which setting to raise.

On Windows the CLI is installed as `codegraph.cmd`, which Node cannot run directly, and there is no
`codegraph.exe`; the tool starts the JavaScript entry of the installed package with its own Node
instead, and `CODEGRAPH_BIN` remains the way out for an unusual installation.

## Use it from the command line

```bash
business-graph init --project /path/to/your-repo     # register the repo, read the index
business-graph catalog --contains alerts              # which entries does the product expose?
business-graph analyze GET /api/alerts                # call chain + candidate decision points
business-graph resolve 额度上限                        # what does this business word refer to?
business-graph paths 额度上限                          # what would a change on it touch?
business-graph confirm --method GET --path /api/alerts \
  --decision backend/app/api/alerts.py:113 \
  --title 策略告警无涨跌幅 --statement 策略来源的告警不展示涨跌幅 --kind business
business-graph review --method GET --path /api/alerts --items '[
  { "decision": "backend/app/api/alerts.py:113", "action": "confirm",
    "title": "策略告警无涨跌幅", "statement": "策略来源的告警不展示涨跌幅", "kind": "business" },
  { "decision": "backend/app/api/alerts.py:140", "action": "dismiss", "reason": "只是空值兜底" }
]'
business-graph coverage                            # what nobody has explained yet
business-graph describe --method GET --path /api/alerts \
  --chain 预警中心 --title 读取预警列表 --summary "把落盘的预警按时间倒序读出来"
business-graph boundary rule list                   # the rules that say how a door looks
business-graph boundary rule add --name rpc-classes --kind rpc \
  --annotation '@RPC' --glob '**/rpc/**' --scope class --chain 订单
business-graph boundary rule add --name order-port --kind rpc \
  --implements OrderPort --scope method --chain 订单   # doors that wear no annotation
business-graph boundary rule rm rpc-classes        # take a rule away
business-graph boundary scan                       # find the doors the rules point at
business-graph boundary scan --max-files 50000 --max-per-rule 5000   # bigger repositories
business-graph boundary add --kind job --identity nightly.pipeline \
  --file backend/app/jobs/nightly.py --line 192 --chain 盘后管道
business-graph chains                                   # the business chains of the project
business-graph chain 监控规则                           # one chain: its steps, seams and gaps
business-graph chain create 监控规则 --title "监控规则" # write the chain down: the order is yours
business-graph chain add 监控规则 GET /api/monitor-rules --at 1   # put a door into it
business-graph chain move 监控规则 POST /api/simulations --to 2   # move a door
business-graph chain rm 监控规则 DELETE /api/monitor-rules         # take a door out
business-graph chain set 监控规则 --summary "从规则到下单"          # name it, describe it
business-graph chain delete 监控规则                    # drop the chain; the doors stay
business-graph seams                                    # the pairs that look like one thing
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单" \
  --via user_data/monitor_rules                    # ask to join two chains
business-graph boundary rm --method JOB --path nightly.pipeline   # take a door out
business-graph proposals                                # the requests that wait for a decision
business-graph approve --all                            # approve them, all at once
business-graph reject <id>                              # refuse one
business-graph serve --port 7317                        # the page, live, with a connect button
business-graph list                                   # the entries that are known
business-graph export --out ./graph                   # index.html + graph.json + paths.md
business-graph uninit --keep                          # forget what the code said, keep the rules
business-graph uninit --yes                           # forget the project entirely
```

Global options: `--home <dir>` (data directory, default `~/.business-graph`), `--project <path>`,
`--json`.

## Use it as a library

```ts
import {
  GraphService,
  KnowledgeStore,
  openDatabase,
  buildGraph,
  resolveTerm,
  tracePaths,
  confirmTerm,
  renderGraphHtml,
  exportGraph,
} from 'business-graph'

const database = openDatabase({ path: '~/.business-graph/business-graph.db' })
const store = new KnowledgeStore(database.db)
const service = new GraphService({ store, codeGraph })

// What does this product look like?
const { graph } = buildGraph(store, { projectRoot: '/path/to/repo', includeChain: true })

// What would a change on this business term touch?
const impact = tracePaths(store, codeGraph, '额度上限', { projectRoot: '/path/to/repo' })
```

The main entry points:

| Export | What it does |
| --- | --- |
| `buildGraph(store, options)` | Assemble the graph document of a project |
| `resolveTerm(store, term, options)` | Resolve a business term into nodes and entries |
| `tracePaths(store, codeGraph, term, options)` | Trace what a change on a term would touch |
| `confirmTerm(store, input)` | Store one rule with its evidence |
| `reviewCandidates(store, input)` | Judge a whole round of decision points: confirm them into rules, or dismiss them as plumbing |
| `buildCoverageMap(store, options)` | The knowledge coverage map: five dimensions, one row per entry, worst-known first |
| `loadBoundaryRules(root)` / `saveBoundaryRules(root, rules)` | Read and write `.business-graph/boundaries.yaml` |
| `renderGraphHtml(graph, options)` | Render the graph as one standalone HTML document |
| `exportGraph(graph, options)` | Write `index.html`, `graph.json` (and `paths.md`) to a folder |
| `GraphService` | The facade the plugins use: catalog, analyze, describe, uninit, stats, project list |

Subpath exports: `business-graph/model` for the graph types, `business-graph/html` for the renderer.

## The exported files

`business-graph export` writes a folder that can be committed, mailed or opened in a browser:

- `index.html` — one self-contained page that draws the graph. No server, no build step, no
  dependencies; open it from disk.
- `wiring.html` — the wiring desk: the page that joins the chains by hand. Its buttons print the
  command line to run, because a static page has no server to talk to.
- `graph.json` — the graph document, in the format described above.
- `paths.md` — the path trace of one business term, as markdown (plus `paths.ndjson` for machines).

## Where the data lives

`~/.business-graph/business-graph.db` (SQLite). The home directory can be overridden with the
`BUSINESS_GRAPH_HOME` environment variable or the `--home` flag.

One thing lives in the repository instead: the boundary rules, in
`.business-graph/boundaries.yaml`. They describe the doors of *this* code, so they belong with it,
and `business-graph uninit` never touches them.

Every rule gets an evidence row, so "which file does this rule live in" is a query, and an FTS index
backs the full-text search over the stored knowledge. The library is unique per (project, method,
path): storing the same entry again **updates** it instead of piling up duplicates.

## Honest limits

- **This is static analysis.** The tool tells you "the code decides here", not "this request took
  that branch". Covering branches needs one payload per branch and a real run — that is the dynamic
  layer, which this tool does **not** implement.
- **Some relations cannot be found by the tool.** When two entries belong to one business because
  they share a table, or because one feeds the other across a queue, no static analyser can see it:
  the two halves of a business are usually in two repositories. The tool does not guess — it asks.
  The caller (an agent with a database connection, a person who knows the product) supplies the
  fact, with a reason, and the request waits for a decision.
- **Candidates are noisy.** They are picked by heuristics (`if` / `case` / ternary) with the obvious
  technical conditions filtered out, but "is this line a business rule" is still a human
  confirmation. That is exactly why the graph keeps a confirmed state.
- **It depends on a CodeGraph index.** When the index lags behind the working tree, the analysis
  carries a warning telling you to run `codegraph sync`.
- **It does not assess requirements for you.** It makes the assessment grounded: the caller no
  longer says "this is probably hard" from memory, it says "this touches `alerts.py:112` and
  `alert_store.py:81`, and one of them is a convention".
- **It cannot know what it does not know.** A rule nobody recorded is simply absent — that is why
  `buildCoverageMap` exists: it counts, per entry, what has been explained and what is still dark,
  and marks a route nobody analysed as *blank* rather than *empty*. Do not confuse it with code
  coverage: code coverage asks "which line ran", knowledge coverage asks "which part of the business
  a person has explained".

## Development

```bash
npm install
npm run build       # tsc -> lib/
npm run typecheck
npm test            # node --test
```

## The version of the core

The core carries its own version, separate from the plugin that shows it. `CORE_VERSION` lives in
[`src/version.ts`](src/version.ts) and is the single source: the command line (`--version`), the
library and the plugin that embeds it all read it, and a test holds it to the version in
`package.json`.

The plan for what each version is for — and the compatibility policy between the core, the
database and the plugins that embed it — is in [`ROADMAP.md`](ROADMAP.md).

## License

MIT
