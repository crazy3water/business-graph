# business-graph

> Bind product language to code: an entry knows the rules that belong to it, a rule knows the
> decision in the code that expresses it, and the decision belongs to a symbol in the call chain.

`business-graph` is the engine behind the business graph. It is a library and a command line tool;
it knows nothing about any harness, GUI or IDE. The DSH plugin
([`dsh-business-graph`](https://github.com/crazy3water/dsh-business-graph)) is one way to look at the
graph it produces — the command line and the exported `index.html` are the other two, and none of
them is the core.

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
- **Some products are assembled by data, not by code.** "The rules live in a table; the code only
  holds the implementations; the main flow reads the configuration and loops over the rules it
  names" is a real shape, and no static analyser can follow it — the analyser does not have the
  data. The graph has a place for exactly that relation: the **runtime binding**. Whoever can reach
  the data (an agent with a database connection, a person who knows the product) supplies the
  missing fact, and the graph draws the path through it.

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

### Runtime bindings: the relations the code cannot show

Some products are assembled by data rather than by code. The code says "read the configuration,
then run every rule it names"; *which* rules that is, and what type each one has, lives in a
table, a file or a service — a fact only a runtime can supply.

A **runtime binding** records that relation:

```ts
{
  site: { file: 'backend/app/strategy/monitor.py', line: 1092, symbol: '_evaluate_rule' },
  source: { kind: 'file', name: 'user_data/monitor_rules', detail: '每条规则的 type 字段决定走哪条实现' },
  targets: [{ file: '...', line: 1194, symbol: '_match_strategy', label: 'strategy 类型：跑策略选股' }],
  mode: 'dispatch',        // dispatch | read | write
  evidence: [{ kind: 'query', detail: '12 条规则，4 条 type=ladder，8 条 type=signal' }],
  status: 'candidate',     // candidate until a human accepts it
}
```

In the graph it becomes a `resource` node that connects the entry that writes the data to the
entry that reads it — two doors that no line of code connects:

```text
entry(POST /api/rules) ──entry_writes_resource──▶ resource(file:rules)
entry(GET  /api/rules) ──entry_reads_resource───▶ resource(file:rules)
                                      │
symbol(_evaluate_rule) ──symbol_reads_resource──▶ resource(file:rules)
        └──decision(_evaluate_rule:1092) ──decision_dispatches_to──▶ symbol(_match_strategy)
```

The evidence travels with the binding, so a later assessment can check the claim instead of
trusting it.

## The business chain

A product is rarely one endpoint. It is a line of work: read the rules, decide, place the order.
The entries that carry the same `product` name are **one chain**, and the seams between them
decide the order.

A chain is not stored. It is what the profiles and the bindings look like when they are read
together, so it cannot drift away from the facts:

```text
  监控规则                                    模拟盘
  ─────────────────────────────────  ─────────────────────────────────
  GET  /api/monitor-rules      ──┐
                                 │  规则命中后下单
  POST /api/simulations        ──┘
```

The seam between two steps is one of three kinds:

| Seam | What it means |
| --- | --- |
| `data` | The two entries touch the same data, and a binding says which one writes it |
| `code` | The two entries stand next to each other in the code, or one reaches the other |
| `link` | A person decided that the two chains are one |

### The pairs that look like one thing

`business-graph seams` lists the pairs that should probably be joined but are not:

| Kind | The judgement |
| --- | --- |
| `data` | The two entries move the same data, and no binding says which one writes it |
| `code` | The two entries stand next to each other in the code (a shared handler, adjacent files) |
| `chain` | Two steps of the same chain, with nothing written between them |

The tool says where to look; it does not decide what the relation means.

### Asking for two chains to be joined

Joining two chains is a request that waits for a person:

```bash
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单"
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
know?* It measures five dimensions — entry, capability, rules, decisions, sources — and gives one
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
business-graph bind --method GET --path /api/alerts \
  --file backend/app/strategy/monitor.py --line 1092 --site-symbol _evaluate_rule \
  --source user_data/monitor_rules --source-kind file --mode dispatch \
  --target backend/app/strategy/monitor.py:1194:_match_strategy \
  --evidence "表里 12 条规则，4 条 type=ladder" --evidence-kind query
business-graph bindings                                # the relations that are known
business-graph chains                                   # the business chains of the project
business-graph chain 监控规则                           # one chain: its steps, seams and gaps
business-graph seams                                    # the pairs that look like one thing
business-graph propose link 监控规则 模拟盘 --reason "规则命中后下单"   # ask to join two chains
business-graph proposals                                # the requests that wait for a decision
business-graph approve --all                            # approve them, all at once
business-graph reject <id>                              # refuse one
business-graph serve --port 7317                        # the page, live, with a connect button
business-graph list                                   # the entries that are known
business-graph export --out ./graph                   # index.html + graph.json + paths.md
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
| `rememberBinding(store, input)` | Store one runtime binding: the site, the data, the implementations, the evidence |
| `renderGraphHtml(graph, options)` | Render the graph as one standalone HTML document |
| `exportGraph(graph, options)` | Write `index.html`, `graph.json` (and `paths.md`) to a folder |
| `GraphService` | The facade the plugins use: catalog, analyze, stats, project list, bind |

Subpath exports: `business-graph/model` for the graph types, `business-graph/html` for the renderer.

## The exported files

`business-graph export` writes a folder that can be committed, mailed or opened in a browser:

- `index.html` — one self-contained page that draws the graph. No server, no build step, no
  dependencies; open it from disk.
- `graph.json` — the graph document, in the format described above.
- `paths.md` — the path trace of one business term, as markdown (plus `paths.ndjson` for machines).

## Where the data lives

`~/.business-graph/business-graph.db` (SQLite). The home directory can be overridden with the
`BUSINESS_GRAPH_HOME` environment variable or the `--home` flag.

Every rule gets an evidence row, so "which file does this rule live in" is a query, and an FTS index
backs the full-text search over the stored knowledge. The library is unique per (project, method,
path): storing the same entry again **updates** it instead of piling up duplicates.

## Honest limits

- **This is static analysis.** The tool tells you "the code decides here", not "this request took
  that branch". Covering branches needs one payload per branch and a real run — that is the dynamic
  layer, which this tool does **not** implement. A runtime binding covers the *shape* of a
  data-driven assembly (the data decides, and the control goes here) — not that a given request
  took that path.
- **Some relations cannot be found by the tool.** When the product is assembled by data, the
  analyser has no way of knowing what the data holds. That is what runtime bindings are for: the
  caller (an agent with a database connection, a person who knows the product) supplies the fact,
  with evidence.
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
