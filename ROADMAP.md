# The version plan of `business-graph`

The core has its own version, separate from the plugin that shows it. The plugin
([`dsh-business-graph`](https://github.com/crazy3water/dsh-business-graph)) *embeds* the core: the
build bundles it into the plugin's artifact, so the installed plugin has no runtime dependency and
cannot drift from the core it was built against. The plugin therefore has to be able to say **which
core it carries**, and this file says **which core that is and what each version is for**.

## Three numbers, three different questions

They move independently, and mixing them up is how tools break:

| Number | Where it lives | What it answers |
| --- | --- | --- |
| `CORE_VERSION` (`0.2.0`) | `src/version.ts` | *What does the tool do?* Behaviour and API of the library and the command line. |
| `SCHEMA_VERSION` (`6`) | `src/db.ts` | *How is the knowledge stored?* The SQLite tables. Migrations are append-only; an old database is migrated forward, never rewritten. |
| `GRAPH_FORMAT_VERSION` (`2`) | `src/model.ts` | *How is a graph document shaped?* The exported JSON and `index.html`. Bumped only when the document itself changes meaning. |

`CORE_VERSION` follows [semantic versioning](https://semver.org/):

- **patch** (`0.1.1`) — a bug is fixed; nothing an existing caller can notice changes.
- **minor** (`0.2.0`) — something new is added; everything that worked before still works.
- **major** (`1.0.0`) — a promise is broken: a tool output changes shape, a stored fact changes
  meaning, or a function is removed. Every major version gets a migration note in the README.

The version in `package.json` and `CORE_VERSION` are the same number, and a test
(`test/version.test.mjs`) holds them together so a release cannot ship a version nobody can read
from the tool.

## The versions, and what each one is for

### 0.1.0 — *the handover loop*

The first release. It carries the whole loop the tool exists for:

- analyse an entry and list the places where the code decides something (`analyze`, `catalog`);
- resolve a business term to the entries, rules and decisions it points at (`resolve`, `paths`);
- judge a whole round of decision points at once (`review`), where a confirmed point becomes a
  rule with its evidence and a dismissed point is remembered as *looked at*;
- record the relations the code cannot show — the ones that live in a table (`bind`);
- draw the result (`graph`) and say what is still dark (`coverage`).

What 0.1.x is *not*: it does not decide whether a decision point is a rule, it does not run the
code, and it does not know which framework a repository uses beyond the HTTP routes it finds.

### 0.2.0 — *the business chain* (current)

A product is rarely one endpoint. It is a line of work. This release reads the
profiles and the bindings together and shows the chain they form:

- **the chain** — the entries that carry the same product name, in the order
  the seams give them, with the code path of every step;
- **the seams** — the places where two steps are joined, and the pairs that are
  not joined yet: they touch the same data, they stand next to each other in
  the code, or they sit in one chain with nothing between them;
- **the connection request** — asking for two chains to be joined is a request
  that waits for a person. `propose` files it, `approve` and `reject` decide
  it, and only an approved request joins two chains;
- **the chain page** — the exported page and the local server show the chain
  as a lane, and every chain carries a box that asks for a connection.

What 0.2.x is *not*: the tool does not decide whether a pair of entries is one
thing, and it does not join two chains on its own. What it does is find the
pairs and hold the decision until a person makes it.

Backward compatible: every 0.1.x call keeps working, and the knowledge store
grows one table (schema version 6) without touching the old ones.

### 0.3.0 — *the repository knows more than the route*

The static analysis is done; the next useful thing is what a static analyser cannot see:

- **other entrances** — message handlers, scheduled jobs, CLI commands, GraphQL operations: a
  product's entry is not only an HTTP route;
- **deeper reading of the decision points** — the value a branch actually compares, so a reviewer
  does not have to open the file to guess what the rule is about;
- **the rules that live in data** — a first-class way to see a runtime binding that is still
  `candidate`, and to find the entries that read the data it names.

Backward compatible: every 0.2.x call keeps working, and the graph document grows new node kinds
without changing the existing ones.

### 0.4.0 — *the graph that remembers how it was built*

The graph becomes a thing you can keep in version control and re-derive:

- **provenance** — which analysis produced a node, when, and from which version of the core;
- **diffing** — compare two graph documents and say what changed: a rule moved, an entry appeared, a
  decision point stopped being a rule;
- **a stable export** — one document format for the whole product, not one per entry.

### 1.0.0 — *the promise*

The version at which the core stops moving: the library API, the tool output shapes and the graph
document are promised to stay compatible, and every later change is a minor version. Before it, the
numbers keep meaning "this is the best shape so far".

## The compatibility policy

**The plugin and the core.** The plugin embeds the core at build time, so a plugin and a core never
disagree at runtime — there is only one version in the process. The plugin reports it in two
places: the `state` route (`core_version`, `plugin_version`) and the `business_graph` tool output
(`core_version`), and the panel shows it in the toolbar. A bug report that names the core version
can be reproduced; one that does not cannot.

**The database.** A core that opens an older database migrates it forward, one migration at a time,
each appended to `src/db.ts` and never edited after the fact. Migrations are additive: a table is
created, a column is added, an index is added. Data is never dropped to make a new version fit.

**The graph document.** `GRAPH_FORMAT_VERSION` is bumped when the document changes meaning. An
exporter writes the version into the document, so a reader knows what it is looking at.

**The library.** Within 0.x, a minor version may add a function and may change the *shape* of a
tool output — the plugin is rebuilt together with the core, so the two never meet halfway. A major
version is the point where a consumer outside the plugin family has to be told.
