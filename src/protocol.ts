/**
 * The vocabulary of the business graph.
 *
 * These are the shapes the core stores, queries and renders: the rules a
 * product entry carries, the call chain behind it, the decisions that chain
 * reaches. They carry no transport concern — the core is a library and a
 * command line tool, and every surface (the DSH plugin, the exported HTML)
 * speaks them in its own way.
 */

/** Lifecycle of one stored API profile. */
export type ProfileStatus = 'draft' | 'confirmed'

/**
 * Kind of a business rule.
 *
 * The kinds exist so that a requirement assessment can tell *what kind of
 * rule* a change would touch: a `caliber` rule changes numbers, a
 * `permission` rule changes who may call the API, a `degrade` rule changes
 * what happens when a dependency is down.
 */
export type RuleKind =
  | 'validation'
  | 'permission'
  | 'caliber'
  | 'degrade'
  | 'data'
  | 'business'
  | 'other'

/** Every rule kind, in the order the UI lists them. */
export const RULE_KINDS: readonly RuleKind[] = [
  'validation',
  'permission',
  'caliber',
  'degrade',
  'data',
  'business',
  'other',
]

/** A pointer from a business rule to the code that implements it. */
export interface RuleEvidence {
  /** Repository-relative path of the implementing file. */
  file: string
  /** 1-based line number inside that file. */
  line: number
  /** Optional verbatim source line, kept so the evidence survives a refactor. */
  quote?: string
}

/** One business rule with its code evidence. */
export interface BusinessRule {
  /** Stable id inside the profile. */
  id: string
  /** Short label, e.g. "额度上限". */
  title: string
  /** The rule itself, written in the product's own language. */
  statement: string
  /** What kind of rule this is. */
  kind: RuleKind
  /** Where the rule lives in code. Empty means "not located yet". */
  evidence: RuleEvidence[]
}

/** One hop of the call chain behind an API entry. */
export interface ChainStep {
  /** How far the step is from the route: 1 is the handler of the entry. */
  depth?: number
  /** Symbol name as CodeGraph knows it. */
  symbol: string
  /** Repository-relative path. */
  file: string
  /** 1-based start line. */
  line: number
  /** 1-based end line, when known. */
  endLine?: number
  /** What the hop most likely is. */
  role: 'handler' | 'service' | 'repository' | 'model' | 'util' | 'external'
  /** Source language of the file. */
  language?: string
}

/** Runtime coverage of the branches of one profile. */
export interface CoverageState {
  /**
   * `untested` — no runtime evidence was ever collected.
   * `partial` — some branches were exercised.
   * `covered` — every located branch was exercised.
   */
  state: 'untested' | 'partial' | 'covered'
  /** Per-rule coverage, keyed by rule id. */
  rules: Record<string, 'untested' | 'covered'>
}

/** A source document that describes the API. */
export interface SourceRef {
  /** Repository-relative path, or an absolute path outside the repository. */
  file: string
  /** 1-based line, when the reference points at a line. */
  line?: number
  /** What the document contributes. */
  note?: string
}

/** The compact shape the list view returns. */
export interface ProductEntrySummary {
  id: string
  projectId: string
  projectName: string
  method: string
  path: string
  operationId: string | null
  title: string
  summary: string
  product: string
  tags: string[]
  status: ProfileStatus
  ruleCount: number
  updatedAt: number
}

/** The full shape one profile returns. */
export interface ProductEntry extends ProductEntrySummary {
  rules: BusinessRule[]
  chain: ChainStep[]
  /**
   * The branches this entry has: the places where the code decides
   * something. A candidate is not a rule — it is a place a rule may live.
   */
  candidates: DecisionCandidate[]
  dependencies: string[]
  dataContract: Record<string, unknown>
  coverage: CoverageState
  sourceRefs: SourceRef[]
  createdAt: number
  confirmedAt: number | null
}

/** One indexed project. */
export interface ProjectInfo {
  id: string
  name: string
  rootPath: string
  framework: string
  routeCount: number
  updatedAt: number
}

/** The result of a knowledge query. */
export interface KnowledgeQueryResult {
  profiles: ProductEntrySummary[]
  total: number
}

/** How sure the resolver is that a route is the one the user meant. */
export type RouteMatchKind =
  | 'exact'
  | 'path-parameters'
  | 'path-only'
  | 'suffix'
  | 'none'

/** What CodeGraph reports about one repository. */
export interface CodeGraphStatus {
  initialized: boolean
  version?: string
  projectPath?: string
  fileCount?: number
  nodeCount?: number
  edgeCount?: number
  routeCount?: number
  languages?: string[]
  lastIndexed?: string
  pendingChanges?: { added?: number; modified?: number; removed?: number }
}

/** One route in the catalog, with the reasons it is worth looking at. */
export interface CatalogRoute {
  id: string
  symbol: string
  method: string
  path: string
  file: string
  line: number
  endLine?: number
  language?: string
  /** How promising the route looks as a product surface. */
  score: number
  /** Why the route scored the way it did. */
  reasons: string[]
  /** How many test files depend on the file that declares the route. */
  testCount: number
}

/** The result of the `catalog` route. */
export interface CatalogResult {
  project: ProjectInfo
  total: number
  routes: CatalogRoute[]
  codegraph: CodeGraphStatus
  warnings: string[]
}

/** One hop of the call chain, as the analyzer sees it. */
export interface ChainNode {
  symbol: string
  file: string
  line: number
  kind: string
  role: ChainStep['role']
  depth: number
  via?: string
}

/** The kind of decision a candidate line holds. */
export type DecisionKind = 'if' | 'switch' | 'case' | 'catch' | 'ternary' | 'loop'

/**
 * One place where the code decides something.
 *
 * A candidate is not a business rule yet: it is the place the AI has to read
 * to find out whether the decision carries product meaning.
 */
export interface DecisionCandidate {
  /** A stable handle for this decision point, `file:line`. */
  id: string
  /** Repository-relative path. */
  file: string
  /** 1-based line number. */
  line: number
  kind: DecisionKind
  /** The source line, trimmed. */
  text: string
  /** The condition itself, without the leading keyword. */
  condition: string
  /** How promising the decision looks, between 0 and 1. */
  importance: number
  /** Why the decision was kept. */
  reasons: string[]
}

/**
 * One branch of the dynamic layer.
 *
 * The dynamic layer — running a payload and watching which branch the code
 * takes — is not implemented yet. The shape is fixed here so that the
 * instrumentation has somewhere to land when it is: every branch points at
 * the same `file:line` handle that a {@link DecisionCandidate} uses, so a
 * static candidate and a runtime observation can be lined up.
 */
export interface BranchCoverage {
  /** The `file:line` handle of the decision point. */
  branchId: string
  /** Repository-relative path. */
  file: string
  /** 1-based line number. */
  line: number
  /** The condition, without the leading keyword. */
  condition: string
  /** Whether a run took this branch. */
  taken: boolean
  /** The payload that takes this branch. */
  payload?: unknown
}

/** Where the data that decides a runtime binding comes from. */
export type BindingSourceKind = 'table' | 'file' | 'config' | 'api' | 'human'

/** How a runtime binding was learned. */
export type BindingEvidenceKind = 'query' | 'human' | 'doc' | 'inference'

/** What the code does with the data at the site of a binding. */
export type BindingMode =
  /** The site hands the control to one of several implementations. */
  | 'dispatch'
  /** The site reads the data. */
  | 'read'
  /** The site writes the data. */
  | 'write'

/** Where a proposal stands. */
export type ProposalStatus =
  /** Nobody has decided yet. */
  | 'pending'
  /** The relation was confirmed; the chains are joined. */
  | 'approved'
  /** The relation was refused; the chains stay apart. */
  | 'rejected'

/** What a proposal asks for. */
export type ProposalKind =
  /** Join two chains: the result of one chain is the input of another. */
  | 'chain_link'

/** One entry a proposal talks about. */
export interface ProposalEntry {
  /** HTTP method of the entry. */
  method: string
  /** Route path of the entry. */
  path: string
  /** The chain (the product name) the entry belongs to. */
  product: string
}

/**
 * A request to join two chains, waiting for a person to decide.
 *
 * The tool never joins two chains on its own: it reports what looks joined,
 * somebody proposes the relation, and another person (or the same one, later)
 * approves it. What is approved is a fact the chains are built from; what is
 * rejected is remembered too, so the same pair is not proposed twice.
 */
export interface ChainLinkProposal {
  /** Stable id inside the project. */
  id: string
  /** The project the proposal belongs to. */
  projectId: string
  /** What the proposal asks for. */
  kind: ProposalKind
  /** The entry of the first chain that hands the result over. */
  from: ProposalEntry
  /** The entry of the second chain that picks the result up. */
  to: ProposalEntry
  /** One sentence: why the two chains should be joined. */
  reason: string
  /** Where the relation was seen, as `file:line`. */
  evidence: string[]
  /** Where the proposal stands. */
  status: ProposalStatus
  /** ISO date the proposal was made. */
  createdAt: string
  /** ISO date the proposal was decided, when it was. */
  decidedAt: string | null
  /** Who wrote the proposal. */
  actor: string
}

/** The data a runtime binding is decided by. */
export interface BindingSource {
  /** What kind of thing holds the data. */
  kind: BindingSourceKind
  /** Name of the table, file, configuration entry or service. */
  name: string
  /** What the source holds, in the product's own language. */
  detail?: string
}

/** One implementation a dispatch site can end up in. */
export interface BindingTarget {
  /** Repository-relative path of the implementation. */
  file: string
  /** 1-based line inside the implementation. */
  line: number
  /** Symbol name, when it is known. */
  symbol?: string
  /** What the implementation is called in the product's language. */
  label?: string
}

/** One piece of evidence that a binding is real. */
export interface BindingEvidence {
  /** How the fact was learned. */
  kind: BindingEvidenceKind
  /** The query, the sentence or the document it came from. */
  detail: string
  /** ISO date the fact was observed. */
  at: string
}

/**
 * One place where the product is assembled by data instead of by code.
 *
 * A static analyser cannot see this. The code says "read the configuration,
 * then run every rule the configuration names", but *which* rules that is lives
 * in a table, a file or a service — a fact only a runtime can supply. An agent
 * that can reach the database (or ask a person) can supply it, and this is
 * where the fact is recorded: with the site in code, the data that decides,
 * the implementations that may be chosen, and the evidence behind all of it.
 */
export interface RuntimeBinding {
  /** Stable id inside the project. */
  id: string
  /** The project the binding belongs to. */
  projectId: string
  /** The entry the binding belongs to. */
  method: string
  /** Route path of the entry. */
  path: string
  /** What the site does with the data. */
  mode: BindingMode
  /** Where in code the relation happens. */
  site: { file: string; line: number; symbol?: string }
  /** The data that decides. */
  source: BindingSource
  /** The implementations a dispatch site can end up in. */
  targets: BindingTarget[]
  /** How we know. Never empty: a binding without evidence is a guess. */
  evidence: BindingEvidence[]
  /** `candidate` until somebody has confirmed the fact. */
  status: 'candidate' | 'confirmed'
  /** When the binding was first recorded. */
  createdAt: number
  /** When the binding was last changed. */
  updatedAt: number
}

/* ------------------------------------------------------------------ */
/* reviews                                                             */
/* ------------------------------------------------------------------ */

/**
 * What a reviewer decided about one decision point.
 *
 * `confirmed` — the point carries a business rule, and the rule itself lives
 * in the entry. `dismissed` — somebody read the line and said "this is not
 * product knowledge"; the point is remembered as *reviewed*, so it stops
 * being noise in the next handover round.
 */
export type ReviewVerdict = 'confirmed' | 'dismissed'

/** One review decision about one decision point. */
export interface ReviewRecord {
  /** Stable id inside the project. */
  id: string
  /** The project the review belongs to. */
  projectId: string
  /** The entry the decision point belongs to. */
  method: string
  /** Route path of the entry. */
  path: string
  /** Repository-relative path of the decision point. */
  file: string
  /** 1-based line of the decision point. */
  line: number
  /** What the reviewer decided. */
  verdict: ReviewVerdict
  /** The rule that was written, when the verdict is `confirmed`. */
  title: string
  /** Why the point was dismissed, or what the rule says. */
  reason: string
  /** Who did the review. */
  actor: string
  /** When the review was first recorded. */
  createdAt: number
  /** When the review was last changed. */
  updatedAt: number
}

/* ------------------------------------------------------------------ */
/* knowledge coverage                                                  */
/* ------------------------------------------------------------------ */

/** The five things a handover has to cover. */
export type CoverageDimensionKey =
  /** the entry itself: has anybody looked at it? */
  | 'entry'
  /** the product language: does the entry have a name? */
  | 'capability'
  /** the rules: how many entries carry a written rule? */
  | 'rules'
  /** the decision points: how many of them have been reviewed? */
  | 'decisions'
  /** the data sources: how many bindings are confirmed facts? */
  | 'sources'

/** How much of one dimension is known. */
export interface CoverageDimension {
  key: CoverageDimensionKey
  /** The name of the dimension, in the product's language. */
  label: string
  /** What `covered` and `total` count, in one sentence. */
  hint: string
  /** How much of it is known. */
  covered: number
  /** How much of it exists. */
  total: number
  /** `covered / total`, between 0 and 1. */
  ratio: number
}

/** The state of the decision points of one entry. */
export interface CoverageDecisionCounts {
  /** How many decision points the entry has. */
  total: number
  /** How many carry a confirmed rule. */
  confirmed: number
  /** How many were reviewed and are not product knowledge. */
  dismissed: number
  /** How many nobody has looked at yet. */
  unreviewed: number
}

/** One row of the coverage map: one entry. */
export interface CoverageRow {
  method: string
  path: string
  /** The name the product gives this entry, when it has one. */
  title: string
  /** `confirmed` — confirmed entry; `draft` — analysed but not confirmed; `blank` — never looked at. */
  state: 'confirmed' | 'draft' | 'blank'
  /** How many rules the entry carries. */
  rules: number
  /** The state of its decision points. */
  decisions: CoverageDecisionCounts
  /** The data sources behind it. */
  sources: { total: number; confirmed: number }
  /** Whether the entry has a name in the product's language. */
  hasCapability: boolean
  /** What is missing, as gap codes. */
  gaps: string[]
}

/** The counters of the whole map. */
export interface CoverageTotals {
  entries: number
  confirmedEntries: number
  rules: number
  decisions: number
  reviewedDecisions: number
  dismissedDecisions: number
  bindings: number
  confirmedBindings: number
}

/**
 * The knowledge coverage map.
 *
 * This is *not* code coverage: it does not say which line ran, it says which
 * part of the business a person has explained. It answers the handover
 * question — what does the next person still not know?
 */
export interface CoverageMap {
  project: { id: string; name: string; rootPath: string }
  /** When the map was built. */
  generatedAt: number
  /** The five dimensions, with their counters. */
  dimensions: CoverageDimension[]
  /** One row per entry, worst first. */
  rows: CoverageRow[]
  /** The counters of the whole map. */
  totals: CoverageTotals
  warnings: CoverageWarning[]
}

/**
 * One warning of the coverage map.
 *
 * The core writes English, because the core speaks to agents and to the
 * command line. An interface that shows the map to a person needs the same
 * warning in the reader's language, so the warning carries a stable `code`
 * and the numbers it talks about: the sentence can be written again in
 * another language from the code and the values alone.
 */
export interface CoverageWarning {
  /** A stable code: `no-project`, `entries-omitted`, `no-analysed-entry`. */
  code: string
  /** The English sentence, for the command line and for agents. */
  text: string
  /** The numbers the sentence carries. */
  values?: Record<string, string | number>
}

/** The signature of the function that handles the route. */
export interface EntryContract {
  file: string
  line: number
  signature: string
  parameters: string[]
}

/** The result of the `analyze` route. */
export interface AnalysisResult {
  project: ProjectInfo
  route: CatalogRoute | null
  match: RouteMatchKind
  alternatives: CatalogRoute[]
  chain: ChainNode[]
  candidates: DecisionCandidate[]
  entry: EntryContract | null
  dependencies: string[]
  files: string[]
  warnings: string[]
  /**
   * What a real run took. Always empty in this version — the dynamic layer
   * is reserved, not implemented.
   */
  branches: BranchCoverage[]
}
