/**
 * The queries this tool answers.
 *
 * Three questions, in the order the product asks them:
 *
 *   1. `resolve` — "which part of the product is 授信中心?" The answer is a
 *      set of nodes of the graph, found by exact id, by the glossary, by the
 *      metadata of the product entries, or by a substring.
 *   2. `paths` — "if I change 授信中心, what breaks?" The answer is the rules
 *      that live in the code of that path, the decision points that have to
 *      change, the call chain that carries the change, and — most useful —
 *      the places where the product is still undocumented.
 *   3. `confirm` — "this decision means X, and that is the product rule."
 *      The answer is a rule anchored at `file:line`, which is the thing the
 *      whole graph is built of.
 *
 * Everything here is read-only except {@link confirmTerm}; the graph never
 * rewrites itself.
 */
import { resolve as resolvePath } from 'node:path'

import {
  buildCallChain,
  chainToSteps,
  collectDecisionCandidates,
  resolveRoute,
} from './analysis.js'
import type { DecisionCandidate } from './analysis.js'
import type { CodeGraph } from './codegraph.js'
import type { NodeKind } from './model.js'
import { decisionNodeId, entryNodeId, slugify } from './model.js'
import type {
  BindingEvidence,
  BindingMode,
  BindingSource,
  BindingTarget,
  BusinessRule,
  ChainStep,
  DecisionKind,
  ProductEntry,
  ProfileStatus,
  RuleKind,
  RuntimeBinding,
} from './protocol.js'
import type { KnowledgeStore } from './store.js'
import { normalizeTerm } from './store.js'

/* ------------------------------------------------------------------ */
/* Shared shapes                                                       */
/* ------------------------------------------------------------------ */

/** How a term was matched. */
export type ResolveVia =
  /** The node id itself. */
  | 'id'
  /** A glossary entry. */
  | 'alias'
  /** The metadata of a product entry (title, product, tag, path). */
  | 'metadata'
  /** A route path or method. */
  | 'route'
  /** A symbol or file in the code. */
  | 'code'
  /** A substring of something. */
  | 'text'

/** One thing the term could mean. */
export interface ResolveMatch {
  /** The node of the graph. */
  nodeId: string
  kind: NodeKind
  label: string
  /** How it was found. */
  via: ResolveVia
  /** The text that matched. */
  matched: string
  /** How sure the resolver is, between 0 and 100. */
  score: number
  file?: string
  line?: number
  /** The entry behind the match, when the match belongs to one. */
  entry?: EntryRef
}

/** A product entry, called by its route. */
export interface EntryRef {
  method: string
  path: string
  title: string
  profileId: string
  projectId: string
}

/** The result of {@link resolveTerm}. */
export interface ResolveResult {
  term: string
  normalized: string
  matches: ResolveMatch[]
  /** The distinct entries the term leads to. */
  entries: EntryRef[]
  warnings: string[]
}

/* ------------------------------------------------------------------ */
/* resolve                                                             */
/* ------------------------------------------------------------------ */

/** Options of {@link resolveTerm}. */
export interface ResolveOptions {
  /** Root path of the project. Defaults to the most recently used project. */
  projectRoot?: string
  /** Maximum number of matches to return. */
  limit?: number
  /** Maximum number of entries to look at. */
  scanLimit?: number
}

/**
 * Find what a term means.
 */
export function resolveTerm(
  store: KnowledgeStore,
  term: string,
  options: ResolveOptions = {},
): ResolveResult {
  const normalized = normalizeTerm(term)
  const warnings: string[] = []
  const matches = new Map<string, ResolveMatch>()

  if (!normalized) {
    return { term, normalized, matches: [], entries: [], warnings: ['the term is empty'] }
  }

  const project = pickProject(store, options.projectRoot)
  const profiles = project
    ? loadProfiles(store, project.id, options.scanLimit ?? 500)
    : []

  const keep = (match: ResolveMatch): void => {
    const existing = matches.get(match.nodeId)
    if (!existing || match.score > existing.score) matches.set(match.nodeId, match)
  }

  // 1. The node id itself: `entry:GET /api/alerts` or `decision:app/a.py:12`.
  for (const profile of profiles) {
    const entryId = entryNodeId(profile.method, profile.path)
    if (entryId.toLowerCase() === normalized || `${profile.method} ${profile.path}`.toLowerCase() === normalized) {
      keep({
        nodeId: entryId,
        kind: 'entry',
        label: profile.title || `${profile.method} ${profile.path}`,
        via: 'id',
        matched: term,
        score: 100,
        file: profile.chain[0]?.file,
        line: profile.chain[0]?.line,
        entry: entryRef(profile),
      })
    }
  }

  // 2. The glossary: the words the business uses.
  const aliases = project ? store.findAliases(normalized, project.id) : []
  for (const alias of aliases) {
    const profile = findProfileByNode(profiles, alias.targetId)
    keep({
      nodeId: alias.targetId,
      kind: alias.targetKind as NodeKind,
      label: alias.label || alias.term,
      via: 'alias',
      matched: alias.term,
      score: 92,
      file: profile?.chain[0]?.file,
      line: profile?.chain[0]?.line,
      entry: profile ? entryRef(profile) : undefined,
    })
  }
  if (aliases.length === 0 && project) {
    const loose = store
      .listAliases(project.id)
      .filter((alias) => alias.normalized.includes(normalized) && normalized.length >= 2)
    for (const alias of loose.slice(0, 10)) {
      keep({
        nodeId: alias.targetId,
        kind: alias.targetKind as NodeKind,
        label: alias.label || alias.term,
        via: 'text',
        matched: alias.term,
        score: 40,
      })
    }
  }

  // 3. The metadata of the product entries.
  for (const profile of profiles) {
    const candidates: Array<{ text: string; score: number; matched: string }> = [
      { text: profile.title, score: 84, matched: profile.title },
      { text: profile.product, score: 80, matched: profile.product },
      { text: profile.summary, score: 62, matched: profile.summary },
      { text: profile.operationId ?? '', score: 78, matched: profile.operationId ?? '' },
      { text: profile.tags.join(' '), score: 70, matched: profile.tags.join(' ') },
      { text: profile.path, score: 76, matched: profile.path },
    ]
    for (const tag of profile.tags) {
      candidates.push({ text: tag, score: 74, matched: tag })
    }

    for (const candidate of candidates) {
      const text = candidate.text.trim()
      if (!text) continue
      const lowered = text.toLowerCase()
      if (lowered === normalized) {
        keep({
          nodeId: entryNodeId(profile.method, profile.path),
          kind: 'entry',
          label: profile.title || `${profile.method} ${profile.path}`,
          via: 'metadata',
          matched: candidate.matched,
          score: candidate.score,
          file: profile.chain[0]?.file,
          line: profile.chain[0]?.line,
          entry: entryRef(profile),
        })
        continue
      }
      // A path segment, e.g. "alerts" inside "/api/v1/alerts".
      if (candidate.text === profile.path) {
        const segments = profile.path.split('/').filter(Boolean)
        if (segments.some((segment) => segment.toLowerCase() === normalized)) {
          keep({
            nodeId: entryNodeId(profile.method, profile.path),
            kind: 'entry',
            label: profile.title || `${profile.method} ${profile.path}`,
            via: 'metadata',
            matched: normalized,
            score: 64,
            file: profile.chain[0]?.file,
            line: profile.chain[0]?.line,
            entry: entryRef(profile),
          })
          continue
        }
      }
      if (text.length >= 2 && lowered.includes(normalized)) {
        keep({
          nodeId: entryNodeId(profile.method, profile.path),
          kind: 'entry',
          label: profile.title || `${profile.method} ${profile.path}`,
          via: 'text',
          matched: candidate.matched,
          score: Math.max(35, candidate.score - 35),
          file: profile.chain[0]?.file,
          line: profile.chain[0]?.line,
          entry: entryRef(profile),
        })
      }
    }

    // The rules of the entry are searchable too.
    for (const rule of profile.rules) {
      const ruleId = ruleNodeIdOf(profile, rule.id)
      const fields = [rule.title, rule.statement].map((field) => field.toLowerCase())
      if (fields.some((field) => field === normalized)) {
        keep({
          nodeId: ruleId,
          kind: 'rule',
          label: rule.title,
          via: 'metadata',
          matched: rule.title,
          score: 86,
          entry: entryRef(profile),
        })
      } else if (normalized.length >= 2 && fields.some((field) => field.includes(normalized))) {
        keep({
          nodeId: ruleId,
          kind: 'rule',
          label: rule.title,
          via: 'text',
          matched: rule.title,
          score: 50,
          entry: entryRef(profile),
        })
      }

      // The decisions the rules point at.
      for (const evidence of rule.evidence ?? []) {
        const decisionRef = `${evidence.file}:${evidence.line}`.toLowerCase()
        if (decisionRef === normalized) {
          keep({
            nodeId: decisionNodeId(evidence.file, evidence.line),
            kind: 'decision',
            label: `${evidence.file}:${evidence.line}`,
            via: 'id',
            matched: decisionRef,
            score: 100,
            file: evidence.file,
            line: evidence.line,
            entry: entryRef(profile),
          })
        }
      }
    }

    // The symbols of the chain.
    for (const step of profile.chain) {
      if (step.symbol.toLowerCase() === normalized) {
        keep({
          nodeId: `symbol:${step.file}:${step.symbol}`,
          kind: 'symbol',
          label: step.symbol,
          via: 'code',
          matched: step.symbol,
          score: 88,
          file: step.file,
          line: step.line,
          entry: entryRef(profile),
        })
      }
    }
  }

  const limit = Math.max(1, Math.min(options.limit ?? 20, 200))
  const ordered = [...matches.values()].sort(
    (a, b) => b.score - a.score || a.label.localeCompare(b.label),
  )

  const entries: EntryRef[] = []
  const seenEntries = new Set<string>()
  for (const match of ordered) {
    if (!match.entry) continue
    const key = `${match.entry.method} ${match.entry.path}`
    if (seenEntries.has(key)) continue
    seenEntries.add(key)
    entries.push(match.entry)
  }

  if (ordered.length === 0) {
    warnings.push(
      'nothing matched. The knowledge base may not know this term yet — add a glossary entry, or analyse the route first.',
    )
  }

  return {
    term,
    normalized,
    matches: ordered.slice(0, limit),
    entries,
    warnings,
  }
}

/* ------------------------------------------------------------------ */
/* paths                                                               */
/* ------------------------------------------------------------------ */

/** Options of {@link tracePaths}. */
export interface PathsOptions {
  /** Root path of the project. Defaults to the most recently used project. */
  projectRoot?: string
  /** Read the live code through the CodeGraph index. */
  includeCode?: boolean
  /** How deep the call chain is walked. */
  depth?: number
  /** How many decision candidates are collected per entry. */
  maxCandidates?: number
}

/** A rule that lives in the code of a path. */
export interface AffectedRule {
  ruleId: string
  title: string
  statement: string
  kind: RuleKind
  /** Where the rule is anchored in the code. */
  evidence: { file: string; line: number }[]
  /** Whether the evidence lies inside the call chain of the entry. */
  inPath: boolean
  /** The entry the rule belongs to. */
  entry: { method: string; path: string }
}

/** A place where the code decides something. */
export interface DecisionPoint {
  id: string
  file: string
  line: number
  kind: DecisionKind
  text: string
  condition: string
  importance: number
  /** The rule that already covers this point, when one does. */
  coveredBy: { ruleId: string; title: string } | null
}

/** Something the graph does not know yet. */
export interface KnowledgeGap {
  kind:
    | 'no_entry'
    | 'no_chain'
    | 'no_index'
    | 'no_rule'
    | 'unconfirmed'
    | 'stale_index'
  /** What is missing, in one sentence. */
  message: string
  /** What would close the gap. */
  action: string
}

/** How much work a change on this path looks like. */
export interface Effort {
  /** How many files the path touches. */
  files: number
  /** How many symbols the path touches. */
  symbols: number
  /** How many decision points have no rule yet. */
  uncoveredDecisions: number
  /** How many rules are already written down. */
  knownRules: number
  /** The rough size of the change. */
  level: 'low' | 'medium' | 'high'
}

/** What one entry means for a change. */
export interface EntryImpact {
  method: string
  path: string
  title: string
  profileId: string
  status: ProfileStatus
  /** The rules that live in the code of this path. */
  affectedRules: AffectedRule[]
  /** The decision points a change would have to touch. */
  decisionPoints: DecisionPoint[]
  /** The call chain from the entry. */
  chain: ChainStep[]
  /** What is still unknown. */
  gaps: KnowledgeGap[]
  /** How much work the change looks like. */
  effort: Effort
}

/** The result of {@link tracePaths}. */
export interface PathsResult {
  term: string
  /** The matches the term led to. */
  matches: ResolveMatch[]
  /** One impact per entry. */
  entries: EntryImpact[]
  warnings: string[]
}

/**
 * Trace what a change on a term would touch.
 */
export async function tracePaths(
  store: KnowledgeStore,
  codeGraph: CodeGraph | undefined,
  term: string,
  options: PathsOptions = {},
): Promise<PathsResult> {
  const warnings: string[] = []
  const resolution = resolveTerm(store, term, { projectRoot: options.projectRoot })
  warnings.push(...resolution.warnings)

  const entries: EntryImpact[] = []
  const root = options.projectRoot ? resolvePath(options.projectRoot) : undefined

  for (const reference of resolution.entries) {
    const profile = store.getProfile(reference.profileId)
    if (!profile) continue
    const impact = await traceEntry(store, codeGraph, profile, root, options, warnings)
    entries.push(impact)
  }

  if (entries.length === 0) {
    warnings.push(
      'the term did not lead to any entry, so there is no path to trace. Analyse the route first, or add a glossary entry that points at it.',
    )
  }

  return { term, matches: resolution.matches, entries, warnings }
}

/**
 * Trace one entry.
 */
async function traceEntry(
  store: KnowledgeStore,
  codeGraph: CodeGraph | undefined,
  profile: ProductEntry,
  root: string | undefined,
  options: PathsOptions,
  warnings: string[],
): Promise<EntryImpact> {
  const gaps: KnowledgeGap[] = []
  let chain = profile.chain
  let candidates: DecisionCandidate[] = []
  let stale = false

  if (options.includeCode !== false && codeGraph && root) {
    try {
      const status = await codeGraph.status(root)
      if (!status.initialized) {
        gaps.push({
          kind: 'no_index',
          message: `${root} has no CodeGraph index, so the live call chain cannot be read.`,
          action: `run \`codegraph init ${root}\``,
        })
      } else {
        const routes = await codeGraph.routes(root)
        const resolution = resolveRoute(routes, profile.method, profile.path)
        if (resolution) {
          const chainNodes = await buildCallChain(codeGraph, root, resolution.route, {
            maxDepth: options.depth ?? 3,
          })
          const liveChain = chainToSteps(chainNodes)
          if (liveChain.length > 0) chain = liveChain
          const files = [...new Set([resolution.route.file, ...liveChain.map((step) => step.file)])]
          candidates = collectDecisionCandidates(root, files, {
            maxTotal: options.maxCandidates ?? 80,
          })
        } else {
          warnings.push(
            `CodeGraph does not know the route ${profile.method} ${profile.path} in ${root}; the stored chain was used instead.`,
          )
        }
        const pending = status.pendingChanges
        if (pending && pending.added + pending.modified + pending.removed > 0) {
          stale = true
          gaps.push({
            kind: 'stale_index',
            message: 'the CodeGraph index is behind the working tree, so the chain may be out of date.',
            action: 'run `codegraph sync`',
          })
        }
      }
    } catch (error) {
      warnings.push(`the live code could not be read: ${String(error)}`)
    }
  }

  if (chain.length === 0) {
    gaps.push({
      kind: 'no_chain',
      message: 'the call chain behind this entry is unknown, so the reach of a change is unknown.',
      action: 'analyse the route to record its chain',
    })
  }

  // The rules of the entry, and whether they live inside the chain.
  const chainFiles = new Set(chain.map((step) => step.file))
  const affectedRules: AffectedRule[] = profile.rules.map((rule) => ({
    ruleId: rule.id,
    title: rule.title,
    statement: rule.statement,
    kind: rule.kind,
    evidence: (rule.evidence ?? []).map((point) => ({ file: point.file, line: point.line })),
    inPath: (rule.evidence ?? []).some((point) => chainFiles.has(point.file)),
    entry: { method: profile.method, path: profile.path },
  }))

  // Which decisions are already covered by a rule.
  const covered = new Map<string, { ruleId: string; title: string }>()
  for (const rule of profile.rules) {
    for (const point of rule.evidence ?? []) {
      covered.set(`${point.file}:${point.line}`, { ruleId: rule.id, title: rule.title })
    }
  }

  // The decision points: the live ones, plus the ones a rule already points at.
  const seen = new Set<string>()
  const decisionPoints: DecisionPoint[] = []
  for (const candidate of candidates) {
    const key = `${candidate.file}:${candidate.line}`
    if (seen.has(key)) continue
    seen.add(key)
    decisionPoints.push({
      id: key,
      file: candidate.file,
      line: candidate.line,
      kind: candidate.kind,
      text: candidate.text,
      condition: candidate.condition,
      importance: candidate.importance,
      coveredBy: covered.get(key) ?? null,
    })
  }
  for (const rule of profile.rules) {
    for (const point of rule.evidence ?? []) {
      const key = `${point.file}:${point.line}`
      if (seen.has(key)) continue
      seen.add(key)
      decisionPoints.push({
        id: key,
        file: point.file,
        line: point.line,
        kind: 'if',
        text: point.quote ?? '',
        condition: '',
        importance: 1,
        coveredBy: { ruleId: rule.id, title: rule.title },
      })
    }
  }
  decisionPoints.sort((a, b) => b.importance - a.importance || a.file.localeCompare(b.file))

  const uncovered = decisionPoints.filter((point) => point.coveredBy === null)
  if (decisionPoints.length > 0 && uncovered.length === decisionPoints.length) {
    gaps.push({
      kind: 'no_rule',
      message: `${decisionPoints.length} decision points on this path carry no product rule yet.`,
      action: 'read the top decisions and confirm the ones that mean something to the product',
    })
  }
  if (profile.status !== 'confirmed') {
    gaps.push({
      kind: 'unconfirmed',
      message: 'this entry is still a draft: nobody accepted its rules as the product truth.',
      action: 'confirm the entry once its rules have been checked',
    })
  }

  const files = new Set(chain.map((step) => step.file))
  for (const rule of affectedRules) {
    for (const point of rule.evidence) files.add(point.file)
  }

  const effort: Effort = {
    files: files.size,
    symbols: chain.length,
    uncoveredDecisions: uncovered.length,
    knownRules: affectedRules.length,
    level: effortLevel(files.size, uncovered.length, affectedRules.length),
  }

  return {
    method: profile.method,
    path: profile.path,
    title: profile.title || `${profile.method} ${profile.path}`,
    profileId: profile.id,
    status: profile.status,
    affectedRules,
    decisionPoints,
    chain,
    gaps,
    effort,
  }
}

/**
 * A rough size of a change.
 *
 * The numbers are deliberately simple: a change that touches two files and
 * one undocumented decision is a small change, one that touches many files or
 * many undocumented decisions is a big one. The point is not precision, it is
 * that the answer comes from the code instead of from a feeling.
 */
export function effortLevel(
  files: number,
  uncoveredDecisions: number,
  knownRules: number,
): 'low' | 'medium' | 'high' {
  if (files <= 2 && uncoveredDecisions <= 1) return 'low'
  if (files <= 6 && uncoveredDecisions <= 5) return 'medium'
  return 'high'
}

/* ------------------------------------------------------------------ */
/* confirm                                                             */
/* ------------------------------------------------------------------ */

/** What a caller wants to confirm. */
export interface ConfirmInput {
  /** The entry the decision belongs to. */
  method: string
  path: string
  /** The decision point, written as `file:line`. */
  decision: string
  /** The short name of the rule. */
  title: string
  /** The rule itself, in the product's language. */
  statement: string
  /** What kind of rule it is. */
  kind: RuleKind
  /** Replace this rule when it exists. */
  ruleId?: string
  /** The project the entry belongs to. */
  projectRoot?: string
}

/** The result of {@link confirmTerm}. */
export interface ConfirmResult {
  profileId: string
  rule: BusinessRule
  /** The rule that was replaced, when one was. */
  replacedRuleId: string | null
  warnings: string[]
}

/**
 * Turn a decision point into a confirmed product rule.
 *
 * This is the write side of the whole tool: the agent reads the code, finds
 * the place where it decides something that the product cares about, and
 * states that rule here. Everything else in the graph is derived from these
 * few sentences.
 */
export function confirmTerm(
  store: KnowledgeStore,
  input: ConfirmInput,
): ConfirmResult {
  const warnings: string[] = []
  const title = input.title.trim()
  if (!title) throw new Error('a rule needs a title')

  const point = parseDecisionRef(input.decision)
  if (!point) {
    throw new Error(
      `\`${input.decision}\` is not a decision point. Write it as \`path/to/file.py:42\`.`,
    )
  }

  const project = pickProject(store, input.projectRoot)
  if (!project) throw new Error('no project is registered yet')

  const method = input.method.trim().toUpperCase()
  const path = input.path.trim()
  let profile = store.getProfileByRoute(project.id, method, path)
  if (!profile) {
    // A rule can be the first thing known about a route.
    profile = store.saveProfile({
      projectId: project.id,
      method,
      path,
      status: 'draft',
    })
    warnings.push(
      `the entry ${method} ${path} was not analysed yet, so it was created as a draft. Analyse it to fill in the chain.`,
    )
  }

  const ruleId = input.ruleId?.trim() || slugify(title) || `rule-${profile.rules.length + 1}`
  const rule: BusinessRule = {
    id: ruleId,
    title,
    statement: input.statement.trim(),
    kind: input.kind,
    evidence: [{ file: point.file, line: point.line }],
  }

  const existingIndex = profile.rules.findIndex((entry) => entry.id === ruleId)
  const replacedRuleId = existingIndex >= 0 ? profile.rules[existingIndex].id : null
  const rules = [...profile.rules]
  if (existingIndex >= 0) rules[existingIndex] = rule
  else rules.push(rule)

  store.saveProfile({
    projectId: project.id,
    method,
    path,
    operationId: profile.operationId ?? undefined,
    title: profile.title,
    summary: profile.summary,
    product: profile.product,
    tags: profile.tags,
    status: 'confirmed',
    rules,
    chain: profile.chain,
    candidates: profile.candidates,
    dependencies: profile.dependencies,
    dataContract: profile.dataContract,
    coverage: profile.coverage,
    sourceRefs: profile.sourceRefs,
  })

  if (profile.status !== 'confirmed') {
    warnings.push(
      'the entry was confirmed together with the rule, because a rule nobody accepted is not knowledge.',
    )
  }

  return { profileId: profile.id, rule, replacedRuleId, warnings }
}

/**
 * Read a decision reference written as `file:line`.
 */
export function parseDecisionRef(
  value: string,
): { file: string; line: number } | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const index = trimmed.lastIndexOf(':')
  if (index <= 0) return null
  const file = trimmed.slice(0, index).trim()
  const line = Number.parseInt(trimmed.slice(index + 1), 10)
  if (!file || !Number.isFinite(line) || line < 1) return null
  return { file, line }
}

/* ------------------------------------------------------------------ */
/* reviewing a batch of decision points                                */
/* ------------------------------------------------------------------ */

/** What a reviewer wants to do with one decision point. */
export interface ReviewItem {
  /** The decision point, written as `file:line`. */
  decision: string
  /** `confirm` — write a rule; `dismiss` — remember that it is not product knowledge. */
  action: 'confirm' | 'dismiss'
  /** The short name of the rule. Needed for `confirm`. */
  title?: string
  /** The rule itself, in the product's language. Needed for `confirm`. */
  statement?: string
  /** What kind of rule it is. Needed for `confirm`. */
  kind?: RuleKind
  /** Replace this rule when it exists. */
  ruleId?: string
  /** Why the point is dismissed. */
  reason?: string
}

/** What a caller wants to review in one round. */
export interface ReviewInput {
  /** The entry the decision points belong to. */
  method: string
  /** Route path of the entry. */
  path: string
  /** The points to review. */
  items: ReviewItem[]
  /** The project the entry belongs to. Defaults to the only known project. */
  projectRoot?: string
  /** Who did the review. */
  actor?: string
}

/** What happened to one reviewed point. */
export interface ReviewItemResult {
  /** The decision point that was reviewed. */
  decision: string
  /** What was tried. */
  action: 'confirm' | 'dismiss'
  /** Whether it worked. */
  ok: boolean
  /** The rule that was written. */
  ruleId?: string
  /** The title of the rule that was written. */
  ruleTitle?: string
  /** Why the point was dismissed, or what the rule says. */
  reason?: string
  /** Why it failed. */
  error?: string
}

/** The result of {@link reviewCandidates}. */
export interface ReviewResult {
  /** The entry the review belongs to. */
  profileId: string
  method: string
  path: string
  /** How many points became rules. */
  confirmed: number
  /** How many points were dismissed. */
  dismissed: number
  /** How many points could not be reviewed. */
  failed: number
  /** One result per point. */
  items: ReviewItemResult[]
  warnings: string[]
}

/**
 * Review many decision points in one round.
 *
 * This is the handover loop. An agent reads the code, decides which points
 * carry a rule and which are just plumbing, and hands the whole round over
 * at once. Confirming a point writes the rule; dismissing it remembers that
 * somebody looked at the line and found no product knowledge there — which
 * is what stops the same line from being raised again in the next round.
 *
 * One bad point never stops the round: it is reported as failed and the rest
 * is still written.
 */
export function reviewCandidates(
  store: KnowledgeStore,
  input: ReviewInput,
): ReviewResult {
  const warnings: string[] = []
  const project = pickProject(store, input.projectRoot)
  if (!project) throw new Error('no project is registered yet')

  const method = input.method.trim().toUpperCase()
  const path = input.path.trim()
  if (!method || !path) {
    throw new Error('a review needs a method and a path')
  }
  if (!input.items.length) {
    throw new Error('a review needs at least one decision point')
  }

  const actor = input.actor?.trim() || 'user'
  const profile =
    store.getProfileByRoute(project.id, method, path) ??
    store.saveProfile({ projectId: project.id, method, path, status: 'draft' })

  const items: ReviewItemResult[] = []

  for (const item of input.items) {
    const point = parseDecisionRef(item.decision)
    if (!point) {
      items.push({
        decision: item.decision,
        action: item.action,
        ok: false,
        error:
          'not a decision point — write it as `path/to/file.py:42`, with the line number',
      })
      continue
    }

    if (item.action === 'confirm') {
      const title = item.title?.trim() ?? ''
      const statement = item.statement?.trim() ?? ''
      if (!title || !statement || !item.kind) {
        items.push({
          decision: item.decision,
          action: item.action,
          ok: false,
          error: 'a confirmed rule needs a title, a statement and a kind',
        })
        continue
      }

      try {
        const confirmed = confirmTerm(store, {
          method,
          path,
          decision: item.decision,
          title,
          statement,
          kind: item.kind,
          ruleId: item.ruleId,
          projectRoot: input.projectRoot,
        })
        store.saveReview({
          projectId: project.id,
          method,
          path,
          file: point.file,
          line: point.line,
          verdict: 'confirmed',
          title,
          reason: statement,
          actor,
        })
        for (const warning of confirmed.warnings) {
          if (!warnings.includes(warning)) warnings.push(warning)
        }
        items.push({
          decision: item.decision,
          action: item.action,
          ok: true,
          ruleId: confirmed.rule.id,
          ruleTitle: confirmed.rule.title,
          reason: statement,
        })
      } catch (error) {
        items.push({
          decision: item.decision,
          action: item.action,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      continue
    }

    // Dismissal: the point must not carry a rule, otherwise the two facts
    // would contradict each other. The profile is read again, because a
    // confirmed item earlier in this same round may have added a rule.
    const current = store.getProfileByRoute(project.id, method, path)
    const carrier = (current?.rules ?? profile.rules).find((rule) =>
      rule.evidence?.some(
        (evidence) =>
          evidence.file === point.file && evidence.line === point.line,
      ),
    )
    if (carrier) {
      items.push({
        decision: item.decision,
        action: item.action,
        ok: false,
        error: `the rule "${carrier.title}" already points at this line — delete that rule before dismissing the point`,
      })
      continue
    }

    const previous = store
      .listReviews({ projectId: project.id, method, path, file: point.file })
      .find((review) => review.line === point.line && review.verdict === 'confirmed')
    if (previous) {
      items.push({
        decision: item.decision,
        action: item.action,
        ok: false,
        error: `this line was already confirmed as "${previous.title}" — delete that rule before dismissing the point`,
      })
      continue
    }

    const reason = item.reason?.trim() ?? ''
    store.saveReview({
      projectId: project.id,
      method,
      path,
      file: point.file,
      line: point.line,
      verdict: 'dismissed',
      title: '',
      reason,
      actor,
    })
    items.push({
      decision: item.decision,
      action: item.action,
      ok: true,
      reason,
    })
  }

  const confirmed = items.filter((item) => item.ok && item.action === 'confirm').length
  const dismissed = items.filter((item) => item.ok && item.action === 'dismiss').length

  return {
    profileId: profile.id,
    method,
    path,
    confirmed,
    dismissed,
    failed: items.filter((item) => !item.ok).length,
    items,
    warnings,
  }
}

/* ------------------------------------------------------------------ */
/* remembering an analysis                                             */
/* ------------------------------------------------------------------ */

/** What an analysis wants to write down about one entry. */
export interface RememberAnalysisInput {
  /** The repository root. Defaults to the only known project. */
  projectRoot?: string
  method: string
  path: string
  /** The call chain behind the entry. */
  chain: ChainStep[]
  /** The places where the code decides something. */
  candidates?: DecisionCandidate[]
  /** The packages the entry leans on. */
  dependencies?: string[]
  /** The payload shape, as far as it is known. */
  dataContract?: Record<string, unknown>
  title?: string
  summary?: string
  product?: string
  tags?: string[]
}

/** What remembering an analysis produced. */
export interface RememberAnalysisResult {
  profileId: string
  /** True when the entry did not exist yet. */
  created: boolean
  /** The rules the entry keeps. */
  rules: number
  /** The branches the entry now knows about. */
  candidates: number
}

/**
 * Write what an analysis found into the knowledge base.
 *
 * This is how the graph grows: an analysis says where the entry lives, what
 * it calls and where it decides something, and that becomes part of the
 * product knowledge instead of a message that scrolls away.
 *
 * It never touches the rules. A rule is what a human accepted; an analysis
 * only knows where to look for one.
 */
export function rememberAnalysis(
  store: KnowledgeStore,
  input: RememberAnalysisInput,
): RememberAnalysisResult {
  const project = pickProject(store, input.projectRoot)
  if (!project) {
    throw new Error(
      'no project is known yet — analyse a repository before remembering it',
    )
  }

  const method = input.method.trim().toUpperCase()
  const path = input.path.trim()
  if (!method || !path) {
    throw new Error('an analysis needs a method and a path to be remembered')
  }

  const existing = store.getProfileByRoute(project.id, method, path)
  const profile = store.saveProfile({
    projectId: project.id,
    method,
    path,
    operationId: existing?.operationId ?? undefined,
    title: input.title?.trim() || existing?.title || `${method} ${path}`,
    summary: input.summary?.trim() || existing?.summary || '',
    product: input.product ?? existing?.product ?? '',
    tags: input.tags ?? existing?.tags ?? [],
    // A confirmed entry stays confirmed; a new one waits for a human.
    status: existing?.status === 'confirmed' ? 'confirmed' : 'draft',
    rules: existing?.rules ?? [],
    chain: input.chain ?? [],
    candidates: input.candidates ?? [],
    dependencies: input.dependencies ?? existing?.dependencies ?? [],
    dataContract: input.dataContract ?? existing?.dataContract ?? {},
    coverage: existing?.coverage,
    sourceRefs: existing?.sourceRefs ?? [],
  })

  return {
    profileId: profile.id,
    created: !existing,
    rules: profile.rules.length,
    candidates: profile.candidates.length,
  }
}

/* ------------------------------------------------------------------ */
/* remembering a runtime binding                                      */
/* ------------------------------------------------------------------ */

/** What an agent wants to write down about one data-driven relation. */
export interface RememberBindingInput {
  /** The repository root. Defaults to the only known project. */
  projectRoot?: string
  /** The entry the binding belongs to, e.g. `POST`. */
  method?: string
  /** Route path of the entry. */
  path?: string
  /** What the site does with the data. Defaults to `dispatch`. */
  mode?: BindingMode
  /** Where in code the relation happens. */
  site: { file: string; line: number; symbol?: string }
  /** The data that decides. */
  source: BindingSource
  /** The implementations a dispatch site can end up in. */
  targets?: BindingTarget[]
  /** How we know. A binding without evidence stays a guess. */
  evidence?: BindingEvidence[]
  /** `candidate` until somebody confirmed the fact. */
  status?: 'candidate' | 'confirmed'
}

/**
 * Write one runtime binding into the knowledge base.
 *
 * This is the half of the graph no static analyser can produce. The code says
 * "read the configuration, then run every rule it names"; *which* rules that
 * is lives in a table or a file, and only somebody who can reach that data —
 * an agent with a database connection, or a person who knows the product —
 * can say so.
 *
 * The relation is recorded with its evidence, so a reader can tell a fact
 * from a guess and can see when it was observed.
 */
export function rememberBinding(
  store: KnowledgeStore,
  input: RememberBindingInput,
): RuntimeBinding {
  const project = pickProject(store, input.projectRoot)
  if (!project) {
    throw new Error(
      'no project is known yet — analyse a repository before remembering it',
    )
  }

  const method = (input.method ?? '').trim().toUpperCase()
  const path = (input.path ?? '').trim()
  if (method && !path) {
    throw new Error('a binding needs a path when it names a method')
  }

  return store.saveBinding({
    projectId: project.id,
    method,
    path,
    mode: input.mode ?? 'dispatch',
    site: {
      file: input.site.file.trim(),
      line: input.site.line ?? 0,
      symbol: input.site.symbol,
    },
    source: input.source,
    targets: input.targets ?? [],
    evidence: input.evidence ?? [],
    status: input.status ?? 'candidate',
  })
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function pickProject(store: KnowledgeStore, rootPath?: string) {
  if (rootPath?.trim()) {
    const root = resolvePath(rootPath.trim())
    return store.getProjectByPath(root) ?? null
  }
  return store.listProjects()[0] ?? null
}

function loadProfiles(
  store: KnowledgeStore,
  projectId: string,
  limit: number,
): ProductEntry[] {
  const { profiles } = store.queryProfiles({ projectId, limit })
  return profiles
    .map((summary) => store.getProfile(summary.id))
    .filter((profile): profile is ProductEntry => profile !== null)
}

function entryRef(profile: ProductEntry): EntryRef {
  return {
    method: profile.method,
    path: profile.path,
    title: profile.title || `${profile.method} ${profile.path}`,
    profileId: profile.id,
    projectId: profile.projectId,
  }
}

function ruleNodeIdOf(profile: ProductEntry, ruleId: string): string {
  return `rule:${profile.projectId}/${profile.method.toUpperCase()} ${profile.path}#${ruleId}`
}

function findProfileByNode(
  profiles: ProductEntry[],
  nodeId: string,
): ProductEntry | undefined {
  for (const profile of profiles) {
    if (entryNodeId(profile.method, profile.path) === nodeId) return profile
    if (ruleNodeIdOf(profile, nodeId.split('#')[1] ?? '') === nodeId) return profile
  }
  return undefined
}
