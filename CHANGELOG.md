# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.4] - 2027-01-01

The README now says where the project goes next, and what the graph already carries for it.

### Added
- README.md / README.zh-CN.md: a "Where this goes next" section — the four directions that grow out of
  the graph (locating the change, impact of a change, assessment signals, one graph two jobs), with an
  honest column for what the graph does not hold yet: git history and a test → entry mapping.

## [0.8.3] - 2027-01-01

The README now says what the tool is *for*, not only what it does.

### Changed
- README.md / README.zh-CN.md: lead with the purpose — a tool for the agent, which explains a product's
  business interaction chain in minutes and binds that chain to the code chain behind it — and state the
  three uses it serves: handover, understanding a process, and systematic assessment while iterating.
- The opening line no longer claims the tool decides anything about the product; the handover scenario
  is now one of three uses, not the whole story.

## [0.8.2] - 2027-01-01

The repository now says what it is, in the places people look for it.

### Added

- **A Chinese README** (`README.zh-CN.md`) — the whole thing, not a summary:
  the model, the boundary rules, the chains, the seams, the wiring desk, the
  honest limits.
- **A runnable example** (`examples/trading-desk`) — six files, three entries,
  six rules, two chains, and the commands that turn it into the picture in the
  README.
- **Two pictures** (`docs/images/`) — the graph as the reader sees it, and one
  chain read as a swimlane.

### Changed

- **The package says what it does** — the description on npm now names the
  thing ("business map over code"), and the keywords name the fields it is
  found in.

## [0.8.1] - 2026-12-31

### Fixed

- **`moduleOf` is exported** — the helper that reads the lane of a step off
  the file the code lives in is part of the library now, not only of the
  page.

## [0.8.0] - 2026-12-31

A chain can be read three ways, and a person can join the chains by hand.

A chain is read as a **swimlane** — who is answerable for each step, in which
order, and where the code forks; as a **sequence** — how the steps talk to each
other, over rpc or a queue, and what happens when nothing comes back; and as
**steps and rules** — what is written down, next to the code it came from.
The lane is a business fact and is written down; when nobody wrote it down,
the name of the file the code lives in is the closest thing the code can say.
The **wiring desk** is a page of its own where the chains are joined, renamed,
reordered and given their lanes, and where the requests that wait for a
decision are answered.

### Added

- **The swimlane** — one row per lane, one box per step, an arrow from each
  step to the next, and the places where the code forks written under the box
  they belong to.
- **The sequence** — a lifeline per lane, the messages from one step to the
  next, and what each handover stands on: `via`, `channel` and `retry`.
- **The steps and the rules** — the chain as a list: the door, its lane, the
  branches the code takes, the rules that were written down, and what is
  still unknown.
- **A chain can be folded away** — every chain is a card that can be closed,
  and there is a button that opens or closes all of them. A repository with
  thirty chains is readable again.
- **The wiring desk** — `business-graph serve` opens it at `/wiring`; the
  export writes it as `wiring.html`. It joins two chains, names the steps
  that hand over, says why, and what they hand over through; it renames a
  chain, moves a step, takes one out, and gives a step its lane; it answers
  the requests that wait for a decision.
- **A lane is written down** — `business-graph describe --method M --path P
  --lane "交易台"` and the `lane` of `business_describe` say who is
  answerable for a step. `business-graph boundary rule add` takes a `lane`
  for the doors it writes down.
- **A handover says how it happens** — `channel` (rpc, mq, http) and `retry`
  on `propose link`, on `business_propose_link` and on the wiring desk. The
  code says which function calls which; it never says the call goes over the
  wire.

### Changed

- **The lane of a step is read off the file** — the name of the file the code
  lives in (`monitor_rules.py` → `monitor_rules`) rather than the two folders
  above it (`backend/app`). Everything under one folder used to share a row.

## [0.7.0] - 2026-12-31

Doors that wear no annotation are found by the interface they implement, a
big repository is read within limits that can be raised, and a rule that a
person confirmed lands on a door they locked.

### Added

- **A rule may name an interface** — `boundary rule add --implements
  OrderPort` finds the classes that implement it and takes their methods as
  the doors. Java, C#, Kotlin, TypeScript and Python are read; the name is
  matched as the code writes it, so `OrderPort` finds
  `com.example.spi.OrderPort` and the other way round.
- **The scan reads within limits** — `--max-files` (20000 by default) and
  `--max-per-rule` (1000 by default). When a limit is reached, the scan says
  so and says which limit to raise.

### Fixed

- **A directory named `out` is read** — it was taken for build output and
  skipped; the source in it was never seen.
- **The copy of the source under `.coverage` is skipped** — it is a copy, and
  a copy of a door is the same door twice.
- **A method with a return type is found** — `public void save(Order o)` was
  read as a method called `void`, so the doors of Java and C# code were lost.
- **Confirming a rule on a locked door writes it** — the door keeps the name
  and the place a person gave it, and the rule lands.

## [0.6.1] - 2026-12-31

Every candidate carries the request that would answer it.

### Added

- **`SeamCandidate.proposal`** — the request that joins the two entries of a
  candidate: the two chains, the two entries, ready to be sent. A person runs
  it on the command line, an agent calls the same thing through the plugin,
  and neither has to work out which two entries the candidate is about.

## [0.6.0] - 2026-12-31

What one step of a chain hands to the next can be written down. Writing a
chain down said which door comes first; it did not say what the first door
hands to the second one, and that is the part only somebody who read the code
knows. Now the tool asks, the page asks in the place where the question
belongs, and the answer waits for a person like every other join.

### Added

- **A new kind of seam candidate, `no_reason`** — two steps of a chain whose
  order was written down but whose handover was not. The candidate prints the
  command that answers it.
- **`propose link` with one chain name** — when the two steps are of the same
  chain, `--from-method/--from-path` and `--to-method/--to-path` say which
  two, and the request goes through the same approval as any other join.
- **The written handover shows in the chain** — the step carries what the
  previous step hands to it, with the `via` when it is known.
- **The page asks between the two steps** — the exported page and the live
  page carry a box that takes the reason and posts the request to the local
  server. A static page falls back to the command line.
- **`assembleChains`, `proposeStepCommand`, `SEAM_CANDIDATE_LABELS`** — the
  new exports of the library.

### Changed

- **The seam of a step is the written reason first** — the code seam is what
  is left when nobody wrote anything down.
- **`business-graph seams` speaks in labels** — `还没写为什么` instead of
  `no_reason`; the kind is still there for `--json`.

## [0.5.0] - 2026-12-31

A chain can be written down. Until now the order of the doors in a chain was
worked out — from the seams, and from the order a business usually happens in.
That was a guess wearing the clothes of a fact. Now a person (or an agent that
read the code) can say which door comes first, and the chain keeps it.

### Added

- **`business-graph chain create|add|rm|move|set|delete`** — write a chain
  down. The chain holds its name, its title and its summary; the chain steps
  hold the doors and the order they stand in. `chain add` puts a door in,
  `chain move` moves it, `chain rm` takes it out, `chain delete` drops the
  chain and lets the doors leave it — the doors themselves stay in the graph.
- **`GraphService.chainCreate`, `chainAdd`, `chainRemove`, `chainMove`,
  `chainSet`, `chainDelete`** — the six new doors of the library.
- **A door that is put in by hand starts a chain** — `boundary new --chain`
  writes the chain down, because a door is the start of a chain.
- **The chain shows what it is** — the title and the summary of a chain are
  read back, and a chain whose order was written down says so.

### Changed

- **The database is at version 10** — the `api_chains` table holds the chains
  that were written down, and `api_chain_steps` holds their doors and their
  order. A chain nobody wrote down keeps the order the tool works out, so
  nothing that was there before changes.
- **`business-graph chain` grew a verb** — `chain list` reads every chain,
  `chain <name>` reads one, and the other verbs write it down.

## [0.4.1] - 2026-12-31

A rule and a door are two different things, so they no longer share a verb.
A link now says what the two stand on.

### Added

- **`--via` on `propose link`** — the table, the file or the queue topic the
  two doors stand on the way to each other. The tool never works it out:
  only somebody who read the code knows it, so it is written down with the
  reason, and the seam between the two says it.
- **`business-graph boundary rm --method <M> --path <P>`** — takes a door out
  again, with the rules that hang on it. A door that carries rules a person
  wrote asks for `--yes` first.
- **`GraphService.removeBoundary` and `GraphService.removeBoundaryPreview`** —
  the two new doors of the library.

### Changed

- **The rules have their own verb** — `boundary rule add|list|rm` writes and
  reads the rules, `boundary add` puts a door in by hand and `boundary rm`
  takes one out. `boundary new` and `boundary list` still work as they were.
- **The database is at version 9** — a `via` column on the link requests.

## [0.4.0] - 2026-12-31

A boundary is the start of a chain. The tool now finds the doors the index
does not know, and lets a person put one in by hand.

### Added

- **`business-graph boundary scan`** — reads the boundary rules of the
  repository, finds the doors they point at, and puts them into the graph
  with their call chain. `--dry-run` looks without writing.
- **`business-graph boundary new`** — puts one door in by hand: `--kind`,
  `--identity`, `--file`, `--line`, `--chain`, `--title`. Adding a door by
  hand is the beginning of a chain.
- **The core knows where a door is** — `entryFile`, `entryLine` and
  `entrySymbol` on every entry, so the analysis of a door can find the code
  behind it.
- **`GraphService.scanBoundaries` and `GraphService.addBoundary`** — the two
  new doors of the library.

### Fixed

- **A rule's path really matches** — the glob `**/rpc/**` became a pattern
  that no file could satisfy, so a rule that pointed at a directory found
  nothing.
- **A door's identity is the symbol it names** — a rule with `scope: method`
  and no class produced an empty identity, and the door was dropped.
- **The definition behind a door is found** — the symbol at a given line is
  read out of the file; a module-level function has no class, and it used to
  inherit the class that stood further up the file.
- **The flags of a new door are read as values** — `--file`, `--line` and
  `--symbol` were switches, so the words behind them were thrown away.
- **Doors that share a helper are not neighbours** — the chain behind an RPC
  tool ends in the same `_call` as every other one, and the tool read that as
  one tool reaching another.
- **The code may correct the kind of a door it found itself** — a door that
  was written before the tool knew what kind of door it was kept the HTTP
  default forever. A door a person put in by hand keeps the kind that person
  gave it.

## [0.3.2] - 2026-12-31

The release forgot its own number.

### Fixed

- **The version the tool reports is the version that was published** —
  `src/version.ts` still said `0.3.0` when `0.3.1` went out, so the tool
  claimed a version that was not the one on npm. The test that holds the two
  together caught it after the fact; the number is now `0.3.2`.


## [0.3.1] - 2026-12-31

The smoke test on a real repository found three things that did not add up.

### Fixed

- **Two steps of the same chain can be linked** — the tool refused to link a
  chain to itself, yet that is exactly what a person means when they say
  "this one happens before that one". Both steps have to be named now; then the
  link says which of them comes first, and the chain is ordered by it.
- **A pair somebody joined is not a candidate any more** — the seam list
  forgot the decisions that were made, so it kept offering pairs that had
  already been approved. The approved links are facts now too.
- **The advice names a command that exists** — the seams said `business link`,
  which never existed; the command is `business-graph propose link`.


## [0.3.0] - 2026-12-31

The tool had one way to say "these two entries belong together", and it was the wrong one.

### Changed

- **A boundary is the start of a chain** — the tool no longer keeps a separate
  object for "the runtime relation". What CodeGraph already links (the call
  chain inside one process) is the fact; what crosses a process — a queue, a
  table, another repository — is written down by a person or an AI as a
  **link**, and it waits for a decision like it always did.
- **The runtime bindings are gone** — `bind` and `bindings` are removed, and
  with them the automatic pairing of "one entry writes this, the other reads
  it". The tool does not guess which relation matters; it asks.
- **The seams say `code` or `missing`** — a `data` seam, which meant "these
  two touch the same file", is gone with the bindings. What is left is what
  the code shows and what is still unwritten between two steps.

### Added

- **`business-graph boundary list|add|rm`** — the doors CodeGraph does not
  know: an RPC service, a queue consumer, a scheduled job. The rules live in
  `.business-graph/boundaries.yaml` in the repository, next to the code they
  talk about.
- **`business-graph describe`** — give an entry its business name, the chain
  it belongs to and a one-line summary, without going through a rule.
- **`business-graph uninit`** — forget a project. `--keep` drops only what the
  code said (the call chains and the decision points) and keeps the rules;
  `--yes` drops everything the tool knows about the repository. The CodeGraph
  index and the boundary rules are never touched.

## [0.2.7] - 2026-12-30

### Fixed

- **A big project keeps its entries** — the graph no longer drops the entries
  of a project that has more of them than the limit.

## [0.2.6] - 2026-12-30

### Changed

- **A chain reads in the order the business happens** — when no seam decides
  where a step goes, the steps fall back to the order of the business: it
  writes, it reads, it deletes.

## [0.2.5] - 2026-12-30

### Added

- **A whole project in one call** — the tool walks every entry of the CodeGraph
  index and analyses them, instead of one entry per command.

## [0.2.4] - 2026-12-30

### Added

- **A whole project in one call** — the first version of reading every entry
  of the index in one pass.

## [0.2.3] - 2026-12-30

The page was full of nodes and short of meaning.

### Changed

- **The graph says what a customer came for** — an entry is drawn bigger than
  a decision point, and the entries and the rules carry their name at any
  zoom. Before, every node was the same five pixels wide and unnamed until
  you zoomed in.
- **The symbols are folded away by default** — the call-chain steps are the
  most numerous node kind and the least telling, so they stay behind a
  filter until they are asked for.
- **An entry owns its branches** — the graph now links every interface to the
  decisions inside its own chain, so the picture reads "this interface, these
  decisions" once the symbols are folded away.
- **The list starts with the entries** — the entries and the rules come
  first, the details follow.
- **`init` says what to do next** — it prints the two commands that fill the
  graph, because a registered project is not a graph yet.
- **An empty page says how to start** — the empty state names the command
  that writes the first entry into it.

## [0.2.2] - 2026-12-30

The flags that point at CodeGraph now read their value.

### Fixed

- **`--codegraph-bin` and `--codegraph-timeout` take a value** — written with a
  space (`--codegraph-timeout 90000`) the value was dropped and the flag was
  taken as a switch, so the setting silently did nothing. The `--name=value`
  form always worked.

## [0.2.1] - 2026-12-30

A large project makes the CodeGraph CLI slow, and the limit was too close.

### Changed

- **One CLI call may take a minute** — the limit was thirty seconds, which a
  repository with a large index could reach on a normal call. The limit can
  also be set with `CODEGRAPH_TIMEOUT_MS` or `--codegraph-timeout`.
- **A call that runs out of time says so** — the error names the seconds it
  waited and points at the setting that raises the limit, instead of reporting
  a bare failure.

### Fixed

- **The CodeGraph CLI starts on Windows** — npm installs it as `codegraph.cmd`,
  which Node cannot run directly, and there is no `codegraph.exe`; the tool
  now starts the JavaScript entry of the installed package with its own Node.
  `CODEGRAPH_BIN` and `--codegraph-bin` point at an unusual installation.

## [0.2.0] - 2026-12-30

The business chain: what the entries of one product look like when they are
read together, and the pairs that are not joined yet.

### Added

- **The business chain** — the entries that carry the same product name are one
  chain, and the seams between them decide the order. A chain is not stored:
  it is what the profiles and the bindings look like when they are read
  together, so it cannot drift away from the facts.
- **The seam candidates** — the pairs of entries that look like one thing but
  are not joined yet: they touch the same data, they stand next to each other
  in the code, or they sit in one chain with nothing between them. The tool
  says where to look; it does not decide what the relation means.
- **The connection request** — asking for two chains to be joined is a request
  that waits for a decision. `propose` files it, `approve` and `reject` decide
  it, and only an approved request joins two chains. A refused pair is
  remembered and is not offered again.
- **The chain page** — the exported page gained a chain axis: one lane per
  chain, the steps, the rules, the gaps, and the pairs that are not joined
  yet. Every chain carries a box that asks for a connection, and the page
  lists the requests that wait for a decision.
- **The local server** — `business-graph serve` serves the same page, live,
  and gives the connect button somewhere to send its request, so an approval
  made in another terminal shows up on the next reload.

### Changed

- **The command line reads its words** — the command may stand before or after
  the flags, and a switch no longer swallows the name of the command.
  `business-graph --home /tmp/x chains` runs the command now, and it used to
  print the help.
- **The knowledge store is at schema version 6** — one table for the connection
  requests. The migration is append-only; an old database is moved forward,
  never rewritten.

## [0.1.0] - 2026-12-28

The first release of the core: the engine behind the `dsh-business-graph`
plugin, usable on its own as a library and as a command line.

### Added

- **The graph model** — capabilities, entries, rules, code decisions, symbols
  and resources, each with the relation that connects it to the next.
- **The knowledge store** — SQLite, at schema version 5. One profile per
  (project, method, path), an evidence row per rule, an FTS index over the
  stored knowledge, and append-only migrations.
- **The CodeGraph adapter** — the core reads the index CodeGraph keeps; it
  never builds one of its own.
- **The analysis** — one entry is resolved to its real call chain, and every
  place where the code decides something is listed with file and line. An
  analysis is remembered, so the graph shows the branches of an entry and not
  only the rules a human confirmed.
- **The review store** — a whole round of decision points judged at once: each
  one becomes a rule with its evidence, or is dismissed with a reason and
  remembered as looked-at-and-empty.
- **The knowledge coverage map** — five dimensions (entry, capability, rules,
  decisions, sources) and one row per entry, the worst-known first. Its
  warnings carry a stable `code`, the English `text` and the numbers they
  talk about.
- **Runtime bindings** — the relations the code alone cannot show: the site
  where the product is assembled by data, the data that decides, the
  implementations it may hand the control to, and the evidence behind the
  claim.
- **The query layer** — resolve a business term into entries, rules and code
  places; trace what a change on that term would touch; list the catalogue of
  entries with the signals that show which ones matter.
- **One renderer** — `renderGraphHtml` draws the graph, and the command line
  and the plugin's sidebar both use it. There is no second layout.
- **The command line** — `init`, `catalog`, `analyze`, `resolve`, `paths`,
  `confirm`, `alias`, `aliases`, `list` and `export`, with `--home`,
  `--project` and `--json`.
- **The export** — `index.html`, `graph.json` and `paths.md`, at graph format
  version 2.
- **`CORE_VERSION`** — one source for the version of the core, read by the
  command line, the library and every plugin that embeds it. What each version
  is for is in [ROADMAP.md](ROADMAP.md).

[0.1.0]: https://github.com/crazy3water/business-graph/releases/tag/v0.1.0
