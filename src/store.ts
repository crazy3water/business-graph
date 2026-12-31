/**
 * The knowledge base.
 *
 * One row per (project, method, path): the API profile. Everything that is not
 * a first-class column (rules, call chain, dependencies) lives in a JSON
 * column, because those shapes are owned by the agent that writes them and
 * evolve with the product, not with the plugin.
 *
 * Two things are kept in real columns on purpose:
 *
 * - `api_evidence` — one row per rule-to-code pointer, so that "which rule
 *   lives in which file" is queryable without unpacking JSON.
 * - `api_profiles_fts` — the search index the requirement assessment reads.
 */
import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type {
  ProductEntry,
  ProductEntrySummary,
  BusinessRule,
  ChainLinkProposal,
  ChainStep,
  CoverageState,
  DecisionCandidate,
  EntryKind,
  EntrySource,
  ProfileStatus,
  ProjectInfo,
  ProposalEntry,
  ProposalKind,
  ProposalStatus,
  ReviewRecord,
  ReviewVerdict,
  RuleEvidence,
  RuleKind,
  SourceRef,
} from './protocol.js'
import { ENTRY_KINDS } from './protocol.js'

/** Stable id for a project, derived from its root path. */
export function projectId(rootPath: string): string {
  return createHash('sha1').update(rootPath).digest('hex').slice(0, 16)
}

/**
 * Bring a rule list into the shape the database can hold.
 *
 * Rules arrive from the agent, from the sidebar and from scripts, and those
 * callers do not all fill in the same fields. SQLite refuses to bind
 * `undefined`, so the store fixes the gaps here — once, at the single place
 * where rules are written — instead of letting each caller find out the hard
 * way.
 *
 * An evidence point without a file and a line is not evidence: it cannot be
 * checked against the code, so it is dropped. The tool layer refuses such a
 * rule outright; this is the backstop for callers that bypass the tool.
 */
export function normalizeRules(rules: BusinessRule[]): BusinessRule[] {
  return rules.map((rule, index) => ({
    id: typeof rule.id === 'string' && rule.id.trim() ? rule.id.trim() : `rule-${index + 1}`,
    title: typeof rule.title === 'string' ? rule.title : '',
    statement: typeof rule.statement === 'string' ? rule.statement : '',
    kind: (rule.kind ?? 'other') as RuleKind,
    evidence: (rule.evidence ?? [])
      .filter(
        (point): point is RuleEvidence =>
          typeof point?.file === 'string' &&
          point.file.trim().length > 0 &&
          Number.isFinite(point?.line) &&
          Number(point.line) > 0,
      )
      .map((point) => ({
        file: point.file.trim(),
        line: Math.trunc(Number(point.line)),
        quote: typeof point.quote === 'string' ? point.quote : undefined,
      })),
  }))
}

/** What a caller wants to store. */
export interface SaveProfileInput {
  projectId: string
  method: string
  path: string
  operationId?: string
  title?: string
  summary?: string
  product?: string
  tags?: string[]
  status?: ProfileStatus
  rules?: BusinessRule[]
  chain?: ChainStep[]
  candidates?: DecisionCandidate[]
  dependencies?: string[]
  dataContract?: Record<string, unknown>
  coverage?: CoverageState
  sourceRefs?: SourceRef[]
  /** What kind of boundary this entry is. */
  entryKind?: EntryKind
  /** Where the entry came from. */
  entrySource?: EntrySource
  /** A locked entry is never overwritten by the tool. */
  locked?: boolean
  /** Where the door is in the code. */
  entryFile?: string
  /** The line the door starts at. */
  entryLine?: number
  /** The name of the definition behind the door. */
  entrySymbol?: string
  /**
   * The lane the door works in — who is answerable for it.
   *
   * A business fact: it names the team, the service or the component that
   * owns the door. It is written down, never worked out. When it is empty
   * the chain view falls back to the module the code lives in, and says so.
   */
  lane?: string
}

/** Filters accepted by {@link KnowledgeStore.queryProfiles}. */
export interface ProfileQuery {
  /** Free text over title, summary, product, tags and rules. */
  query?: string
  projectId?: string
  method?: string
  path?: string
  product?: string
  tag?: string
  status?: ProfileStatus
  limit?: number
}

/** The result of a store query. */
export interface ProfileQueryResult {
  profiles: ProductEntrySummary[]
  total: number
}

/** One audit entry. */
export interface AuditEntry {
  id: number
  profileId: string | null
  action: string
  actor: string
  reason: string | null
  detail: string | null
  createdAt: number
}

/** Counters shown by the sidebar and the `state` route. */
export interface GraphStats {
  projects: number
  profiles: number
  confirmed: number
  rules: number
}

/**
 * One glossary entry: a word from the business, pointed at a node of the
 * graph.
 *
 * This is the layer that makes the graph usable by the people who wrote the
 * requirement: they say "授信", not "POST /api/v1/credit/apply".
 */
export interface AliasEntry {
  id: number
  /** The project the alias belongs to. Empty means it applies everywhere. */
  projectId: string
  /** The word as it was written. */
  term: string
  /** The word in the form used for lookups. */
  normalized: string
  /** The kind of node the word points at. */
  targetKind: string
  /** The id of the node the word points at. */
  targetId: string
  /** The label of the node, kept for display. */
  label: string
  /** Why this word points there. */
  note: string
  createdAt: number
}

/** What a caller wants to store as a glossary entry. */
export interface SaveAliasInput {
  /** The project the alias belongs to. Empty means it applies everywhere. */
  projectId?: string
  /** The word, written the way the business writes it. */
  term: string
  /** The kind of node the word points at. */
  targetKind: string
  /** The id of the node the word points at. */
  targetId: string
  /** The label of the node, kept for display. */
  label?: string
  /** Why this word points there. */
  note?: string
}

/** What a caller wants to store as a review decision. */
export interface SaveReviewInput {
  /** The project the review belongs to. */
  projectId: string
  /** The entry the decision point belongs to. */
  method?: string
  /** Route path of the entry. */
  path?: string
  /** Repository-relative path of the decision point. */
  file: string
  /** 1-based line of the decision point. */
  line: number
  /** What the reviewer decided. */
  verdict: ReviewVerdict
  /** The rule that was written, when the verdict is `confirmed`. */
  title?: string
  /** Why the point was dismissed, or what the rule says. */
  reason?: string
  /** Who did the review. */
  actor?: string
}

/** How to look reviews up. */
export interface ReviewQuery {
  /** Restrict to one project. */
  projectId?: string
  /** Restrict to one entry. */
  method?: string
  /** Restrict to one entry. */
  path?: string
  /** Restrict to one file. */
  file?: string
  /** Restrict to one verdict. */
  verdict?: ReviewVerdict
}

interface AliasRow {
  id: number
  project_id: string
  term: string
  normalized: string
  target_kind: string
  target_id: string
  label: string
  note: string
  created_at: number
}

/**
 * Bring a word into the form used for lookups.
 *
 * Case and spacing are the only things that change: punctuation is kept,
 * because a path like `POST /api/alerts` and a Chinese term both have to
 * survive unchanged.
 */
export function normalizeTerm(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

function toAlias(row: AliasRow): AliasEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    term: row.term,
    normalized: row.normalized,
    targetKind: row.target_kind,
    targetId: row.target_id,
    label: row.label,
    note: row.note,
    createdAt: row.created_at,
  }
}

interface ReviewRow {
  id: string
  project_id: string
  method: string
  path: string
  file: string
  line: number
  verdict: string
  title: string
  reason: string
  actor: string
  created_at: number
  updated_at: number
}

function toReview(row: ReviewRow): ReviewRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    method: row.method,
    path: row.path,
    file: row.file,
    line: row.line,
    verdict: row.verdict === 'confirmed' ? 'confirmed' : 'dismissed',
    title: row.title,
    reason: row.reason,
    actor: row.actor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** What to write into {@link KnowledgeStore.saveProposal}. */
export interface SaveProposalInput {
  /** The project the proposal belongs to. */
  projectId: string
  /** What the proposal asks for. */
  kind?: ProposalKind
  /** The entry of the first chain that hands the result over. */
  from: ProposalEntry
  /** The entry of the second chain that picks the result up. */
  to: ProposalEntry
  /** One sentence: why the two chains should be joined. */
  reason?: string
  /** What the two stand on the way to each other: a table, a file, a topic. */
  via?: string
  /** How the two talk to each other: rpc, mq, http, a table, a file. */
  channel?: string
  /** What happens when the call does not come back. */
  retry?: string
  /** Where the relation was seen, as `file:line`. */
  evidence?: string[]
  /** Who wrote the proposal. */
  actor?: string
}

/** How to look proposals up. */
export interface ProposalQuery {
  /** Restrict to one project. */
  projectId?: string
  /** Restrict to one status; `all` asks for every one of them. */
  status?: ProposalStatus | 'all'
  /** Restrict to the proposals that touch one chain. */
  product?: string
}

/** A business chain that somebody wrote down. */
export interface ChainRecord {
  id: string
  projectId: string
  /** The name of the chain; the same name the doors carry. */
  name: string
  /** What the chain is called, in the language of the business. */
  title: string
  /** One or two sentences about the chain. */
  summary: string
  createdAt: number
  updatedAt: number
}

/** One door of a chain, and where it stands. */
export interface ChainStepRecord {
  chainId: string
  entryId: string
  /** Where the door stands in the chain, counting from one. */
  position: number
}

/** What to write into {@link KnowledgeStore.saveChain}. */
export interface SaveChainInput {
  projectId: string
  /** The name of the chain. */
  name: string
  /** What the chain is called, in the language of the business. */
  title?: string
  /** One or two sentences about the chain. */
  summary?: string
}

interface ChainRow {
  id: string
  project_id: string
  name: string
  title: string
  summary: string
  created_at: number
  updated_at: number
}

function toChain(row: ChainRow): ChainRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    title: row.title ?? '',
    summary: row.summary ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface ProposalRow {
  id: string
  project_id: string
  kind: string
  from_method: string
  from_path: string
  from_product: string
  to_method: string
  to_path: string
  to_product: string
  reason: string
  via: string
  channel: string
  retry: string
  evidence: string
  status: string
  actor: string
  created_at: number
  decided_at: number | null
}
function toProposal(row: ProposalRow): ChainLinkProposal {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: (row.kind as ProposalKind) ?? 'chain_link',
    from: {
      method: row.from_method,
      path: row.from_path,
      product: row.from_product,
    },
    to: {
      method: row.to_method,
      path: row.to_path,
      product: row.to_product,
    },
    reason: row.reason,
    via: row.via ?? '',
    channel: row.channel ?? '',
    retry: row.retry ?? '',
    evidence: parseJson<string[]>(row.evidence, []),
    status: (row.status as ProposalStatus) ?? 'pending',
    createdAt: new Date(row.created_at).toISOString(),
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    actor: row.actor,
  }
}


interface ProfileRow {
  id: string
  project_id: string
  method: string
  path: string
  operation_id: string
  title: string
  summary: string
  product: string
  tags: string
  status: string
  rules: string
  chain: string
  candidates: string
  dependencies: string
  data_contract: string
  coverage: string
  source_refs: string
  created_at: number
  updated_at: number
  confirmed_at: number | null
  entry_kind: string
  entry_source: string
  locked: number
  entry_file: string | null
  entry_line: number | null
  entry_symbol: string | null
  lane: string
  project_name?: string
}

const DEFAULT_COVERAGE: CoverageState = { state: 'untested', rules: {} }

/** Read the entry kind of a row, falling back to the HTTP default. */
function asEntryKind(value: string): EntryKind {
  return ENTRY_KINDS.includes(value as EntryKind) ? (value as EntryKind) : 'http'
}

/** Read the entry source of a row, falling back to the route index. */
function asEntrySource(value: string): EntrySource {
  return value === 'rule' || value === 'human' ? value : 'codegraph'
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string' || raw === '') return fallback
  try {
    const value = JSON.parse(raw)
    return value === null || value === undefined ? fallback : (value as T)
  } catch {
    return fallback
  }
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

/**
 * The knowledge base.
 */
export class KnowledgeStore {
  constructor(private readonly db: DatabaseSync) {}

  /**
   * Register (or refresh) a project.
   */
  upsertProject(input: {
    rootPath: string
    name?: string
    framework?: string
    routeCount?: number
  }): ProjectInfo {
    const now = Date.now()
    const id = projectId(input.rootPath)
    const existing = this.db
      .prepare('SELECT id, name FROM projects WHERE root_path = ?')
      .get(input.rootPath) as { id?: string; name?: string } | undefined
    // A project keeps the name it was first given; only an explicit name
    // replaces it. The directory name is the last resort, because the
    // generated id would put a hash where a human name belongs. A name that
    // is the id itself is treated as "never named" and is repaired.
    const kept = existing?.name && existing.name !== id ? existing.name : undefined
    const name = input.name ?? kept ?? basename(input.rootPath)
    const existingId = existing?.id
    if (existingId) {
      this.db
        .prepare(
          `UPDATE projects
              SET name = ?, framework = ?, route_count = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          name,
          input.framework ?? '',
          input.routeCount ?? 0,
          now,
          existingId,
        )
      return this.getProject(existingId)!
    }
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, framework, route_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        input.rootPath,
        input.framework ?? '',
        input.routeCount ?? 0,
        now,
        now,
      )
    return this.getProject(id)!
  }

  /** One project by id. */
  getProject(id: string): ProjectInfo | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as
      | {
          id: string
          name: string
          root_path: string
          framework: string
          route_count: number
          updated_at: number
        }
      | undefined
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      framework: row.framework,
      routeCount: row.route_count,
      updatedAt: row.updated_at,
    }
  }

  /** One project by its root path. */
  getProjectByPath(rootPath: string): ProjectInfo | null {
    const row = this.db
      .prepare('SELECT id FROM projects WHERE root_path = ?')
      .get(rootPath) as { id?: string } | undefined
    return row?.id ? this.getProject(row.id) : null
  }

  /** Every registered project, newest first. */
  listProjects(): ProjectInfo[] {
    const rows = this.db
      .prepare('SELECT id FROM projects ORDER BY updated_at DESC')
      .all() as { id: string }[]
    return rows.map((row) => this.getProject(row.id)).filter((p): p is ProjectInfo => !!p)
  }

  /**
   * Store a profile.
   *
   * The profile is keyed by (project, method, path): re-saving the same route
   * updates the existing profile instead of piling up duplicates.
   */
  saveProfile(
    input: SaveProfileInput,
    options: { overwrite?: boolean } = {},
  ): ProductEntry {
    const now = Date.now()
    const existing = this.db
      .prepare(
        `SELECT id, created_at, status, confirmed_at, locked, title, summary, product, rules,
                entry_kind, entry_source, entry_file, entry_line, entry_symbol, lane
           FROM api_profiles
          WHERE project_id = ? AND method = ? AND path = ?`,
      )
      .get(input.projectId, input.method, input.path) as
      | {
          id: string
          created_at: number
          status: string
          confirmed_at: number | null
          locked: number
          title: string
          summary: string
          product: string
          rules: string
          entry_kind: string
          entry_source: string
          entry_file: string | null
          entry_line: number | null
          entry_symbol: string | null
          lane: string
        }
      | undefined

    const id = existing?.id ?? randomUUID()
    const createdAt = existing?.created_at ?? now
    const status: ProfileStatus = input.status ?? (existing?.status as ProfileStatus) ?? 'draft'
    const confirmedAt =
      status === 'confirmed' ? (existing?.confirmed_at ?? now) : existing?.confirmed_at ?? null

    // A locked entry keeps what a person wrote about the business. The code
    // facts around it — the call chain, the branches — are still refreshed:
    // they are what the code says today, not what somebody said about it.
    const locked = existing?.locked === 1 && options.overwrite !== true

    const rules = locked ? parseJson<BusinessRule[]>(existing?.rules ?? '[]', []) : normalizeRules(input.rules ?? [])
    const chain = input.chain ?? []
    const candidates = input.candidates ?? []
    const dependencies = input.dependencies ?? []
    const dataContract = input.dataContract ?? {}
    const coverage = input.coverage ?? DEFAULT_COVERAGE
    const sourceRefs = input.sourceRefs ?? []
    const tags = input.tags ?? []
    // What kind of door this is, is a fact about the code — unless a person
    // put the door in by hand, in which case their word about it stands.
    const byHand = asEntrySource(existing?.entry_source ?? 'codegraph') === 'human'
    const entryKind =
      locked && byHand ? asEntryKind(existing?.entry_kind ?? 'http') : (input.entryKind ?? 'http')
    const entrySource = locked && byHand
      ? asEntrySource(existing?.entry_source ?? 'codegraph')
      : (input.entrySource ?? 'codegraph')
    const isLocked = input.locked ?? existing?.locked === 1
    const entryFile = input.entryFile ?? existing?.entry_file ?? null
    const entryLine = input.entryLine ?? existing?.entry_line ?? null
    const entrySymbol = input.entrySymbol ?? existing?.entry_symbol ?? null
    // The lane is a business fact about who answers for the door. A locked
    // entry keeps it, and a person may always set it.
    const lane = (input.lane ?? existing?.lane ?? '').trim()

    this.db
      .prepare(
        `INSERT INTO api_profiles (
           id, project_id, method, path, operation_id, title, summary, product,
           tags, status, rules, chain, candidates, dependencies, data_contract,
           coverage, source_refs, created_at, updated_at, confirmed_at,
           entry_kind, entry_source, locked, entry_file, entry_line, entry_symbol, lane
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, method, path) DO UPDATE SET
           operation_id = excluded.operation_id,
           title = excluded.title,
           summary = excluded.summary,
           product = excluded.product,
           tags = excluded.tags,
           status = excluded.status,
           rules = excluded.rules,
           chain = excluded.chain,
           candidates = excluded.candidates,
           dependencies = excluded.dependencies,
           data_contract = excluded.data_contract,
           coverage = excluded.coverage,
           source_refs = excluded.source_refs,
           updated_at = excluded.updated_at,
           confirmed_at = excluded.confirmed_at,
           entry_kind = excluded.entry_kind,
           entry_source = excluded.entry_source,
           locked = excluded.locked,
           entry_file = excluded.entry_file,
           entry_line = excluded.entry_line,
           entry_symbol = excluded.entry_symbol,
           lane = excluded.lane`,
      )
      .run(
        id,
        input.projectId,
        input.method,
        input.path,
        input.operationId ?? '',
        locked ? (existing?.title ?? '') : (input.title ?? ''),
        locked ? (existing?.summary ?? '') : (input.summary ?? ''),
        locked ? (existing?.product ?? '') : (input.product ?? ''),
        JSON.stringify(tags),
        status,
        JSON.stringify(rules),
        JSON.stringify(chain),
        JSON.stringify(candidates),
        JSON.stringify(dependencies),
        JSON.stringify(dataContract),
        JSON.stringify(coverage),
        JSON.stringify(sourceRefs),
        createdAt,
        now,
        confirmedAt,
        entryKind,
        entrySource,
        isLocked ? 1 : 0,
        entryFile,
        entryLine,
        entrySymbol,
        lane,
      )

    this.syncEvidence(id, rules)
    this.syncSearchIndex(id, { ...input, rules })
    this.recordAudit(id, status === 'confirmed' ? 'confirm' : 'save', 'user', null, {
      method: input.method,
      path: input.path,
      ruleCount: rules.length,
    })

    return this.getProfile(id)!
  }

  /** One profile by id. */
  getProfile(id: string): ProductEntry | null {
    const row = this.db
      .prepare(
        `SELECT p.*, pr.name AS project_name
           FROM api_profiles p
           JOIN projects pr ON pr.id = p.project_id
          WHERE p.id = ?`,
      )
      .get(id) as ProfileRow | undefined
    return row ? this.toProfile(row) : null
  }

  /** One profile by project, method and path. */
  getProfileByRoute(
    projectId: string,
    method: string,
    path: string,
  ): ProductEntry | null {
    const row = this.db
      .prepare(
        `SELECT p.*, pr.name AS project_name
           FROM api_profiles p
           JOIN projects pr ON pr.id = p.project_id
          WHERE p.project_id = ? AND p.method = ? AND p.path = ?`,
      )
      .get(projectId, method, path) as ProfileRow | undefined
    return row ? this.toProfile(row) : null
  }

  /**
   * Every profile of one project, whole (rules and chain included).
   *
   * {@link queryProfiles} answers "what did I write about X" and returns
   * summaries; this one answers "what do I know about this project" and
   * returns the full entries, which is what the coverage map is built from.
   */
  listProfiles(projectId?: string, limit = 2000): ProductEntry[] {
    const capped = Math.max(1, Math.min(limit, 2000))
    const rows = (
      projectId
        ? this.db
            .prepare(
              `SELECT p.*, pr.name AS project_name
                 FROM api_profiles p
                 JOIN projects pr ON pr.id = p.project_id
                WHERE p.project_id = ?
                ORDER BY p.method, p.path
                LIMIT ?`,
            )
            .all(projectId, capped)
        : this.db
            .prepare(
              `SELECT p.*, pr.name AS project_name
                 FROM api_profiles p
                 JOIN projects pr ON pr.id = p.project_id
                ORDER BY p.method, p.path
                LIMIT ?`,
            )
            .all(capped)
    ) as unknown as ProfileRow[]
    return rows.map((row) => this.toProfile(row))
  }

  /** Remove a profile and everything that hangs off it. */
  deleteProfile(id: string): boolean {
    const info = this.db.prepare('DELETE FROM api_profiles WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM api_profiles_fts WHERE profile_id = ?').run(id)
    return info.changes > 0
  }

  /**
   * Drop the parts of the knowledge that can be read again from the code.
   *
   * The call chains and the decision points are found in the source; the
   * rules, the reviews and the relations between the entries were written by
   * somebody and are kept.
   *
   * @returns how many entries were touched.
   */
  clearAnalysis(projectId: string): number {
    const profiles = this.listProfiles(projectId, 2000)
    const update = this.db.prepare(
      `UPDATE api_profiles
          SET chain = '[]', candidates = '[]', coverage = '{}', updated_at = ?
        WHERE project_id = ?`,
    )
    const now = Date.now()
    for (const profile of profiles) update.run(now, projectId)
    return profiles.length
  }

  /**
   * Forget one project: the registration and everything written about it.
   *
   * The rows that belong to the project are removed with it — the profiles,
   * the reviews, the proposals and the evidence — because the foreign keys
   * declare the cascade. The glossary carries the project id without a
   * foreign key, so its rows are cleared here.
   *
   * The CodeGraph index of the repository is not touched: it belongs to the
   * repository, not to this tool.
   */
  deleteProject(id: string): boolean {
    // The search index is kept in step by hand, so its rows go first: once
    // the profiles are gone there is nothing to select them by.
    this.db
      .prepare(
        'DELETE FROM api_profiles_fts WHERE profile_id IN (SELECT id FROM api_profiles WHERE project_id = ?)',
      )
      .run(id)
    const info = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM aliases WHERE project_id = ?').run(id)
    return info.changes > 0
  }

  /**
   * Search the knowledge base.
   *
   * A free-text query goes through FTS5; without one, the rows are filtered
   * in SQL. The FTS index is only consulted for queries of at least three
   * characters, because the trigram tokenizer cannot answer shorter ones.
   */
  queryProfiles(query: ProfileQuery = {}): ProfileQueryResult {
    const limit = Math.max(1, Math.min(query.limit ?? 50, 2000))
    const clauses: string[] = []
    const params: SQLInputValue[] = []

    if (query.projectId) {
      clauses.push('p.project_id = ?')
      params.push(query.projectId)
    }
    if (query.method) {
      clauses.push('p.method = ?')
      params.push(query.method.toUpperCase())
    }
    if (query.path) {
      clauses.push('p.path LIKE ?')
      params.push(`${query.path}%`)
    }
    if (query.product) {
      clauses.push('p.product = ?')
      params.push(query.product)
    }
    if (query.tag) {
      clauses.push('p.tags LIKE ?')
      params.push(`%"${query.tag}"%`)
    }
    if (query.status) {
      clauses.push('p.status = ?')
      params.push(query.status)
    }

    const text = (query.query ?? '').trim()
    let ids: string[] | null = null
    if (text.length >= 3) {
      ids = this.searchIds(text)
      if (ids.length === 0) {
        return { profiles: [], total: 0 }
      }
    }

    if (ids) {
      clauses.push(`p.id IN (${ids.map(() => '?').join(', ')})`)
      params.push(...ids)
    } else if (text) {
      // Short query: fall back to a LIKE scan.
      clauses.push(
        '(p.title LIKE ? OR p.summary LIKE ? OR p.product LIKE ? OR p.tags LIKE ? OR p.rules LIKE ? OR p.operation_id LIKE ?)',
      )
      const like = `%${text}%`
      params.push(like, like, like, like, like, like)
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM api_profiles p ${where}`)
      .get(...params) as { count: number }
    const rows = this.db
      .prepare(
        `SELECT p.*, pr.name AS project_name
           FROM api_profiles p
           JOIN projects pr ON pr.id = p.project_id
           ${where}
          ORDER BY p.updated_at DESC
          LIMIT ?`,
      )
      .all(...params, limit) as unknown as ProfileRow[]

    return {
      profiles: rows.map((row) => this.toSummary(row)),
      total: totalRow.count,
    }
  }

  /** Counters for the sidebar and the `state` route. */
  stats(): GraphStats {
    const projects = (
      this.db.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number }
    ).count
    const profiles = (
      this.db.prepare('SELECT COUNT(*) AS count FROM api_profiles').get() as { count: number }
    ).count
    const confirmed = (
      this.db
        .prepare("SELECT COUNT(*) AS count FROM api_profiles WHERE status = 'confirmed'")
        .get() as { count: number }
    ).count
    const rules = (
      this.db.prepare('SELECT COUNT(*) AS count FROM api_evidence').get() as { count: number }
    ).count
    return { projects, profiles, confirmed, rules }
  }

  /** Audit entries of one profile, newest first. */
  listAudit(profileId: string, limit = 20): AuditEntry[] {    const rows = this.db
      .prepare('SELECT * FROM audit WHERE profile_id = ? ORDER BY id DESC LIMIT ?')
      .all(profileId, limit) as {
      id: number
      profile_id: string | null
      action: string
      actor: string
      reason: string | null
      detail: string | null
      created_at: number
    }[]
    return rows.map((row) => ({
      id: row.id,
      profileId: row.profile_id,
      action: row.action,
      actor: row.actor,
      reason: row.reason,
      detail: row.detail,
      createdAt: row.created_at,
    }))
  }

  /**
   * Add a glossary entry: a business word pointed at a node of the graph.
   *
   * The same word may point at several nodes (one per route, for instance),
   * so the unique key is (project, word, target) and saving the same pair
   * twice updates the note instead of piling up rows.
   */
  saveAlias(input: SaveAliasInput): AliasEntry {
    const term = input.term.trim()
    if (!term) throw new Error('an alias needs a term')
    const normalized = normalizeTerm(term)
    const now = Date.now()
    const projectId = input.projectId ?? ''

    this.db
      .prepare(
        `INSERT INTO aliases
           (project_id, term, normalized, target_kind, target_id, label, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, normalized, target_id) DO UPDATE SET
           term = excluded.term,
           label = excluded.label,
           note = excluded.note`,
      )
      .run(
        projectId,
        term,
        normalized,
        input.targetKind,
        input.targetId,
        input.label ?? '',
        input.note ?? '',
        now,
      )

    const row = this.db
      .prepare(
        `SELECT * FROM aliases
          WHERE project_id = ? AND normalized = ? AND target_id = ?`,
      )
      .get(projectId, normalized, input.targetId) as AliasRow | undefined
    if (!row) throw new Error('the alias was written but cannot be read back')
    return toAlias(row)
  }

  /** Every glossary entry of a project, or of all projects. */
  listAliases(projectId?: string): AliasEntry[] {
    const rows = (
      projectId
        ? this.db
            .prepare('SELECT * FROM aliases WHERE project_id = ? ORDER BY normalized')
            .all(projectId)
        : this.db.prepare('SELECT * FROM aliases ORDER BY normalized').all()
    ) as unknown as AliasRow[]
    return rows.map(toAlias)
  }

  /** The glossary entries that answer one normalized word. */
  findAliases(normalized: string, projectId?: string): AliasEntry[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              'SELECT * FROM aliases WHERE normalized = ? AND project_id = ? ORDER BY target_id',
            )
            .all(normalized, projectId)
        : this.db
            .prepare('SELECT * FROM aliases WHERE normalized = ? ORDER BY target_id')
            .all(normalized)
    ) as unknown as AliasRow[]
    return rows.map(toAlias)
  }

  /** Remove one glossary entry. */
  deleteAlias(id: number): boolean {
    const info = this.db.prepare('DELETE FROM aliases WHERE id = ?').run(id)
    return info.changes > 0
  }

  /**
   * Record what a reviewer decided about one decision point.
   *
   * The unique key is (project, entry, file, line): reviewing the same point
   * twice updates the verdict instead of piling up rows, so a point that was
   * dismissed and later turned out to be a rule keeps one history.
   */
  saveReview(input: SaveReviewInput): ReviewRecord {
    const file = input.file.trim()
    if (!file) throw new Error('a review needs the file of the decision point')
    const now = Date.now()
    const method = (input.method ?? '').trim().toUpperCase()
    const path = (input.path ?? '').trim()

    const existing = this.db
      .prepare(
        `SELECT id, created_at FROM api_reviews
          WHERE project_id = ? AND method = ? AND path = ? AND file = ? AND line = ?`,
      )
      .get(input.projectId, method, path, file, input.line) as
      | { id: string; created_at: number }
      | undefined

    const id = existing?.id ?? randomUUID()
    const createdAt = existing?.created_at ?? now

    this.db
      .prepare(
        `INSERT INTO api_reviews (
           id, project_id, method, path, file, line, verdict, title, reason,
           actor, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, method, path, file, line) DO UPDATE SET
           verdict = excluded.verdict,
           title = excluded.title,
           reason = excluded.reason,
           actor = excluded.actor,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.projectId,
        method,
        path,
        file,
        input.line,
        input.verdict,
        input.title ?? '',
        input.reason ?? '',
        input.actor ?? 'user',
        createdAt,
        now,
      )

    const row = this.db.prepare('SELECT * FROM api_reviews WHERE id = ?').get(id) as
      | ReviewRow
      | undefined
    if (!row) throw new Error('the review was written but cannot be read back')
    return toReview(row)
  }

  /** Every review, optionally narrowed to one project, entry, file or verdict. */
  listReviews(query: ReviewQuery = {}): ReviewRecord[] {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (query.projectId) {
      clauses.push('project_id = ?')
      params.push(query.projectId)
    }
    if (query.method) {
      clauses.push('method = ?')
      params.push(query.method.toUpperCase())
    }
    if (query.path) {
      clauses.push('path = ?')
      params.push(query.path)
    }
    if (query.file) {
      clauses.push('file = ?')
      params.push(query.file)
    }
    if (query.verdict) {
      clauses.push('verdict = ?')
      params.push(query.verdict)
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM api_reviews${where} ORDER BY method, path, file, line`)
      .all(...params) as unknown as ReviewRow[]
    return rows.map(toReview)
  }

  /** Forget one review, so the point can be looked at again. */
  deleteReview(input: {
    projectId: string
    method?: string
    path?: string
    file: string
    line: number
  }): boolean {
    const info = this.db
      .prepare(
        `DELETE FROM api_reviews
          WHERE project_id = ? AND method = ? AND path = ? AND file = ? AND line = ?`,
      )
      .run(
        input.projectId,
        (input.method ?? '').trim().toUpperCase(),
        (input.path ?? '').trim(),
        input.file.trim(),
        input.line,
      )
    return info.changes > 0
  }

  /**
   * Store a proposal: a request to join two chains.
   *
   * The unique key is (project, from entry, to entry): asking twice for the
   * same relation updates the request instead of piling up rows. A proposal
   * that was already decided keeps its decision — asking again does not throw
   * it open again.
   */
  saveProposal(input: SaveProposalInput): ChainLinkProposal {
    const now = Date.now()
    const fromMethod = (input.from?.method ?? '').trim().toUpperCase()
    const fromPath = (input.from?.path ?? '').trim()
    const toMethod = (input.to?.method ?? '').trim().toUpperCase()
    const toPath = (input.to?.path ?? '').trim()
    if (!fromMethod || !fromPath) throw new Error('a proposal needs the entry it starts at')
    if (!toMethod || !toPath) throw new Error('a proposal needs the entry it ends at')

    const existing = this.db
      .prepare(
        `SELECT id, created_at, status FROM api_proposals
          WHERE project_id = ? AND from_method = ? AND from_path = ? AND to_method = ? AND to_path = ?`,
      )
      .get(input.projectId, fromMethod, fromPath, toMethod, toPath) as
      | { id: string; created_at: number; status: string }
      | undefined

    const id = existing?.id ?? randomUUID()
    const createdAt = existing?.created_at ?? now
    const status = existing?.status === 'rejected' ? 'pending' : (existing?.status ?? 'pending')

    this.db
      .prepare(
        `INSERT INTO api_proposals (
           id, project_id, kind, from_method, from_path, from_product,
           to_method, to_path, to_product, reason, via, channel, retry,
           evidence, status, actor, created_at, decided_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, from_method, from_path, to_method, to_path)
         DO UPDATE SET
           from_product = excluded.from_product,
           to_product = excluded.to_product,
           reason = excluded.reason,
           via = excluded.via,
           channel = excluded.channel,
           retry = excluded.retry,
           evidence = excluded.evidence,
           status = excluded.status,
           actor = excluded.actor,
           decided_at = excluded.decided_at`,
      )
      .run(
        id,
        input.projectId,
        input.kind ?? 'chain_link',
        fromMethod,
        fromPath,
        (input.from?.product ?? '').trim(),
        toMethod,
        toPath,
        (input.to?.product ?? '').trim(),
        input.reason ?? '',
        input.via ?? '',
        input.channel ?? '',
        input.retry ?? '',
        JSON.stringify(input.evidence ?? []),
        status,
        input.actor ?? '',
        createdAt,
        status === 'pending' ? null : now,
      )

    const row = this.db.prepare('SELECT * FROM api_proposals WHERE id = ?').get(id) as
      | ProposalRow
      | undefined
    if (!row) throw new Error('the proposal was written but cannot be read back')
    return toProposal(row)
  }

  /** Every proposal, optionally narrowed to a project, a status or a chain. */
  listProposals(query: ProposalQuery = {}): ChainLinkProposal[] {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (query.projectId) {
      clauses.push('project_id = ?')
      params.push(query.projectId)
    }
    if (query.status && query.status !== 'all') {
      clauses.push('status = ?')
      params.push(query.status)
    }
    if (query.product) {
      clauses.push('(from_product = ? OR to_product = ?)')
      params.push(query.product)
      params.push(query.product)
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(
        `SELECT * FROM api_proposals${where}
          ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                   created_at DESC`,
      )
      .all(...params) as unknown as ProposalRow[]
    return rows.map(toProposal)
  }

  /** One proposal by id. */
  getProposal(id: string): ChainLinkProposal | null {
    const row = this.db.prepare('SELECT * FROM api_proposals WHERE id = ?').get(id) as
      | ProposalRow
      | undefined
    return row ? toProposal(row) : null
  }

  /**
   * Decide one proposal.
   *
   * An approved proposal is a fact the chains are built from; a rejected one
   * is remembered, so the same pair is not proposed again. A proposal that was
   * already decided is not decided twice — the first decision stands.
   */
  decideProposal(id: string, status: 'approved' | 'rejected'): ChainLinkProposal | null {
    const current = this.getProposal(id)
    if (!current) return null
    if (current.status !== 'pending') return current
    this.db
      .prepare('UPDATE api_proposals SET status = ?, decided_at = ? WHERE id = ?')
      .run(status, Date.now(), id)
    return this.getProposal(id)
  }

  /** Remove one proposal. */
  deleteProposal(id: string): boolean {
    const info = this.db.prepare('DELETE FROM api_proposals WHERE id = ?').run(id)
    return info.changes > 0
  }

  /**
   * Write down a business chain.
   *
   * The chain is a name, a title and an order of doors. Writing it down is
   * what makes the order somebody's decision instead of the tool's guess.
   */
  saveChain(input: SaveChainInput): ChainRecord {
    const name = input.name.trim()
    if (!name) throw new Error('a chain needs a name')
    const now = Date.now()
    const existing = this.getChain(input.projectId, name)
    const id = existing?.id ?? randomUUID()
    const title = input.title ?? existing?.title ?? ''
    const summary = input.summary ?? existing?.summary ?? ''
    this.db
      .prepare(
        `INSERT INTO api_chains (id, project_id, name, title, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, name) DO UPDATE SET
           title = excluded.title,
           summary = excluded.summary,
           updated_at = excluded.updated_at`,
      )
      .run(id, input.projectId, name, title, summary, existing?.createdAt ?? now, now)
    return {
      id,
      projectId: input.projectId,
      name,
      title,
      summary,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
  }

  /** One chain of a project by name. */
  getChain(projectId: string, name: string): ChainRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM api_chains WHERE project_id = ? AND name = ?')
      .get(projectId, name.trim()) as ChainRow | undefined
    return row ? toChain(row) : undefined
  }

  /** Every chain of a project, by name. */
  listChains(projectId: string): ChainRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM api_chains WHERE project_id = ? ORDER BY name')
      .all(projectId) as unknown as ChainRow[]
    return rows.map(toChain)
  }

  /** Remove a chain; the doors it held stay. */
  deleteChain(projectId: string, name: string): boolean {
    const info = this.db
      .prepare('DELETE FROM api_chains WHERE project_id = ? AND name = ?')
      .run(projectId, name.trim())
    return info.changes > 0
  }

  /** The doors of one chain, in the order somebody wrote down. */
  listChainSteps(chainId: string): ChainStepRecord[] {
    const rows = this.db
      .prepare('SELECT chain_id, entry_id, position FROM api_chain_steps WHERE chain_id = ? ORDER BY position')
      .all(chainId) as unknown as { chain_id: string; entry_id: string; position: number }[]
    return rows.map((row) => ({
      chainId: row.chain_id,
      entryId: row.entry_id,
      position: row.position,
    }))
  }

  /** Put the doors of a chain in this order; the doors not named leave the chain. */
  setChainSteps(chainId: string, entryIds: string[]): void {
    const now = Date.now()
    const insert = this.db.prepare(
      `INSERT INTO api_chain_steps (id, chain_id, entry_id, position, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    this.db.prepare('DELETE FROM api_chain_steps WHERE chain_id = ?').run(chainId)
    entryIds.forEach((entryId, index) => {
      insert.run(randomUUID(), chainId, entryId, index + 1, now)
    })
  }

  /** Put one door into a chain, at the end unless a place is named. */
  addChainStep(chainId: string, entryId: string, position?: number): void {
    const steps = this.listChainSteps(chainId).filter((step) => step.entryId !== entryId)
    const at = position ? Math.max(1, Math.min(position, steps.length + 1)) : steps.length + 1
    steps.splice(at - 1, 0, { chainId, entryId, position: at })
    this.setChainSteps(chainId, steps.map((step) => step.entryId))
  }

  /** Take one door out of a chain. */
  removeChainStep(chainId: string, entryId: string): boolean {
    const steps = this.listChainSteps(chainId).filter((step) => step.entryId !== entryId)
    if (steps.length === this.listChainSteps(chainId).length) return false
    this.setChainSteps(chainId, steps.map((step) => step.entryId))
    return true
  }

  /** Store a value the graph has to remember between runs. */
  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO graph_meta (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(key, value, Date.now())
  }

  /** Read one remembered value. */
  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM graph_meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined
    return row?.value ?? null
  }

  private toSummary(row: ProfileRow): ProductEntrySummary {
    const rules = parseJson<BusinessRule[]>(row.rules, [])
    return {
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name ?? '',
      method: row.method,
      path: row.path,
      operationId: row.operation_id || null,
      title: row.title,
      summary: row.summary,
      product: row.product,
      tags: parseJson<string[]>(row.tags, []),
      status: row.status === 'confirmed' ? 'confirmed' : 'draft',
      ruleCount: rules.length,
      updatedAt: row.updated_at,
    }
  }

  private toProfile(row: ProfileRow): ProductEntry {
    return {
      ...this.toSummary(row),
      rules: parseJson<BusinessRule[]>(row.rules, []),
      chain: parseJson<ChainStep[]>(row.chain, []),
      candidates: parseJson<DecisionCandidate[]>(row.candidates, []),
      dependencies: parseJson<string[]>(row.dependencies, []),
      dataContract: parseJson<Record<string, unknown>>(row.data_contract, {}),
      coverage: parseJson<CoverageState>(row.coverage, DEFAULT_COVERAGE),
      sourceRefs: parseJson<SourceRef[]>(row.source_refs, []),
      createdAt: row.created_at,
      confirmedAt: row.confirmed_at,
      entryKind: asEntryKind(row.entry_kind),
      entrySource: asEntrySource(row.entry_source),
      locked: row.locked === 1,
      entryFile: row.entry_file ?? undefined,
      entryLine: row.entry_line ?? undefined,
      entrySymbol: row.entry_symbol ?? undefined,
      lane: row.lane ?? '',
    }
  }

  private searchIds(text: string): string[] {
    try {
      const rows = this.db
        .prepare(
          `SELECT profile_id FROM api_profiles_fts
            WHERE api_profiles_fts MATCH ?
            ORDER BY rank
            LIMIT 500`,
        )
        .all(ftsQuery(text)) as { profile_id: string }[]
      return rows.map((row) => row.profile_id)
    } catch {
      // FTS5 can refuse a malformed query. Fall back to a LIKE scan so the
      // caller still gets an answer.
      const like = `%${text}%`
      const rows = this.db
        .prepare(
          `SELECT id FROM api_profiles
            WHERE title LIKE ? OR summary LIKE ? OR product LIKE ?
               OR tags LIKE ? OR rules LIKE ? OR operation_id LIKE ? OR path LIKE ?`,
        )
        .all(like, like, like, like, like, like, like) as { id: string }[]
      return rows.map((row) => row.id)
    }
  }

  private syncEvidence(profileId: string, rules: BusinessRule[]): void {
    this.db.prepare('DELETE FROM api_evidence WHERE profile_id = ?').run(profileId)
    const insert = this.db.prepare(
      `INSERT INTO api_evidence (profile_id, rule_id, kind, file, line, quote, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    const now = Date.now()
    for (const rule of rules) {
      for (const evidence of rule.evidence ?? []) {
        insert.run(
          profileId,
          rule.id,
          rule.kind,
          evidence.file,
          evidence.line,
          evidence.quote ?? '',
          now,
        )
      }
    }
  }

  private syncSearchIndex(id: string, input: SaveProfileInput): void {
    this.db.prepare('DELETE FROM api_profiles_fts WHERE profile_id = ?').run(id)
    const rules = input.rules ?? []
    const rulesText = rules
      .map((rule) => `${rule.title} ${rule.statement} ${rule.kind}`)
      .join(' ')
    const tags = (input.tags ?? []).join(' ')
    this.db
      .prepare(
        `INSERT INTO api_profiles_fts
           (profile_id, method, path, operation_id, title, summary, product, tags, rules_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.method,
        input.path,
        input.operationId ?? '',
        input.title ?? '',
        input.summary ?? '',
        input.product ?? '',
        tags,
        rulesText,
      )
  }

  private recordAudit(
    profileId: string,
    action: string,
    actor: string,
    reason: string | null,
    detail: unknown,
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit (profile_id, action, actor, reason, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        profileId,
        action,
        actor,
        reason,
        detail === undefined ? null : JSON.stringify(detail),
        Date.now(),
      )
  }
}

/**
 * Turn a user query into an FTS5 MATCH expression.
 *
 * The trigram tokenizer matches on characters, so the query is quoted and the
 * double quotes inside are doubled. Tokens shorter than three characters
 * cannot be matched by a trigram index and are dropped.
 */
export function ftsQuery(text: string): string {
  const cleaned = text.replace(/[^\p{L}\p{N}_.\-/]+/gu, ' ').trim()
  if (!cleaned) return '""'
  const parts = cleaned
    .split(/\s+/)
    .map((part) => part.replace(/"/g, '""'))
    .filter((part) => part.length >= 3)
  if (parts.length === 0) return '""'
  return parts.map((part) => `"${part}"`).join(' OR ')
}

export type { RuleEvidence, RuleKind }
