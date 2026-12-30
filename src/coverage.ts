/**
 * The knowledge coverage map.
 *
 * This is *not* code coverage. Code coverage asks which line ran; the
 * coverage map asks which part of the business a person has explained. It is
 * the map of a handover: what does the next person still not know?
 *
 * Five dimensions are measured:
 *
 *   1. **entry** — has anybody looked at this route at all?
 *   2. **capability** — does the entry have a name in the product's language?
 *   3. **rules** — does the entry carry a written business rule?
 *   4. **decisions** — how many of the places where the code decides
 *      something have been reviewed?
 *   5. **chain** — how many of the relations between boundaries are confirmed facts?
 *
 * The map never guesses. A route that was never analysed is *blank*, not
 * *empty of rules*: the difference matters, because a blank row is an
 * instruction to go and look, while an empty row would say there is nothing
 * there.
 */
import type {
  CoverageDimension,
  CoverageDimensionKey,
  CoverageMap,
  CoverageRow,
  CoverageWarning,
  ChainLinkProposal,
  ProductEntry,
  ProjectInfo,
} from './protocol.js'
import type { ReviewRecord } from './protocol.js'
import type { KnowledgeStore } from './store.js'

/** One route of the repository, as CodeGraph knows it. */
export interface CoverageRoute {
  method: string
  path: string
}

/** Options of {@link buildCoverageMap}. */
export interface CoverageOptions {
  /** Which project to map. Defaults to the only known project. */
  projectId?: string
  /** The routes of the repository, so entries nobody looked at still show up. */
  routes?: CoverageRoute[]
  /** How many rows to return. */
  limit?: number
  /** Include routes that were never analysed. Defaults to true. */
  includeBlank?: boolean
}

/**
 * The gap codes a row can carry.
 *
 * - `not_analysed` — nobody looked at this route.
 * - `no_capability` — the route has no name in the product's language.
 * - `no_rule` — the route was looked at but carries no rule.
 * - `unreviewed_decisions` — the code decides somewhere nobody has judged.
 * - `candidate_links` — a relation of this entry is still waiting for a decision.
 */
export const GAP_CODES = [
  'not_analysed',
  'no_capability',
  'no_rule',
  'unreviewed_decisions',
  'candidate_links',
] as const

/**
 * Build the coverage map of one project.
 */
export function buildCoverageMap(
  store: KnowledgeStore,
  options: CoverageOptions = {},
): CoverageMap {
  const warnings: CoverageWarning[] = []

  const project = pickProject(store, options.projectId)
  if (!project) {
    warnings.push({
      code: 'no-project',
      text: 'no project is registered yet',
    })
    return emptyMap(warnings)
  }

  const profiles = store.listProfiles(project.id, 2000)
  const reviews = store.listReviews({ projectId: project.id })
  const proposals = store.listProposals({ projectId: project.id })

  // A review belongs to one entry: the same file and line can be reached
  // from two routes, and the answer given there for one of them says
  // nothing about the other.
  const reviewsByEntry = new Map<string, Map<string, ReviewRecord>>()
  for (const review of reviews) {
    const key = entryKey(review.method, review.path)
    const points = reviewsByEntry.get(key) ?? new Map<string, ReviewRecord>()
    points.set(pointKey(review.file, review.line), review)
    reviewsByEntry.set(key, points)
  }

  // A relation touches two entries: the one that hands the result over and
  // the one that picks it up.
  const proposalsByEntry = new Map<string, ChainLinkProposal[]>()
  for (const proposal of proposals) {
    if (proposal.status === 'rejected') continue
    for (const side of [proposal.from, proposal.to]) {
      const key = entryKey(side.method, side.path)
      const list = proposalsByEntry.get(key) ?? []
      list.push(proposal)
      proposalsByEntry.set(key, list)
    }
  }

  const profileByEntry = new Map<string, ProductEntry>()
  for (const profile of profiles) {
    profileByEntry.set(entryKey(profile.method, profile.path), profile)
  }

  // Routes that nobody analysed still belong on the map.
  const blankRoutes: CoverageRoute[] = []
  const seen = new Set<string>()
  for (const profile of profiles) {
    seen.add(entryKey(profile.method, profile.path))
  }
  for (const route of options.routes ?? []) {
    const key = entryKey(route.method, route.path)
    if (seen.has(key)) continue
    seen.add(key)
    blankRoutes.push(route)
  }

  const rows: CoverageRow[] = []

  for (const profile of profiles) {
    rows.push(
      buildRow(
        profile,
        reviewsByEntry.get(entryKey(profile.method, profile.path)) ?? new Map(),
        proposalsByEntry.get(entryKey(profile.method, profile.path)) ?? [],
      ),
    )
  }

  if (options.includeBlank !== false) {
    for (const route of blankRoutes) {
      rows.push({
        method: route.method,
        path: route.path,
        title: '',
        state: 'blank',
        rules: 0,
        decisions: { total: 0, confirmed: 0, dismissed: 0, unreviewed: 0 },
        links: { total: 0, confirmed: 0 },
        hasCapability: false,
        gaps: ['not_analysed', 'no_capability', 'no_rule'],
      })
    }
  }

  // The worst-known entries come first: the map is a work list.
  rows.sort((a, b) => rowWeight(b) - rowWeight(a) || a.path.localeCompare(b.path))

  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000))
  const shown = rows.slice(0, limit)
  if (rows.length > shown.length) {
    warnings.push({
      code: 'entries-omitted',
      text: `${rows.length - shown.length} entries were left out of the map; raise the limit to see them`,
      values: { count: rows.length - shown.length, limit },
    })
  }

  const dimensions = buildDimensions(rows)
  const totals = buildTotals(rows)

  if (profiles.length === 0) {
    warnings.push({
      code: 'no-analysed-entry',
      text: 'this project has no analysed entry yet — the map is empty because the knowledge base is',
    })
  }

  return {
    project: { id: project.id, name: project.name, rootPath: project.rootPath },
    generatedAt: Date.now(),
    dimensions,
    rows: shown,
    totals,
    warnings,
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/**
 * Build the row of one entry.
 */
function buildRow(
  profile: ProductEntry,
  entryReviews: Map<string, ReviewRecord>,
  proposals: ChainLinkProposal[],
): CoverageRow {
  const rulePoints = new Set<string>()
  for (const rule of profile.rules) {
    for (const evidence of rule.evidence ?? []) {
      rulePoints.add(pointKey(evidence.file, evidence.line))
    }
  }

  // Every place the entry is known to decide: the candidates the analysis
  // found, the points a rule was read from, and the points somebody judged.
  // A review of a point the analysis never mentioned still counts — that is
  // how an entry gets its knowledge before it was ever analysed.
  const points = new Set<string>()
  for (const candidate of profile.candidates) {
    points.add(pointKey(candidate.file, candidate.line))
  }
  for (const point of rulePoints) points.add(point)
  for (const point of entryReviews.keys()) points.add(point)

  let confirmed = 0
  let dismissed = 0
  let unreviewed = 0

  for (const point of points) {
    const review = entryReviews.get(point)
    if (review?.verdict === 'confirmed' || rulePoints.has(point)) confirmed += 1
    else if (review?.verdict === 'dismissed') dismissed += 1
    else unreviewed += 1
  }

  const hasCapability = Boolean(profile.title?.trim())
  const gaps: string[] = []
  if (!hasCapability) gaps.push('no_capability')
  if (profile.rules.length === 0) gaps.push('no_rule')
  if (unreviewed > 0) gaps.push('unreviewed_decisions')
  if (proposals.some((proposal) => proposal.status === 'pending')) {
    gaps.push('candidate_links')
  }

  return {
    method: profile.method,
    path: profile.path,
    title: profile.title,
    state: profile.status === 'confirmed' ? 'confirmed' : 'draft',
    rules: profile.rules.length,
    decisions: {
      total: points.size,
      confirmed,
      dismissed,
      unreviewed,
    },
    links: {
      total: proposals.length,
      confirmed: proposals.filter((proposal) => proposal.status === 'approved').length,
    },
    hasCapability,
    gaps,
  }
}

/**
 * The five dimensions of the map.
 */
function buildDimensions(rows: CoverageRow[]): CoverageDimension[] {
  const entries = rows.length
  const analysed = rows.filter((row) => row.state !== 'blank').length
  const named = rows.filter((row) => row.hasCapability).length
  const withRules = rows.filter((row) => row.rules > 0).length

  let decisionsTotal = 0
  let decisionsReviewed = 0
  let linksTotal = 0
  let linksConfirmed = 0
  for (const row of rows) {
    decisionsTotal += row.decisions.total
    decisionsReviewed += row.decisions.confirmed + row.decisions.dismissed
    linksTotal += row.links.total
    linksConfirmed += row.links.confirmed
  }

  const dimensions: Array<{
    key: CoverageDimensionKey
    label: string
    hint: string
    covered: number
    total: number
  }> = [
    {
      key: 'entry',
      label: 'Entry',
      hint: 'routes somebody has looked at',
      covered: analysed,
      total: entries,
    },
    {
      key: 'capability',
      label: 'Capability',
      hint: 'routes with a name in the product language',
      covered: named,
      total: entries,
    },
    {
      key: 'rules',
      label: 'Rules',
      hint: 'routes that carry a written business rule',
      covered: withRules,
      total: entries,
    },
    {
      key: 'decisions',
      label: 'Decisions',
      hint: 'places where the code decides, and somebody has judged them',
      covered: decisionsReviewed,
      total: decisionsTotal,
    },
    {
      key: 'chain',
      label: 'Chain',
      hint: 'relations between boundaries that are confirmed facts',
      covered: linksConfirmed,
      total: linksTotal,
    },
  ]

  return dimensions.map((dimension) => ({
    ...dimension,
    ratio: dimension.total > 0 ? dimension.covered / dimension.total : 0,
  }))
}

/**
 * The counters of the whole map.
 */
function buildTotals(rows: CoverageRow[]): CoverageMap['totals'] {
  let rules = 0
  let decisions = 0
  let reviewed = 0
  let dismissed = 0
  let links = 0
  let confirmedLinks = 0
  let confirmedEntries = 0

  for (const row of rows) {
    rules += row.rules
    decisions += row.decisions.total
    reviewed += row.decisions.confirmed + row.decisions.dismissed
    dismissed += row.decisions.dismissed
    links += row.links.total
    confirmedLinks += row.links.confirmed
    if (row.state === 'confirmed') confirmedEntries += 1
  }

  return {
    entries: rows.length,
    confirmedEntries,
    rules,
    decisions,
    reviewedDecisions: reviewed,
    dismissedDecisions: dismissed,
    links,
    confirmedLinks,
  }
}

/**
 * How much a row is missing. Bigger means "look here first".
 */
function rowWeight(row: CoverageRow): number {
  let weight = 0
  if (row.state === 'blank') weight += 100
  if (!row.hasCapability) weight += 30
  if (row.rules === 0) weight += 20
  weight += row.decisions.unreviewed * 2
  weight += row.links.total - row.links.confirmed
  return weight
}

function entryKey(method: string, path: string): string {
  return `${method.trim().toUpperCase()} ${path.trim()}`
}

function pointKey(file: string, line: number): string {
  return `${file.trim()}:${line}`
}

function pickProject(store: KnowledgeStore, projectId?: string): ProjectInfo | null {
  if (projectId) return store.getProject(projectId)
  const projects = store.listProjects()
  return projects[0] ?? null
}

function emptyMap(warnings: CoverageWarning[]): CoverageMap {
  return {
    project: { id: '', name: '', rootPath: '' },
    generatedAt: Date.now(),
    dimensions: [],
    rows: [],
    totals: {
      entries: 0,
      confirmedEntries: 0,
      rules: 0,
      decisions: 0,
      reviewedDecisions: 0,
      dismissedDecisions: 0,
      links: 0,
      confirmedLinks: 0,
    },
    warnings,
  }
}
