/**
 * The command line of the business graph.
 *
 * The tool is meant to be driven by an agent, so every command can print
 * JSON with `--json` and every command answers with the same shape. The text
 * output is for a human reading a terminal; the JSON output is for the next
 * step of a script.
 */
import { resolve } from 'node:path'

import { buildCallChain, chainToSteps, collectDecisionCandidates, resolveRoute } from './analysis.js'
import {
  boundaryRulesPath,
  describeBoundaryRule,
  loadBoundaryRules,
  saveBoundaryRules,
} from './boundary-rules.js'
import type { BoundaryRule } from './boundary-rules.js'
import { describeCandidate } from './boundary-scan.js'
import type { DecisionCandidate } from './analysis.js'
import { CodeGraph } from './codegraph.js'
import type { CodeGraphStatus } from './codegraph.js'
import { exportGraph, exportPaths } from './export.js'
import { buildGraph } from './graph.js'
import { openDatabase } from './db.js'
import { databasePath } from './paths.js'
import { confirmTerm, resolveTerm, reviewCandidates, tracePaths } from './query.js'
import type { EntryImpact, PathsResult, ReviewItem } from './query.js'
import { buildCoverageMap } from './coverage.js'
import type { BusinessChain } from './chain.js'
import { SEAM_CANDIDATE_LABELS } from './chain.js'
import type { ChainView } from './chain-html.js'
import { renderGraphHtml } from './html.js'
import { renderWiringHtml } from './wiring-html.js'
import { startChainServer } from './serve.js'
import { KnowledgeStore } from './store.js'
import { GraphService } from './service.js'
import type { ChainCompositionResult } from './service.js'
import type { ChainStep, EntryKind, ProposalStatus, RuleKind } from './protocol.js'
import { ENTRY_KINDS, RULE_KINDS } from './protocol.js'
import { CORE_VERSION } from './version.js'

/** How the command line is run. */
export interface CliOptions {
  argv: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  stdout: (text: string) => void
  stderr: (text: string) => void
}

/** The version of the tool, read from the one source of truth. */
export const VERSION = CORE_VERSION

/**
 * Run the command line.
 *
 * @returns the exit code: 0 when the command succeeded.
 */
export async function runCli(options: CliOptions): Promise<number> {
  const { argv } = options
  // The flags may stand before the command or after it: the command is the
  // first word that is not a flag, wherever it stands.
  const flags = parseFlags(argv)
  const positional = flags.positional
  const command = positional.length > 0 ? positional[0] : flags.switches.has('version') ? 'version' : 'help'
  const rest = positional.slice(1)

  try {
    switch (command) {
      case 'help':
      case '--help':
      case '-h':
        printHelp(options)
        return 0
      case 'version':
      case '--version':
        options.stdout(`${VERSION}\n`)
        return 0
      case 'init':
        return await commandInit(options, flags)
      case 'uninit':
        return await commandUninit(options, flags)
      case 'boundary':
        return await commandBoundary(options, flags, rest)
      case 'describe':
        return await commandDescribe(options, flags)
      case 'catalog':
        return await commandCatalog(options, flags)
      case 'analyze':
        return await commandAnalyze(options, flags, rest)
      case 'resolve':
        return await commandResolve(options, flags, rest)
      case 'paths':
        return await commandPaths(options, flags, rest)
      case 'confirm':
        return await commandConfirm(options, flags)
      case 'review':
        return await commandReview(options, flags)
      case 'coverage':
        return await commandCoverage(options, flags)
      case 'alias':
        return await commandAlias(options, flags, rest)
      case 'aliases':
        return await commandAliases(options, flags)
      case 'chains':
        return await commandChains(options, flags)
      case 'chain':
        return await commandChain(options, flags, rest)
      case 'seams':
        return await commandSeams(options, flags)
      case 'propose':
        return await commandPropose(options, flags, rest)
      case 'proposals':
        return await commandProposals(options, flags)
      case 'approve':
        return await commandDecide(options, flags, rest, 'approved')
      case 'reject':
        return await commandDecide(options, flags, positional, 'rejected')
      case 'serve':
        return await commandServe(options, flags)
      case 'list':
        return await commandList(options, flags)
      case 'export':
        return await commandExport(options, flags, positional)
      default:
        options.stderr(`unknown command: ${command}\n\n`)
        printHelp(options)
        return 2
    }
  } catch (error) {
    options.stderr(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

/* ------------------------------------------------------------------ */
/* flags                                                               */
/* ------------------------------------------------------------------ */

interface Flags {
  positional: string[]
  values: Map<string, string>
  /** Every value a flag was given, in order. A flag may repeat. */
  lists: Map<string, string[]>
  switches: Set<string>
}

/**
 * The flags that carry a value. Everything else is a switch.
 *
 * The list matters: `--json list` must not swallow the name of the command,
 * and `--home /tmp/x chains` must not turn the command into a flag value.
 */
const VALUE_FLAGS = new Set([
  'actor',
  'annotation',
  'at',
  'candidates',
  'chain',
  'channel',
  'codegraph-bin',
  'codegraph-timeout',
  'contains',
  'decision',
  'depth',
  'evidence',
  'file',
  'from-method',
  'glob',
  'from-path',
  'home',
  'identity',
  'implements',
  'host',
  'items',
  'kind',
  'label',
  'lane',
  'limit',
  'line',
  'max-files',
  'max-per-rule',
  'method',
  'name',
  'note',
  'out',
  'path',
  'port',
  'product',
  'project',
  'reason',
  'retry',
  'rule-id',
  'scope',
  'via',
  'statement',
  'status',
  'summary',
  'symbol',
  'target',
  'term',
  'title',
  'to',
  'to-method',
  'to-path',
])

/**
 * Read the flags out of the words the user typed.
 *
 * @returns the flags, the switches, and the words that are neither.
 */
function parseFlags(argv: string[]): Flags {
  const positional: string[] = []
  const values = new Map<string, string>()
  const lists = new Map<string, string[]>()
  const switches = new Set<string>()

  const remember = (name: string, value: string): void => {
    values.set(name, value)
    const list = lists.get(name) ?? []
    list.push(value)
    lists.set(name, list)
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const body = token.slice(2)
    const equals = body.indexOf('=')
    if (equals >= 0) {
      remember(body.slice(0, equals), body.slice(equals + 1))
      continue
    }
    const next = argv[index + 1]
    if (VALUE_FLAGS.has(body) && next && !next.startsWith('--')) {
      remember(body, next)
      index += 1
    } else {
      switches.add(body)
    }
  }

  return { positional, values, lists, switches }
}

/** Every value a flag was given, in order. */
function flagList(flags: Flags, name: string): string[] | undefined {
  const list = flags.lists.get(name)
  return list && list.length > 0 ? list : undefined
}

function flagString(flags: Flags, name: string): string | undefined {
  const value = flags.values.get(name)
  return value && value.trim() ? value.trim() : undefined
}

function flagNumber(flags: Flags, name: string): number | undefined {
  const value = flagString(flags, name)
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

function flagSwitch(flags: Flags, name: string): boolean {
  return flags.switches.has(name) || flags.values.get(name) === 'true'
}

/** A flag that is on when it was given, whatever way it was given. */
function flagBoolean(flags: Flags, name: string): boolean {
  return flagSwitch(flags, name)
}

/* ------------------------------------------------------------------ */
/* context                                                             */
/* ------------------------------------------------------------------ */

interface Context {
  store: KnowledgeStore
  codeGraph: CodeGraph
  database: ReturnType<typeof openDatabase>
  home: string | undefined
  project: string | undefined
  json: boolean
}

function openContext(options: CliOptions, flags: Flags): Context {
  const home = flagString(flags, 'home')
  const path = databasePath(home, options.env)
  const database = openDatabase({ path })
  const store = new KnowledgeStore(database.db)
  const codeGraph = new CodeGraph({
    binary: flagString(flags, 'codegraph-bin'),
    timeoutMs: flagNumber(flags, 'codegraph-timeout'),
    logger: { warn: (message) => options.stderr(`${message}\n`) },
  })
  return {
    store,
    codeGraph,
    database,
    home,
    project: flagString(flags, 'project'),
    json: flagSwitch(flags, 'json'),
  }
}

function emit(context: Context, options: CliOptions, text: string, data: unknown): void {
  if (context.json) options.stdout(`${JSON.stringify(data, null, 2)}\n`)
  else options.stdout(`${text}\n`)
}

/**
 * Which repository a command is about.
 *
 * `--project` wins. Otherwise the project that was used last wins — the
 * store keeps them newest first — so that `business-graph catalog` keeps
 * talking about the same repository the user registered, instead of the
 * directory they happen to be standing in.
 */
function resolveRoot(context: Context, options: CliOptions): string {
  const given = context.project?.trim()
  if (given) return resolve(given)
  const projects = context.store.listProjects()
  if (projects.length > 0) return resolve(projects[0].rootPath)
  return resolve(options.cwd)
}

/* ------------------------------------------------------------------ */
/* commands                                                            */
/* ------------------------------------------------------------------ */

async function commandInit(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const status = await context.codeGraph.status(root)
    const project = context.store.upsertProject({
      rootPath: root,
      routeCount: status.routeCount ?? 0,
      framework: status.languages?.join('/') ?? '',
    })
    emit(
      context,
      options,
      `registered ${project.name} (${project.rootPath}) with ${project.routeCount} routes`,
      project,
    )
    if (!status.initialized) {
      options.stderr(
        `note: ${root} has no CodeGraph index. Run \`codegraph init ${root}\` — the tool reads the index, it does not build one.\n`,
      )
    }
    const many = (project.routeCount ?? 0) > 20
    options.stderr(
      `next: the graph holds what has been written down, and nothing has been written down yet.\n` +
        (many
          ? `      business-graph analyze --all --project ${root}   # read every entry into the graph\n`
          : `      business-graph analyze GET /api/alerts --project ${root}   # read one entry into the graph\n`) +
        `      business-graph export --project ${root} --out ./graph      # then draw it\n`,
    )
    return 0
  } finally {
    context.database.close()
  }
}

async function commandCatalog(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const status = await context.codeGraph.status(root)
    if (!status.initialized) {
      options.stderr(
        `${root} has no CodeGraph index. Run \`codegraph init ${root}\` first.\n`,
      )
      return 1
    }
    const routes = await context.codeGraph.routes(root)
    const method = flagString(flags, 'method')?.toUpperCase()
    const contains = flagString(flags, 'contains')?.toLowerCase()
    const limit = flagNumber(flags, 'limit') ?? 40

    const filtered = routes.filter((route) => {
      if (method && route.method !== method) return false
      if (contains && !route.path.toLowerCase().includes(contains) && !route.file.toLowerCase().includes(contains)) {
        return false
      }
      return true
    })

    const lines = filtered
      .slice(0, limit)
      .map((route) => `${route.method.padEnd(6)} ${route.path}\n         ${route.file}:${route.line}`)
    emit(
      context,
      options,
      `${filtered.length} routes\n\n${lines.join('\n')}`,
      filtered.slice(0, limit),
    )
    return 0
  } finally {
    context.database.close()
  }
}

async function commandAnalyze(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const method = (positional[0] ?? '').toUpperCase()
    const path = positional[1] ?? ''
    if (!flagSwitch(flags, 'all') && (!method || !path)) {
      throw new Error('usage: business-graph analyze <METHOD> <PATH> | business-graph analyze --all')
    }

    const root = resolveRoot(context, options)
    const status = await context.codeGraph.status(root)
    if (!status.initialized) {
      throw new Error(`${root} has no CodeGraph index. Run \`codegraph init ${root}\` first.`)
    }

    if (flagSwitch(flags, 'all')) {
      return await analyzeEveryEntry(context, options, flags, root)
    }

    // The service knows both kinds of door: a route the index knows, and a
    // door a person or a rule put in. Both are analysed the same way.
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const analysis = await service.analyze(root, method, path, {
      depth: flagNumber(flags, 'depth') ?? 3,
      maxCandidates: flagNumber(flags, 'candidates') ?? 60,
    })
    const chain = analysis.chain
    const candidates = analysis.candidates

    // The entry is recorded even when nothing was known about it before: the
    // chain is the first thing a change has to travel through.
    saveAnalyzedEntry(context, analysis.project.id, method, analysis.route.path, chain, candidates, {
      title: flagString(flags, 'title'),
      summary: flagString(flags, 'summary'),
      product: flagString(flags, 'product'),
    })
    const entry = context.store.getProfileByRoute(analysis.project.id, method, analysis.route.path)
    if (!entry) throw new Error(`the entry ${method} ${analysis.route.path} was not recorded`)

    const payload = {
      entry: {
        method: entry.method,
        path: entry.path,
        file: analysis.route.file,
        line: analysis.route.line,
        match: analysis.match,
      },
      chain,
      candidates,
    }

    const lines = [
      `${method} ${analysis.route.path}  →  ${analysis.route.file}:${analysis.route.line}`,
      '',
      `调用链 (${chain.length})`,
      ...chain.map(
        (step, index) =>
          `${index + 1}. ${step.symbol}  ${step.file}:${step.line}  [${step.role}]`,
      ),
      '',
      `决策点 (${candidates.length})`,
      ...candidates
        .slice(0, flagNumber(flags, 'candidates') ?? 60)
        .map(
          (candidate) =>
            `${candidate.file}:${candidate.line}  [${candidate.kind}] ${candidate.condition}  (${candidate.importance.toFixed(2)})`,
        ),
      '',
      ...analysis.warnings.map((warning) => `注意：${warning}`),
      '',
      `下一步：用 business-graph confirm --method ${method} --path ${analysis.route.path} --decision <file:line> --title <规则名> --statement <规则说明> --kind <${RULE_KINDS.join('|')}> 沉淀规则`,
    ]

    emit(context, options, lines.join('\n'), payload)
    return 0
  } finally {
    context.database.close()
  }
}

/**
 * Record what the analysis found for one entry.
 *
 * The same call serves the single entry and the whole project: the title,
 * the business name and the rules a person has written stay as they are. A
 * new analysis adds the chain and the branches; it never throws away what
 * was decided.
 */
function saveAnalyzedEntry(
  context: Context,
  projectId: string,
  method: string,
  path: string,
  chain: ChainStep[],
  candidates: DecisionCandidate[],
  naming: { title?: string; summary?: string; product?: string },
): void {
  const existing = context.store.getProfileByRoute(projectId, method, path)
  context.store.saveProfile({
    projectId,
    method,
    path,
    title: naming.title ?? existing?.title ?? '',
    summary: naming.summary ?? existing?.summary ?? '',
    product: naming.product ?? existing?.product ?? '',
    tags: existing?.tags ?? [],
    status: existing?.status ?? 'draft',
    rules: existing?.rules ?? [],
    chain,
    candidates,
    dependencies: existing?.dependencies ?? [],
    dataContract: existing?.dataContract ?? {},
    coverage: existing?.coverage,
    sourceRefs: existing?.sourceRefs ?? [],
  })
}

/**
 * Read every entry of the project into the graph.
 *
 * A large project has hundreds of entries, and a customer should not have to
 * name them one by one to get a graph. This walks the index once, records
 * the call chain and the branches of every entry, and prints its progress as
 * it goes — a run over a big repository takes minutes, not seconds.
 */
async function analyzeEveryEntry(
  context: Context,
  options: CliOptions,
  flags: Flags,
  root: string,
): Promise<number> {
  const service = new GraphService({
    store: context.store,
    codeGraph: context.codeGraph,
    defaultProjectRoot: root,
  })
  const method = flagString(flags, 'method')?.toUpperCase()
  const contains = flagString(flags, 'contains')
  const depth = flagNumber(flags, 'depth') ?? 3
  const maxCandidates = flagNumber(flags, 'candidates') ?? 60
  const limit = flagNumber(flags, 'limit')
  const withPages = flagSwitch(flags, 'with-pages')

  try {
    const result = await service.analyzeAll(root, {
      method,
      contains,
      depth,
      maxCandidates,
      limit,
      withPages,
      onProgress: (progress) => {
        const label = `[${progress.done}/${progress.total}] ${progress.method} ${progress.path}`
        if (progress.error) options.stderr(`${label} — 失败: ${progress.error}\n`)
        else {
          options.stderr(
            `${label} — ${progress.steps ?? 0} 步调用链, ${progress.decisions ?? 0} 个决策点\n`,
          )
        }
      },
    })

    const pages = result.skipped
    const payload = {
      analysed: result.analysed,
      failed: result.failed,
      entries: result.entries,
      failures: result.failures,
    }
    const lines = [
      `analysed ${result.analysed} of ${result.analysed + result.failed} entries in ${result.project.name}`,
      `failed: ${result.failed}`,
      pages > 0 && !withPages
        ? `skipped ${pages} page routes (no HTTP method; --with-pages to include them)`
        : '',
      ...result.failures.slice(0, 10).map((failure) => `  ${failure}`),
      '',
      '下一步：business-graph review 把决策点写成规则；business-graph export 出图',
    ]
    emit(context, options, lines.join('\n'), payload)
    return result.failed > 0 && result.analysed === 0 ? 1 : 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    options.stderr(`${message}\n`)
    return 1
  }
}

async function commandResolve(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const term = positional.join(' ').trim()
    if (!term) throw new Error('usage: business-graph resolve <term>')
    const result = resolveTerm(context.store, term, {
      projectRoot: resolveRoot(context, options),
      limit: flagNumber(flags, 'limit') ?? 20,
    })

    const lines = [
      `${result.matches.length} matches for "${term}"`,
      '',
      ...result.matches.map(
        (match) =>
          `${String(match.score).padStart(3)}  [${match.via}] ${match.kind.padEnd(10)} ${match.label}${
            match.file ? `  ${match.file}${match.line ? `:${match.line}` : ''}` : ''
          }`,
      ),
      ...(result.entries.length
        ? ['', '入口:', ...result.entries.map((entry) => `  ${entry.method} ${entry.path} — ${entry.title}`)]
        : []),
    ]
    emit(context, options, lines.join('\n'), result)
    return result.matches.length > 0 ? 0 : 1
  } finally {
    context.database.close()
  }
}

async function commandPaths(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const term = positional.join(' ').trim()
    if (!term) throw new Error('usage: business-graph paths <term>')
    const result = await tracePaths(context.store, context.codeGraph, term, {
      projectRoot: resolveRoot(context, options),
      includeCode: !flagSwitch(flags, 'no-code'),
      depth: flagNumber(flags, 'depth') ?? 3,
    })

    const lines: string[] = [`变更影响：${term}`, '']
    for (const entry of result.entries) {
      lines.push(...renderImpact(entry))
      lines.push('')
    }
    for (const warning of result.warnings) lines.push(`! ${warning}`)
    emit(context, options, lines.join('\n'), result)
    return result.entries.length > 0 ? 0 : 1
  } finally {
    context.database.close()
  }
}

function renderImpact(entry: EntryImpact): string[] {
  const lines = [
    `${entry.method} ${entry.path} — ${entry.title}`,
    `  工作量: ${entry.effort.level}（文件 ${entry.effort.files} · 符号 ${entry.effort.symbols} · 未沉淀决策 ${entry.effort.uncoveredDecisions} · 已知规则 ${entry.effort.knownRules}）`,
    '',
    `  已沉淀规则 (${entry.affectedRules.length})`,
  ]
  for (const rule of entry.affectedRules) {
    lines.push(
      `    - [${rule.kind}] ${rule.title}: ${rule.statement || '(无说明)'}`,
    )
    lines.push(
      `      ${rule.evidence.map((point) => `${point.file}:${point.line}`).join(', ') || '(未定位)'} ${rule.inPath ? '· 在路径内' : ''}`,
    )
  }
  lines.push('', `  决策点 (${entry.decisionPoints.length})`)
  for (const point of entry.decisionPoints.slice(0, 30)) {
    lines.push(
      `    - ${point.file}:${point.line} [${point.kind}] ${point.condition || point.text} ${
        point.coveredBy ? `· 已有规则: ${point.coveredBy.title}` : '· 未沉淀'
      }`,
    )
  }
  if (entry.gaps.length > 0) {
    lines.push('', '  知识缺口')
    for (const gap of entry.gaps) lines.push(`    - [${gap.kind}] ${gap.message} → ${gap.action}`)
  }
  return lines
}

async function commandConfirm(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const method = flagString(flags, 'method')
    const path = flagString(flags, 'path')
    const decision = flagString(flags, 'decision')
    const title = flagString(flags, 'title')
    const statement = flagString(flags, 'statement') ?? ''
    const kind = (flagString(flags, 'kind') ?? 'other') as RuleKind
    if (!method || !path || !decision || !title) {
      throw new Error(
        'usage: business-graph confirm --method <M> --path <P> --decision <file:line> --title <规则名> --statement <规则说明> --kind <kind>',
      )
    }
    if (!(RULE_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`unknown rule kind: ${kind}. Use one of ${RULE_KINDS.join(', ')}.`)
    }

    const result = confirmTerm(context.store, {
      method,
      path,
      decision,
      title,
      statement,
      kind,
      ruleId: flagString(flags, 'rule-id'),
      projectRoot: resolveRoot(context, options),
    })

    const lines = [
      `confirmed: ${result.rule.title}`,
      `  ${result.rule.kind}  ${result.rule.statement}`,
      `  at ${result.rule.evidence.map((point) => `${point.file}:${point.line}`).join(', ')}`,
      ...(result.replacedRuleId ? [`  replaced rule ${result.replacedRuleId}`] : []),
      ...result.warnings.map((warning) => `! ${warning}`),
    ]
    emit(context, options, lines.join('\n'), result)
    return 0
  } finally {
    context.database.close()
  }
}

/**
 * Review a batch of decision points in one round.
 *
 * Confirming a point writes a rule; dismissing it remembers that somebody
 * looked at the line and found no product knowledge there. Either way the
 * point stops being noise in the next round.
 */
async function commandReview(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const method = flagString(flags, 'method')
    const path = flagString(flags, 'path')
    if (!method || !path) {
      throw new Error(
        'usage: business-graph review --method <M> --path <P> --items <json array>',
      )
    }

    const raw = flagList(flags, 'items') ?? []
    if (!raw.length) {
      throw new Error(
        'a review needs at least one item: --items \'[{"decision":"app/api.py:42","action":"confirm","title":"...","statement":"...","kind":"business"}]\'',
      )
    }

    const items: ReviewItem[] = []
    for (const chunk of raw) {
      let parsed: unknown
      try {
        parsed = JSON.parse(chunk)
      } catch {
        throw new Error(`the items are not valid JSON: ${chunk}`)
      }
      const list = Array.isArray(parsed) ? parsed : [parsed]
      for (const entry of list) {
        items.push(toReviewItem(entry))
      }
    }

    const result = reviewCandidates(context.store, {
      method,
      path,
      items,
      projectRoot: resolveRoot(context, options),
      actor: flagString(flags, 'actor'),
    })

    const lines = [
      `reviewed ${result.items.length} points: ${result.confirmed} confirmed, ${result.dismissed} dismissed, ${result.failed} failed`,
      '',
      ...result.items.map((item) =>
        item.ok
          ? `  ✓ ${item.action.padEnd(7)} ${item.decision}${item.ruleTitle ? ` — ${item.ruleTitle}` : ''}`
          : `  ✗ ${item.action.padEnd(7)} ${item.decision} — ${item.error}`,
      ),
      ...(result.warnings.length ? ['', ...result.warnings.map((warning) => `! ${warning}`)] : []),
    ]
    emit(context, options, lines.join('\n'), result)
    return result.failed > 0 ? 1 : 0
  } finally {
    context.database.close()
  }
}

/**
 * Read one reviewed item out of its JSON shape.
 */
function toReviewItem(value: unknown): ReviewItem {
  const item = (value ?? {}) as Record<string, unknown>
  const decision = typeof item.decision === 'string' ? item.decision.trim() : ''
  if (!decision) throw new Error('a review item needs a decision, written as `file:line`')
  const action = item.action === 'dismiss' ? 'dismiss' : 'confirm'
  const kind = typeof item.kind === 'string' ? (item.kind as RuleKind) : undefined
  if (kind && !(RULE_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`unknown rule kind: ${kind}. Use one of ${RULE_KINDS.join(', ')}.`)
  }
  return {
    decision,
    action,
    title: typeof item.title === 'string' ? item.title : undefined,
    statement: typeof item.statement === 'string' ? item.statement : undefined,
    kind,
    ruleId: typeof item.ruleId === 'string' ? item.ruleId : undefined,
    reason: typeof item.reason === 'string' ? item.reason : undefined,
  }
}

/**
 * Show what part of the product nobody has explained yet.
 *
 * This is not code coverage: it says which part of the business a person has
 * described, so the next handover round knows where to start.
 */
async function commandCoverage(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const project = context.store.getProjectByPath(root)
    if (!project) {
      throw new Error(`${root} is not registered yet — run \`business-graph init\` first.`)
    }

    // The routes of the repository are the other half of the map: a route
    // nobody analysed is blank, and a blank row is a work item.
    let routes: { method: string; path: string }[] = []
    const status = await context.codeGraph.status(root)
    if (status.initialized) {
      try {
        routes = (await context.codeGraph.routes(root)).map((route) => ({
          method: route.method,
          path: route.path,
        }))
      } catch {
        routes = []
      }
    } else {
      options.stderr(
        `note: ${root} has no CodeGraph index, so the map shows only the entries you already analysed.\n`,
      )
    }

    const map = buildCoverageMap(context.store, {
      projectId: project.id,
      routes,
      limit: flagNumber(flags, 'limit') ?? 200,
      includeBlank: !flagSwitch(flags, 'no-blank'),
    })

    const lines = [
      `knowledge coverage — ${map.project.name}`,
      '',
      ...map.dimensions.map(
        (dimension) =>
          `  ${dimension.label.padEnd(12)} ${String(dimension.covered).padStart(4)}/${String(dimension.total).padEnd(4)} ${(dimension.ratio * 100).toFixed(0).padStart(3)}%  ${dimension.hint}`,
      ),
      '',
      ...map.rows.map((row) => {
        const state = row.state === 'blank' ? '·' : row.state === 'confirmed' ? '✓' : '○'
        const title = row.title || '(未命名)'
        const gaps = row.gaps.length ? `  [${row.gaps.join(', ')}]` : ''
        return `  ${state} ${row.method.padEnd(6)} ${row.path}  — ${title}  (规则 ${row.rules}, 决策 ${row.decisions.confirmed}/${row.decisions.total})${gaps}`
      }),
      ...(map.warnings.length
        ? ['', ...map.warnings.map((warning) => `! ${warning.text}`)]
        : []),
    ]
    emit(context, options, lines.join('\n'), map)
    return 0
  } finally {
    context.database.close()
  }
}

/**
 * Ask for two chains to be joined.
 *
 * The request waits for a decision: `approve` says yes, `reject` says no.
 */
async function commandPropose(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const kind = positional[0] ?? 'link'
  const usage =
    'usage: business-graph propose link <链 A> <链 B> [--reason <text>] [--via <table|file|topic>] [--channel <rpc|mq|http>] [--retry <text>] [--evidence <file:line>]\n' +
    '       business-graph propose link <链> --from-method <METHOD> --from-path <PATH> --to-method <METHOD> --to-path <PATH> [--reason <text>]   (同一条链里的两步)'
  if (kind !== 'link') {
    throw new Error(usage)
  }
  const from = positional[1]
  const to = positional[2] ?? from
  if (!from || !to) {
    throw new Error(usage)
  }

  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = await service.proposeLink(root, {
      from,
      to,
      fromEntry: readEntryFlags(flags, 'from-method', 'from-path'),
      toEntry: readEntryFlags(flags, 'to-method', 'to-path'),
      reason: flagString(flags, 'reason'),
      via: flagString(flags, 'via'),
      channel: flagString(flags, 'channel'),
      retry: flagString(flags, 'retry'),
      evidence: flagList(flags, 'evidence') ?? [],
      actor: flagString(flags, 'actor') ?? 'cli',
    })
    const proposal = result.proposal
    const lines = [
      `proposed: ${proposal.from.product || proposal.from.method} → ${proposal.to.product || proposal.to.method}`,
      `  id: ${proposal.id}`,
      `  from: ${proposal.from.method} ${proposal.from.path}`,
      `  to:   ${proposal.to.method} ${proposal.to.path}`,
      ...(proposal.reason ? [`  why:  ${proposal.reason}`] : []),
      ...(proposal.via ? [`  via:  ${proposal.via}`] : []),
      ...(proposal.channel ? [`  how:  ${proposal.channel}`] : []),
      ...(proposal.retry ? [`  when it does not come back: ${proposal.retry}`] : []),
      `  approve it with: business-graph approve ${proposal.id}`,
      ...result.warnings.map((warning) => `! ${warning}`),
    ]
    emit(context, options, lines.join('\n'), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** The proposals that wait for a decision. */
async function commandProposals(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = await service.proposals(root, {
      status: (flagString(flags, 'status') ?? 'all') as ProposalStatus | 'all',
      product: flagString(flags, 'chain'),
    })
    const lines = result.proposals.map((proposal) =>
      [
        `[${proposal.status}] ${proposal.id}`,
        `  ${proposal.from.product || '?'} ${proposal.from.method} ${proposal.from.path}`,
        `  → ${proposal.to.product || '?'} ${proposal.to.method} ${proposal.to.path}`,
        ...(proposal.reason ? [`  why: ${proposal.reason}`] : []),
        ...(proposal.status === 'pending'
          ? [`  approve: business-graph approve ${proposal.id}`]
          : []),
      ].join('\n'),
    )
    for (const warning of result.warnings) lines.push(`! ${warning}`)
    emit(context, options, lines.join('\n\n') || 'no proposal yet', result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Decide one or more proposals. */
async function commandDecide(
  options: CliOptions,
  flags: Flags,
  positional: string[],
  decision: 'approved' | 'rejected',
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = await service.decideProposals(root, positional, decision, {
      all: flagSwitch(flags, 'all'),
      product: flagString(flags, 'chain'),
    })
    const lines = [
      ...result.decided.map(
        (proposal) =>
          `${decision}: ${proposal.id}  ${proposal.from.product || '?'} → ${proposal.to.product || '?'}`,
      ),
      ...result.skipped.map((skipped) => `skipped: ${skipped.id} — ${skipped.reason}`),
      ...(result.decided.length === 0 && result.skipped.length === 0
        ? ['nothing to decide']
        : []),
      ...result.warnings.map((warning) => `! ${warning}`),
    ]
    emit(context, options, lines.join('\n'), result)
    return result.decided.length > 0 ? 0 : 1
  } finally {
    context.database.close()
  }
}

/** Read one entry out of a method/path flag pair. */
function readEntryFlags(
  flags: Flags,
  methodName: string,
  pathName: string,
): { method: string; path: string } | undefined {
  const method = flagString(flags, methodName)
  const path = flagString(flags, pathName)
  if (!method || !path) return undefined
  return { method, path }
}

/**
 * Serve the chain view, live, with one door for the connect button.
 *
 * The page on disk is a document. This is the same page with a door: it reads
 * the knowledge base on every request, so an approval made in another terminal
 * shows up on the next reload.
 */
async function commandServe(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  const root = resolveRoot(context, options)
  const service = new GraphService({
    store: context.store,
    codeGraph: context.codeGraph,
    defaultProjectRoot: root,
  })

  const renderPage = async (): Promise<string> => {
    const { graph } = buildGraph(context.store, { projectRoot: root })
    const chainOptions = {
      depth: flagNumber(flags, 'depth'),
      live: flagSwitch(flags, 'live'),
    }
    const listed = await service.chains(root, chainOptions)
    const seams = await service.seams(root, chainOptions)
    const proposals = await service.proposals(root, { status: 'all' })
    const chains: ChainView = {
      chains: listed.chains,
      unchained: listed.unchained,
      candidates: seams.candidates,
      proposals: proposals.proposals,
    }
    return renderGraphHtml(graph, {
      title: flagString(flags, 'title'),
      chains,
      wiringUrl: 'wiring',
    })
  }

  const renderWiring = async (): Promise<string> => {
    const chainOptions = {
      depth: flagNumber(flags, 'depth'),
      live: flagSwitch(flags, 'live'),
    }
    const listed = await service.chains(root, chainOptions)
    const proposals = await service.proposals(root, { status: 'all' })
    return renderWiringHtml({
      chains: listed.chains,
      unchained: listed.unchained,
      proposals: proposals.proposals,
    })
  }

  const server = await startChainServer({
    host: flagString(flags, 'host'),
    port: flagNumber(flags, 'port'),
    renderPage,
    renderWiring,
    listProposals: async () => (await service.proposals(root, { status: 'all' })).proposals,
    propose: async (request) => {
      const result = await service.proposeLink(root, {
        from: request.from,
        to: request.to,
        fromEntry: request.fromEntry,
        toEntry: request.toEntry,
        reason: request.reason,
        via: request.via,
        channel: request.channel,
        retry: request.retry,
        evidence: request.evidence,
        actor: 'page',
      })
      return result.proposal
    },
    decide: async (id, decision) => {
      await service.decideProposals(root, [id], decision)
    },
    editChain: async (request) => {
      if (request.action === 'set') {
        await service.chainSet(root, {
          name: request.chain,
          title: request.title,
          summary: request.summary,
        })
        return
      }
      const step = {
        name: request.chain,
        method: request.method ?? '',
        path: request.path ?? '',
      }
      if (request.action === 'move') {
        await service.chainMove(root, { ...step, to: request.to ?? 1 })
        return
      }
      if (request.action === 'remove') {
        await service.chainRemove(root, step)
        return
      }
      await service.chainAdd(root, { ...step, at: request.at })
    },
    setLane: async (request) => {
      service.describe(root, {
        method: request.method,
        path: request.path,
        lane: request.lane,
      })
    },
    log: (message) => options.stderr(`${message}\n`),
  })

  options.stdout(`serving the chain view on ${server.url}\n`)
  options.stdout(`the wiring desk is on ${server.url}wiring\n`)
  options.stdout('press ctrl-c to stop\n')

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      void server.close().then(() => resolve())
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  context.database.close()
  return 0
}

/**
 * Print one chain as an axis: the steps, and the seams between them.
 */
function formatChain(chain: BusinessChain): string {
  const written = chain.composed ? '，顺序已写定' : ''
  const lines = [
    `${chain.name}${chain.title ? `  ${chain.title}` : ''}  (${chain.steps.length} steps, ${chain.seams.length} seams${written})`,
  ]
  if (chain.summary) lines.push(`  ${chain.summary}`)
  for (let index = 0; index < chain.steps.length; index += 1) {
    const step = chain.steps[index]
    lines.push(`  ${step.order}. ${step.method.padEnd(6)} ${step.path}  ${step.title || '(无标题)'}`)
    if (step.chain.length > 0) {
      const shown = step.chain.slice(0, 8)
      const rest = step.chain.length - shown.length
      lines.push(
        `     代码：${shown.map((node) => `${node.symbol} (${node.file}:${node.line})`).join(' → ')}${rest > 0 ? ` → …（后面还有 ${rest} 个）` : ''}`,
      )
    }
    const next = chain.steps[index + 1]
    if (next) {
      // The seam that leads from this step into the next one.
      const seam = next.seamIn
      if (seam) {
        const where = seam.site ? ` · ${seam.site.file}:${seam.site.line}` : ''
        lines.push(`     ↓ ${seam.kind}${where}  [${seam.status}]`)
        lines.push(`       ${seam.detail}`)
      } else {
        lines.push('     ↓ （没有缝）')
      }
    }
    for (const gap of step.gaps) {
      lines.push(`     ! ${gap.message}`)
    }
  }
  for (const link of chain.links) {
    const arrow = link.direction === 'out' ? '→' : '←'
    const where = link.other.path ? ` ${link.other.method} ${link.other.path}` : ''
    lines.push(`  ${arrow} 和「${link.chain}」接在一起${where}`)
    if (link.detail) lines.push(`     ${link.detail}`)
    if (link.proposalId) lines.push(`     （来自连接申请 ${link.proposalId}）`)
  }
  for (const gap of chain.gaps) {
    lines.push(`! ${gap.message}`)
  }
  return lines.join('\n')
}

/** List the business chains of a project. */
async function commandChains(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = await service.chains(root, {
      depth: flagNumber(flags, 'depth'),
      live: flagSwitch(flags, 'live'),
    })
    const wanted = flagString(flags, 'product')
    const chains = wanted
      ? result.chains.filter((chain) => chain.name.includes(wanted))
      : result.chains
    const lines = chains.map((chain) => formatChain(chain))
    if (result.unchained.length > 0) {
      lines.push(
        `还没有归入任何业务链的入口：${result.unchained.map((entry) => `${entry.method} ${entry.path}`).join(', ')}`,
      )
    }
    for (const warning of result.warnings) lines.push(`! ${warning}`)
    emit(context, options, lines.join('\n\n') || 'no chain yet', result)
    return 0
  } finally {
    context.database.close()
  }
}

/**
 * Read one chain, or put one together.
 *
 * A chain is a name and an order of doors. Reading it shows the order the
 * seams give; writing it down makes the order somebody's decision.
 */
async function commandChain(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const action = positional[0]
  switch (action) {
    case 'list':
      return await commandChains(options, flags)
    case 'create':
      return await commandChainCreate(options, flags, positional.slice(1))
    case 'add':
      return await commandChainAdd(options, flags, positional.slice(1))
    case 'rm':
      return await commandChainRemove(options, flags, positional.slice(1))
    case 'move':
      return await commandChainMove(options, flags, positional.slice(1))
    case 'set':
      return await commandChainSet(options, flags, positional.slice(1))
    case 'delete':
      return await commandChainDelete(options, flags, positional.slice(1))
    default:
      return await commandChainShow(options, flags, positional)
  }
}

/** Read one chain. */
async function commandChainShow(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const name = positional.join(' ').trim()
    if (!name) throw new Error('usage: business-graph chain <chain name or id>')
    const result = await service.chain(root, name, {
      depth: flagNumber(flags, 'depth'),
      live: flagSwitch(flags, 'live'),
    })
    if (!result.chain) {
      options.stderr(`no chain named ${name}\n`)
      return 1
    }
    const lines = [formatChain(result.chain)]
    for (const warning of result.warnings) lines.push(`! ${warning}`)
    emit(context, options, lines.join('\n'), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** The doors of a chain, as they stand after a change. */
function formatComposition(result: ChainCompositionResult): string {
  const lines: string[] = []
  lines.push(`${result.name}${result.title ? `  ${result.title}` : ''}`)
  if (result.summary) lines.push(result.summary)
  if (result.steps.length === 0) {
    lines.push('（这条链还没有门）')
  } else {
    for (const step of result.steps) {
      lines.push(`${step.order}. ${step.method} ${step.path}${step.title ? `  ${step.title}` : ''}`)
    }
  }
  if (result.unplaced.length > 0) {
    lines.push(
      `还没编排进去的门：${result.unplaced.map((entry) => `${entry.method} ${entry.path}`).join(', ')}`,
    )
  }
  return lines.join('\n')
}

/** The name of the chain and the door a command works on. */
function readChainTarget(
  flags: Flags,
  positional: string[],
): { name: string; method: string; path: string } {
  const method = flagString(flags, 'method') ?? positional[1]
  const path = flagString(flags, 'path') ?? positional[2]
  const name = (positional[0] ?? '').trim()
  if (!name) throw new Error('usage: business-graph chain <name> <METHOD> <PATH>')
  if (!method || !path) {
    throw new Error('usage: business-graph chain <name> <METHOD> <PATH>')
  }
  return { name, method: method.toUpperCase(), path }
}

/** Write down a chain. */
async function commandChainCreate(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const name = positional.join(' ').trim() || (flagString(flags, 'chain') ?? '')
    if (!name) throw new Error('usage: business-graph chain create <name> [--title <text>]')
    const result = await service.chainCreate(root, {
      name,
      title: flagString(flags, 'title'),
      summary: flagString(flags, 'summary'),
    })
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Put a door into a chain. */
async function commandChainAdd(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const target = readChainTarget(flags, positional)
    const result = await service.chainAdd(root, {
      ...target,
      at: flagNumber(flags, 'at'),
    })
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Take a door out of a chain. */
async function commandChainRemove(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const target = readChainTarget(flags, positional)
    const result = await service.chainRemove(root, target)
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Move a door to another place in its chain. */
async function commandChainMove(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const target = readChainTarget(flags, positional)
    const to = flagNumber(flags, 'to')
    if (!to) throw new Error('usage: business-graph chain move <name> <METHOD> <PATH> --to <n>')
    const result = await service.chainMove(root, { ...target, to })
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Change what a chain is called, or what it is about. */
async function commandChainSet(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const name = positional.join(' ').trim()
    if (!name) throw new Error('usage: business-graph chain set <name> [--title <text>]')
    const result = await service.chainSet(root, {
      name,
      title: flagString(flags, 'title'),
      summary: flagString(flags, 'summary'),
    })
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** Remove a chain; the doors it held stay. */
async function commandChainDelete(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const name = positional.join(' ').trim()
    if (!name) throw new Error('usage: business-graph chain delete <name>')
    const result = await service.chainDelete(root, name)
    emit(context, options, formatComposition(result), result)
    return 0
  } finally {
    context.database.close()
  }
}

/** List the pairs of entries that look like one chain but are not joined yet. */
async function commandSeams(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = await service.seams(root, {
      depth: flagNumber(flags, 'depth'),
      live: flagSwitch(flags, 'live'),
    })
    const lines = result.candidates.map((candidate) =>
      [
        `[${SEAM_CANDIDATE_LABELS[candidate.kind] ?? candidate.kind}] ${candidate.from.method} ${candidate.from.path}  ↔  ${candidate.to.method} ${candidate.to.path}`,
        `  ${candidate.reason}`,
        `  → ${candidate.action}`,
        ...(candidate.site ? [`  site: ${candidate.site.file}:${candidate.site.line}`] : []),
      ].join('\n'),
    )
    for (const warning of result.warnings) lines.push(`! ${warning}`)
    emit(context, options, lines.join('\n\n') || 'no candidate seam', result)
    return 0
  } finally {
    context.database.close()
  }
}


/**
 * Forget the project.
 *
 * The knowledge of the project is removed; the CodeGraph index of the
 * repository is not touched, because it belongs to the repository.
 */
async function commandUninit(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })

    const keep = flagSwitch(flags, 'keep')
    if (!keep && !flagSwitch(flags, 'yes')) {
      const preview = service.uninitPreview(root)
      const lines = [
        `this would remove everything the tool knows about ${preview.rootPath}:`,
        `  ${preview.removed.entries} entries, ${preview.removed.rules} rules, ${preview.removed.reviews} reviews, ${preview.removed.proposals} proposals, ${preview.removed.aliases} aliases`,
        '',
        'run it again with --yes to remove them,',
        'or with --keep to drop only what the code says (the call chains and the decision points).',
      ]
      options.stderr(`${lines.join('\n')}\n`)
      return 1
    }

    const result = service.uninit(root, { keep })
    const lines = keep
      ? [
          `forgot what the code said about ${result.rootPath} (${result.entries} entries)`,
          'kept: the rules, the reviews and the relations between the entries',
        ]
      : [
          `forgot ${result.rootPath}`,
          `  removed: ${result.removed.entries} entries, ${result.removed.rules} rules, ${result.removed.reviews} reviews, ${result.removed.proposals} proposals, ${result.removed.aliases} aliases`,
        ]
    lines.push('the CodeGraph index and .business-graph/boundaries.yaml are untouched')
    emit(context, options, lines.join('\n'), result)
    return 0
  } finally {
    context.database.close()
  }
}

/**
 * The boundary rules of the repository.
 *
 * The rules say how to recognise the doors CodeGraph does not know: an RPC
 * service, a queue consumer, a scheduled job.
 *
 * A rule and a door are two different things, so they do not share a verb:
 * `boundary rule …` writes the rules, `boundary add` puts a door in by hand,
 * `boundary rm` takes one out, `boundary scan` runs the rules.
 */
async function commandBoundary(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const action = positional[0] ?? 'list'
  const context = openContext(options, flags)
  try {
    const root = resolveRoot(context, options)

    if (action === 'rule') {
      return await commandBoundaryRule(options, flags, context, positional.slice(1), root)
    }

    // The rules, under the old name. `boundary rule list` says it plainly.
    if (action === 'list') {
      return await commandBoundaryRule(options, flags, context, ['list'], root)
    }

    if (action === 'scan') {
      const service = new GraphService({
        store: context.store,
        codeGraph: context.codeGraph,
        defaultProjectRoot: root,
      })
      const result = await service.scanBoundaries(root, {
        write: !flagBoolean(flags, 'dry-run'),
        depth: flagNumber(flags, 'depth'),
        maxFiles: flagNumber(flags, 'max-files'),
        maxPerRule: flagNumber(flags, 'max-per-rule'),
      })
      const lines = result.candidates.map((candidate) => describeCandidate(candidate))
      const head =
        result.candidates.length === 0
          ? result.rules === 0
            ? `no boundary rule in ${boundaryRulesPath(root)}`
            : 'no boundary found — the rules did not point at anything in this repository'
          : `${result.candidates.length} door(s) found by ${result.rules} rule(s)` +
            (flagBoolean(flags, 'dry-run')
              ? '  (dry run: nothing was written)'
              : `  ·  ${result.written} written, ${result.kept} keep the name a person gave them`)
      emit(context, options, [head, ...lines, ...result.warnings.map((w) => `! ${w}`)].join('\n'), result)
      return 0
    }

    // Putting a door in by hand. Adding a door is how a chain begins.
    if (action === 'add' || action === 'new') {
      const kind = flagString(flags, 'kind') as EntryKind | undefined
      const identity = flagString(flags, 'identity') ?? positional[1]
      if (!kind || !identity) {
        throw new Error(
          'usage: business-graph boundary add --kind rpc|mq|job|other --identity <id> --file <path> [--line <n>] [--symbol <name>] [--chain <name>] [--title <text>] [--summary <text>]',
        )
      }
      if (!ENTRY_KINDS.includes(kind) || kind === 'http') {
        throw new Error(`--kind must be one of ${ENTRY_KINDS.filter((k) => k !== 'http').join(' | ')}`)
      }
      const service = new GraphService({
        store: context.store,
        codeGraph: context.codeGraph,
        defaultProjectRoot: root,
      })
      const entry = await service.addBoundary(root, {
        kind,
        identity,
        file: flagString(flags, 'file'),
        line: flagNumber(flags, 'line'),
        symbol: flagString(flags, 'symbol'),
        chain: flagString(flags, 'chain'),
        title: flagString(flags, 'title'),
        summary: flagString(flags, 'summary'),
        depth: flagNumber(flags, 'depth'),
      })
      emit(
        context,
        options,
        `door added: ${entry.method} ${entry.path}  ·  ${entry.title}  ·  ${entry.chain.length} step(s) behind it` +
          (entry.product ? `  ·  chain: ${entry.product}` : ''),
        entry,
      )
      return 0
    }

    // Taking a door out again.
    if (action === 'rm') {
      const method = flagString(flags, 'method')
      const path = flagString(flags, 'path')
      if (!method || !path) {
        throw new Error(
          'usage: business-graph boundary rm --method <METHOD> --path <PATH> [--yes]',
        )
      }
      const service = new GraphService({
        store: context.store,
        codeGraph: context.codeGraph,
        defaultProjectRoot: root,
      })
      const preview = service.removeBoundaryPreview(root, method, path)
      if (!preview.entry) {
        throw new Error(`there is no door ${method.toUpperCase()} ${path} in this project`)
      }
      if (preview.rules > 0 && !flagSwitch(flags, 'yes')) {
        options.stderr(
          [
            `${preview.entry.method} ${preview.entry.path} carries ${preview.rules} rule(s) that a person wrote.`,
            'run it again with --yes to remove the door and the rules with it.',
          ].join('\n') + '\n',
        )
        return 1
      }
      const removed = service.removeBoundary(root, method, path)
      emit(
        context,
        options,
        `door removed: ${removed.method} ${removed.path}` +
          (removed.rules > 0 ? `  ·  ${removed.rules} rule(s) went with it` : ''),
        removed,
      )
      return 0
    }

    throw new Error('usage: business-graph boundary rule list|add|rm | boundary add|rm|scan')
  } finally {
    context.database.close()
  }
}

/**
 * The rules that say how a door looks.
 *
 * A rule is a shape in the code: an annotation, a path, a symbol, an
 * interface a class implements. It is written into
 * `.business-graph/boundaries.yaml` of the repository, so it is reviewed and
 * shipped with the code it describes.
 */
async function commandBoundaryRule(
  options: CliOptions,
  flags: Flags,
  context: Context,
  positional: string[],
  root: string,
): Promise<number> {
  const action = positional[0] ?? 'list'

  if (action === 'list') {
    const rules = loadBoundaryRules(root)
    const lines = rules.map(describeBoundaryRule)
    emit(
      context,
      options,
      lines.join('\n') || `no boundary rule in ${boundaryRulesPath(root)}`,
      rules,
    )
    return 0
  }

  if (action === 'add') {
    const name = flagString(flags, 'name')
    const kind = flagString(flags, 'kind')
    if (!name || !kind) {
      throw new Error(
        'usage: business-graph boundary rule add --name <name> --kind http|rpc|mq|job|other [--annotation <a> ...] [--glob <pattern>] [--symbol <pattern>] [--implements <interface>] [--scope class|method] [--identity <template>] [--chain <name>] [--title <text>]',
      )
    }
    const rules = loadBoundaryRules(root)
    const rule: BoundaryRule = {
      name,
      kind: kind as BoundaryRule['kind'],
    }
    const annotations = flagList(flags, 'annotation') ?? []
    const glob = flagString(flags, 'glob')
    const symbol = flagString(flags, 'symbol')
    const implementsGlob = flagString(flags, 'implements')
    if (annotations.length > 0 || glob || symbol || implementsGlob) {
      rule.match = {}
      if (annotations.length > 0) rule.match.annotations = annotations
      if (glob) rule.match.path = glob
      if (symbol) rule.match.symbol = symbol
      if (implementsGlob) rule.match.implements = implementsGlob
    }
    const scope = flagString(flags, 'scope')
    if (scope === 'class' || scope === 'method') rule.scope = scope
    const identity = flagString(flags, 'identity')
    if (identity) rule.identity = identity
    const chain = flagString(flags, 'chain')
    if (chain) rule.chain = chain
    const title = flagString(flags, 'title')
    if (title) rule.title = title

    const index = rules.findIndex((item) => item.name === name)
    if (index >= 0) rules[index] = rule
    else rules.push(rule)
    const path = saveBoundaryRules(root, rules)
    emit(context, options, `rule saved: ${describeBoundaryRule(rule)}  →  ${path}`, rule)
    return 0
  }

  if (action === 'rm') {
    const name = positional[1] ?? flagString(flags, 'name')
    if (!name) {
      throw new Error('usage: business-graph boundary rule rm <name>')
    }
    const rules = loadBoundaryRules(root)
    const kept = rules.filter((rule) => rule.name !== name)
    if (kept.length === rules.length) {
      throw new Error(`no rule named "${name}" in ${boundaryRulesPath(root)}`)
    }
    const path = saveBoundaryRules(root, kept)
    emit(context, options, `rule removed: ${name}  →  ${path}`, { name })
    return 0
  }

  throw new Error('usage: business-graph boundary rule list|add|rm')
}

/**
 * Write down what a boundary is: the chain it belongs to, its name, its
 * summary. The analysis said what the code does; this says what the business
 * calls it.
 */
async function commandDescribe(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const method = flagString(flags, 'method')
    const path = flagString(flags, 'path')
    if (!method || !path) {
      throw new Error(
        'usage: business-graph describe --method <METHOD> --path <PATH> [--chain <name>] [--title <text>] [--summary <text>] [--lane <name>]',
      )
    }
    const root = resolveRoot(context, options)
    const service = new GraphService({
      store: context.store,
      codeGraph: context.codeGraph,
      defaultProjectRoot: root,
    })
    const result = service.describe(root, {
      method,
      path,
      chain: flagString(flags, 'chain'),
      title: flagString(flags, 'title'),
      summary: flagString(flags, 'summary'),
      lane: flagString(flags, 'lane'),
    })
    const changed = Object.entries(result.changed)
      .filter(([, value]) => value)
      .map(([key]) => key)
    emit(
      context,
      options,
      `described ${method} ${path}: ${changed.length > 0 ? changed.join(', ') : 'nothing changed'}`,
      result,
    )
    return 0
  } finally {
    context.database.close()
  }
}

async function commandAlias(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const term = positional.join(' ').trim()
    const target = flagString(flags, 'target')
    if (!term || !target) {
      throw new Error(
        'usage: business-graph alias <term> --target <node id> [--kind entry|capability|rule|decision|symbol] [--label <text>] [--note <text>]',
      )
    }
    const alias = context.store.saveAlias({
      projectId: context.project ?? '',
      term,
      targetId: target,
      targetKind: flagString(flags, 'kind') ?? 'entry',
      label: flagString(flags, 'label') ?? '',
      note: flagString(flags, 'note') ?? '',
    })
    emit(context, options, `alias saved: ${alias.term} → ${alias.targetId}`, alias)
    return 0
  } finally {
    context.database.close()
  }
}

async function commandAliases(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const aliases = context.store.listAliases(context.project)
    const lines = aliases.map(
      (alias) => `${alias.term}  →  [${alias.targetKind}] ${alias.targetId}`,
    )
    emit(context, options, lines.join('\n') || 'no aliases yet', aliases)
    return 0
  } finally {
    context.database.close()
  }
}

async function commandList(options: CliOptions, flags: Flags): Promise<number> {
  const context = openContext(options, flags)
  try {
    const project = context.store.getProjectByPath(resolveRoot(context, options))
    const { profiles, total } = project
      ? context.store.queryProfiles({ projectId: project.id, limit: flagNumber(flags, 'limit') ?? 50 })
      : { profiles: [], total: 0 }
    const lines = profiles.map(
      (profile) =>
        `${profile.status === 'confirmed' ? '✓' : '·'} ${profile.method.padEnd(6)} ${profile.path}  — ${profile.title || '(无标题)'}  [${profile.ruleCount} rules]`,
    )
    emit(context, options, `${total} entries\n\n${lines.join('\n')}`, profiles)
    return 0
  } finally {
    context.database.close()
  }
}

async function commandExport(
  options: CliOptions,
  flags: Flags,
  positional: string[],
): Promise<number> {
  const context = openContext(options, flags)
  try {
    const outDir = resolve(flagString(flags, 'out') ?? positional[0] ?? 'business-graph-export')
    const { graph, warnings } = buildGraph(context.store, {
      projectRoot: context.project,
      // A large project has more entries than a page can hold; the limit
      // keeps the export to what a person can look at.
      limit: flagNumber(flags, 'limit'),
    })

    // The chain axis of the page: the chains of the project and the pairs
    // that are not joined yet. A project without a CodeGraph index still
    // exports, it just exports without the axis.
    let chains: ChainView | undefined
    const chainWarnings: string[] = []
    try {
      const root = resolveRoot(context, options)
      const service = new GraphService({
        store: context.store,
        codeGraph: context.codeGraph,
        defaultProjectRoot: root,
      })
      const chainOptions = {
        depth: flagNumber(flags, 'depth'),
        live: flagSwitch(flags, 'live'),
      }
      const listed = await service.chains(root, chainOptions)
      const seams = await service.seams(root, chainOptions)
      const proposals = await service.proposals(root, { status: 'all' })
      chains = {
        chains: listed.chains,
        unchained: listed.unchained,
        candidates: seams.candidates,
        proposals: proposals.proposals,
      }
      chainWarnings.push(...listed.warnings, ...seams.warnings)
    } catch (error) {
      chainWarnings.push(`没有画出业务链：${error instanceof Error ? error.message : String(error)}`)
    }

    const graphResult = exportGraph(graph, {
      outDir,
      title: flagString(flags, 'title'),
      chains,
    })
    const files = [...graphResult.files]

    const term = flagString(flags, 'term')
    if (term) {
      const paths: PathsResult = await tracePaths(context.store, context.codeGraph, term, {
        projectRoot: resolveRoot(context, options),
      })
      const pathsResult = exportPaths([paths], { outDir })
      files.push(...pathsResult.files)
    }

    const lines = [
      `exported to ${outDir}`,
      ...files.map((file) => `  ${file.kind.padEnd(8)} ${file.path} (${file.bytes} bytes)`),
      ...warnings.map((warning) => `! ${warning}`),
      ...chainWarnings.map((warning) => `! ${warning}`),
    ]
    emit(context, options, lines.join('\n'), { outDir, files })
    return 0
  } finally {
    context.database.close()
  }
}

/* ------------------------------------------------------------------ */
/* help                                                                */
/* ------------------------------------------------------------------ */

function printHelp(options: CliOptions): void {
  options.stdout(
    [
      `business-graph ${VERSION} — 把产品知识绑到代码上`,
      '',
      '用法：',
      '  business-graph <command> [options]',
      '',
      '命令：',
      '',
      '  看代码：',
      '  init [--project <path>]              登记仓库，读取 CodeGraph 索引',
      '  uninit [--keep] [--yes]              忘记这个仓库（--keep 只清分析缓存）',
      '  catalog [--method M] [--contains s]  列出仓库里的入口',
      '  analyze <METHOD> <PATH>              分析一个入口：调用链 + 决策点',
      '  analyze --all [--method M] [--contains s] [--limit n]',
      '                                       扫完项目里所有入口（大项目要跑几分钟）',
      '         [--with-pages]               连前端的页面路由一起算',
      '         [--candidates n]            每个入口最多记多少个决策点（默认 24）',
      '',
      '  写业务知识：',
      '  describe --method M --path P \\',
      '            [--chain <链名>] [--title <名字>] [--summary <一句话>]',
      '            [--lane <泳道>]',
      '                                        给入口起业务名，认领它属于哪条链，',
      '                                        说清谁负责这一步（泳道）',
      '  confirm --method M --path P \\',
      '         --decision <file:line> \\',
      '         --title <规则名> --statement <规则说明> --kind <kind>',
      '                                        把一个决策点沉淀成产品规则',
      '  review --method M --path P --items <json>',
      '                                        批量评审决策点：确认成规则，或标记为无关',
      '  resolve <term>                       这个词指的是产品的哪一块',
      '  paths <term>                         改动这个词会碰到什么',
      '  alias <term> --target <node id>      给节点起一个业务名字',
      '  aliases                              列出业务名字',
      '  coverage [--limit <n>]               知识覆盖率地图：还有什么没人讲清楚',
      '',
      '  串业务链：',
      '  chains [--product <name>] [--live]   列出业务链：入口按业务名排成一条链',
      '  chain <name> [--live]                看一条链：每一步的代码、缝和空缺',
      '  chain create <name> [--title <名字>] [--summary <说明>]',
      '                                        把一条链写下来：顺序从此由你说了算',
      '  chain add <name> <METHOD> <PATH> [--at <n>]',
      '                                        把一个门放进链里',
      '  chain rm <name> <METHOD> <PATH>      把一个门从链里拿出来',
      '  chain move <name> <METHOD> <PATH> --to <n>',
      '                                        把一个门挪到链里的另一个位置',
      '  chain set <name> [--title <名字>] [--summary <说明>]',
      '                                        给链起名字、写说明',
      '  chain delete <name>                  删掉一条链（链上的门还在）',
      '  seams [--live]                       列出还没接上的入口对：它们可能是一件事的两半',
      '  propose link <链 A> <链 B>             申请把两条业务链连起来（等审批）',
      '           [--reason <为什么>] [--via <表|文件|topic>]',
      '           [--channel <rpc|mq|http>] [--retry <重试策略>]',
      '           [--from-method M --from-path P]',
      '           [--to-method M --to-path P]  同一条链的两步也要点名，才知道谁在前',
      '  proposals [--status <s>] [--chain <name>]  列出连接申请',
      '  approve [<id> ...] [--all] [--chain <name>]  通过连接申请',
      '  reject [<id> ...] [--all] [--chain <name>]   否决连接申请',
      '',
      '  补上 CodeGraph 不知道的门：',
      '  boundary rule list                   列出边界规则（RPC / MQ / 定时任务）',
      '  boundary rule add --name <n> --kind rpc|mq|job|http \\',
      '           [--annotation <a> ...] [--glob <pattern>] [--symbol <pattern>] \\',
      '           [--implements <接口>] [--scope class|method] [--identity <模板>] \\',
      '           [--chain <链名>] [--title <名字>]',
      '                                        写一条规则：这个形状的代码就是一个门',
      '  boundary rule rm <name>              删掉一条规则',
      '  boundary scan [--dry-run] [--depth <n>]',
      '           [--max-files <n>] [--max-per-rule <n>]',
      '                                        按规则找门：把找到的入口写进图里',
      '  boundary add --kind rpc|mq|job|other --identity <id> --file <path>',
      '           [--line <n>] [--symbol <name>] [--chain <链名>] [--title <名字>]',
      '           [--summary <说明>]',
      '                                        手工加一个门：加一个门就是开一条链',
      '  boundary rm --method <M> --path <P> [--yes]',
      '                                        拿掉一个门（带着它身上的规则一起）',
      '',
      '  输出：',
      '  serve [--port <n>]                    起一个本地页面，链上可点「连接」提交申请',
      '                                         /wiring 是连线台：人工连接各条链并修改',
      '  list                                 列出已知入口',
      '  export [--out <dir>] [--term <term>] [--limit n] [--live]',
      '                                       导出 index.html / graph.json / paths.md',
      '',
      '全局选项：',
      '  --home <dir>        数据目录（默认 ~/.business-graph，或 $BUSINESS_GRAPH_HOME）',
      '  --project <path>    仓库路径',
      '  --json              以 JSON 输出',
      '  --codegraph-bin <p> CodeGraph 可执行文件（默认 $CODEGRAPH_BIN，或 PATH 上的 codegraph）',
      '  --codegraph-timeout <ms> 单次 CodeGraph 调用上限（默认 60000，或 $CODEGRAPH_TIMEOUT_MS）',
      '  --live               重新读一遍代码，而不是用分析时记下的调用链',
      '',
      `规则类型：${RULE_KINDS.join(' / ')}`,
      '',
    ].join('\n'),
  )
}
