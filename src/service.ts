/**
 * The service facade.
 *
 * Both the model-facing tools and the sidebar IPC routes talk to this class,
 * so the two halves can never drift apart: whatever the sidebar shows is
 * exactly what the agent sees.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import type {
  ProductEntry,
  ProductEntrySummary,
  BusinessRule,
  BindingEvidence,
  BindingMode,
  BindingSource,
  BindingTarget,
  BranchCoverage,
  ChainLinkProposal,
  ChainStep,
  CoverageMap,
  CoverageWarning,
  ProfileStatus,
  ProjectInfo,
  ProposalStatus,
  RuleKind,
  RuntimeBinding,
  SourceRef,
} from './protocol.js'
import {
  buildCallChain,
  chainToSteps,
  collectDecisionCandidates,
  extractSignature,
  groupRoutesByFile,
  readSourceWindow,
  readTextFile,
  resolveRoute,
  scoreRouteSignals,
} from './analysis.js'
import type { DecisionCandidate, RouteMatchKind, RouteSignals } from './analysis.js'
import type { CodeGraph, CodeGraphRoute } from './codegraph.js'
import { buildChains, buildSeamCandidates } from './chain.js'
import type { BusinessChain, ChainEntry, ChainOptions, SeamCandidate } from './chain.js'
import { buildCoverageMap } from './coverage.js'
import type { CoverageOptions, CoverageRoute } from './coverage.js'
import { recentCommitCount } from './git.js'
import type { BindingQuery, KnowledgeStore, ProfileQuery, SaveProfileInput } from './store.js'
import { projectId } from './store.js'
import { rememberAnalysis, rememberBinding, reviewCandidates } from './query.js'
import type { RememberAnalysisResult, ReviewInput, ReviewResult } from './query.js'

/** Options of the service. */
export interface GraphServiceOptions {
  store: KnowledgeStore
  codeGraph: CodeGraph
  /**
   * Repository used when a caller does not name one.
   *
   * The fallback chain is: the explicit argument, this configuration value,
   * the project that was used last, and finally the working directory of the
   * host. The last one is almost never right, so it is reported as a warning
   * rather than used silently.
   */
  defaultProjectRoot?: string
  logger?: { warn?: (message: string) => void; info?: (message: string) => void }
}

/** One route of the catalogue, with the signals that make it interesting. */
export interface CatalogRoute extends CodeGraphRoute {
  score: number
  reasons: string[]
  testCount: number
}

/** The result of a catalogue query. */
export interface CatalogResult {
  project: ProjectInfo
  total: number
  routes: CatalogRoute[]
  codegraph: {
    initialized: boolean
    fileCount: number
    nodeCount: number
    routeCount: number
    lastIndexed: string | null
    pendingChanges: { added: number; modified: number; removed: number }
  }
  warnings: string[]
}

/** What to ask for when a whole project is read into the graph. */
export interface AnalyzeAllOptions {
  /** Only the entries with this method. */
  method?: string
  /** Only the entries whose path holds this text. */
  contains?: string
  /** How deep the call chain of an entry is walked. */
  depth?: number
  /** How many decision points one entry may record. */
  maxCandidates?: number
  /** How many entries at most. */
  limit?: number
  /** Read the page routes of a front end as well. */
  withPages?: boolean
  /** Told what happened after every entry. */
  onProgress?: (progress: {
    done: number
    total: number
    method: string
    path: string
    steps?: number
    decisions?: number
    error?: string
  }) => void
}

/** One entry that was read into the graph. */
export interface AnalyzeAllEntry {
  method: string
  path: string
  steps: number
  decisions: number
}

/** The result of reading a whole project into the graph. */
export interface AnalyzeAllResult {
  project: ProjectInfo
  /** How many entries were read. */
  analysed: number
  /** How many could not be read. */
  failed: number
  /** How many page routes were left out. */
  skipped: number
  entries: AnalyzeAllEntry[]
  failures: string[]
  warnings: string[]
}

/**
 * The result of reading the chains of a project.
 */
export interface ChainListResult {
  project: ProjectInfo
  chains: BusinessChain[]
  /** The entries that belong to no chain. */
  unchained: ChainEntry[]
  warnings: string[]
}

/**
 * The result of reading one chain.
 */
export interface ChainDetailResult {
  project: ProjectInfo
  chain: BusinessChain | null
  warnings: string[]
}

/**
 * The result of reading the seam candidates.
 */
export interface SeamResult {
  project: ProjectInfo
  candidates: SeamCandidate[]
  warnings: string[]
}

/** What to ask for when two chains should be joined. */
export interface ProposeLinkInput {
  /** The chain that comes first, by name. */
  from: string
  /** The chain that comes after, by name. */
  to: string
  /** The entry of the first chain that hands the result over. */
  fromEntry?: { method: string; path: string }
  /** The entry of the second chain that picks the result up. */
  toEntry?: { method: string; path: string }
  /** One sentence: why the two chains should be joined. */
  reason?: string
  /** Where the relation was seen, as `file:line`. */
  evidence?: string[]
  /** Who asks for it. */
  actor?: string
}

/**
 * The result of asking for two chains to be joined.
 */
export interface ProposalResult {
  project: ProjectInfo
  proposal: ChainLinkProposal
  warnings: string[]
}

/**
 * The result of reading the proposals.
 */
export interface ProposalListResult {
  project: ProjectInfo
  proposals: ChainLinkProposal[]
  warnings: string[]
}

/**
 * The result of deciding one or more proposals.
 */
export interface DecisionResult {
  project: ProjectInfo
  /** The proposals that were decided. */
  decided: ChainLinkProposal[]
  /** The proposals that were not decided, and why. */
  skipped: { id: string; reason: string }[]
  warnings: string[]
}

/** The entry point of one API, read from the source. */
export interface EntryContract {
  file: string
  line: number
  signature: string
  parameters: string[]
}

/** The result of analysing one API entry. */
export interface AnalysisResult {
  project: ProjectInfo
  route: CodeGraphRoute
  match: RouteMatchKind
  alternatives: CodeGraphRoute[]
  chain: ChainStep[]
  candidates: DecisionCandidate[]
  entry: EntryContract | null
  dependencies: string[]
  files: string[]
  warnings: string[]
  /**
   * What a real run took. Always empty in this version: the dynamic layer is
   * reserved, not implemented.
   */
  branches: BranchCoverage[]
}

/** Options of {@link GraphService.analyze}. */
export interface AnalyzeOptions {
  depth?: number
  maxCandidates?: number
  includeSource?: boolean
}

/** Options of {@link GraphService.catalog}. */
export interface CatalogOptions {
  method?: string
  contains?: string
  limit?: number
  signals?: boolean
}

/** What one runtime binding is made of. */
export interface BindOptions {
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
  /** How we know. */
  evidence?: BindingEvidence[]
  /** `candidate` until somebody confirmed the fact. */
  status?: 'candidate' | 'confirmed'
}

/** What recording a binding produced. */
export interface BindResult {
  /** The binding as it is now stored. */
  binding: RuntimeBinding
  /** True when the entry the binding belongs to is known in the graph. */
  entryKnown: boolean
  /** What could not be verified on the static side. */
  warnings: string[]
}

/**
 * Python modules that are part of the language, not a dependency.
 */
const PYTHON_STDLIB = new Set([
  'abc', 'argparse', 'ast', 'asyncio', 'base64', 'collections', 'contextlib', 'copy',
  'csv', 'dataclasses', 'datetime', 'decimal', 'enum', 'functools', 'hashlib', 'io',
  'itertools', 'json', 'logging', 'math', 'os', 'pathlib', 'random', 're', 'secrets',
  'shutil', 'signal', 'socket', 'ssl', 'statistics', 'string', 'struct', 'subprocess',
  'tempfile', 'textwrap', 'threading', 'time', 'traceback', 'typing', 'urllib', 'uuid',
  'warnings', 'zoneinfo',
])

/**
 * Node modules that are part of the platform, not a dependency.
 */
const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'http', 'https', 'os',
  'path', 'process', 'stream', 'string', 'url', 'util', 'zlib',
])

/**
 * How many branch candidates one entry keeps.
 *
 * The scanner finds every `if` in the chain; the graph can only show a
 * readable number of them. The rest stay in the code — the list here is the
 * shortlist, not the truth.
 */
const MAX_STORED_CANDIDATES = 120

/**
 * The service the tools and the IPC routes share.
 */
export class GraphService {
  constructor(private readonly options: GraphServiceOptions) {}

  private get store(): KnowledgeStore {
    return this.options.store
  }

  private get codeGraph(): CodeGraph {
    return this.options.codeGraph
  }

  private warn(message: string): void {
    try {
      this.options.logger?.warn?.(`business-graph: ${message}`)
    } catch {
      // A logger that throws is not worth a failure.
    }
  }

  /**
   * Which repository a call is about.
   *
   * @returns the path and whether it had to be guessed.
   */
  resolveProjectRoot(explicit?: string): { root: string; guessed: boolean } {
    const given = explicit?.trim()
    if (given) return { root: resolve(given), guessed: false }
    const configured = this.options.defaultProjectRoot?.trim()
    if (configured) return { root: resolve(configured), guessed: true }
    const projects = this.store.listProjects()
    if (projects.length > 0) return { root: projects[0].rootPath, guessed: true }
    return { root: resolve(process.cwd()), guessed: true }
  }

  /**
   * Register the project and refresh its route count.
   */
  async project(rootPath: string): Promise<ProjectInfo> {
    const root = resolve(rootPath)
    const status = await this.codeGraph.status(root)
    const existing = this.store.getProjectByPath(root)
    return this.store.upsertProject({
      rootPath: root,
      name: existing?.name ?? basename(root),
      framework: existing?.framework ?? status.languages.join('/'),
      routeCount: status.routeCount,
    })
  }

  /**
   * The route catalogue of a project, optionally ranked.
   */
  async catalog(rootPath: string, options: CatalogOptions = {}): Promise<CatalogResult> {
    const root = resolve(rootPath)
    const warnings: string[] = []
    const status = await this.codeGraph.status(root)
    if (!status.initialized) {
      return {
        project: await this.project(root),
        total: 0,
        routes: [],
        codegraph: {
          initialized: false,
          fileCount: status.fileCount,
          nodeCount: status.nodeCount,
          routeCount: 0,
          lastIndexed: status.lastIndexed,
          pendingChanges: status.pendingChanges,
        },
        warnings: [
          `${root} has no CodeGraph index. Run \`codegraph init ${root}\` first; the plugin reads the index, it does not build its own.`,
        ],
      }
    }

    const project = await this.project(root)
    const all = await this.codeGraph.routes(root)
    let routes = all

    if (options.method) {
      const wanted = options.method.trim().toUpperCase()
      routes = routes.filter((route) => !wanted || route.method === wanted)
    }
    if (options.contains) {
      const needle = options.contains.trim().toLowerCase()
      routes = routes.filter(
        (route) =>
          route.path.toLowerCase().includes(needle) ||
          route.file.toLowerCase().includes(needle),
      )
    }

    const limit = Math.max(1, Math.min(options.limit ?? 60, 500))
    let scored: RouteSignals[]
    if (options.signals === false) {
      scored = routes.map((route) => ({
        route,
        testCount: 0,
        dependentCount: 0,
        siblingRoutes: 0,
        recentCommits: 0,
        score: 0,
        reasons: [],
      }))
    } else {
      scored = await this.scoreRoutes(root, routes, all)
    }

    scored.sort((a, b) => b.score - a.score || a.route.path.localeCompare(b.route.path))

    return {
      project,
      total: routes.length,
      routes: scored.slice(0, limit).map((entry) => ({
        ...entry.route,
        score: entry.score,
        reasons: entry.reasons,
        testCount: entry.testCount,
      })),
      codegraph: {
        initialized: true,
        fileCount: status.fileCount,
        nodeCount: status.nodeCount,
        routeCount: status.routeCount,
        lastIndexed: status.lastIndexed,
        pendingChanges: status.pendingChanges,
      },
      warnings,
    }
  }

  /**
   * Analyse one API entry: the chain behind it and the decisions inside it.
   */
  async analyze(
    rootPath: string,
    method: string,
    path: string,
    options: AnalyzeOptions = {},
  ): Promise<AnalysisResult> {
    const root = resolve(rootPath)
    const warnings: string[] = []
    const project = await this.project(root)

    const status = await this.codeGraph.status(root)
    if (!status.initialized) {
      throw new Error(
        `${root} has no CodeGraph index. Run \`codegraph init ${root}\` before analysing it.`,
      )
    }

    const routes = await this.codeGraph.routes(root)
    const resolution = resolveRoute(routes, method, path)
    if (!resolution) {
      throw new Error(
        `no route matches ${method || 'ANY'} ${path} in ${root}. ` +
          `Call api_catalog first to see the ${routes.length} routes CodeGraph knows.`,
      )
    }
    if (resolution.match !== 'exact') {
      warnings.push(
        `the route was matched by ${resolution.match}, not by an exact method and path. ` +
          `Check the alternatives before trusting the chain.`,
      )
    }

    const route = resolution.route
    const chainNodes = await buildCallChain(this.codeGraph, root, route, {
      maxDepth: options.depth ?? 3,
    })
    const chain = chainToSteps(chainNodes)

    const files = [...new Set([route.file, ...chain.map((step) => step.file)])]
    const candidates = collectDecisionCandidates(root, files, {
      maxTotal: options.maxCandidates ?? 80,
    })

    const entry = this.readEntry(root, route)
    const dependencies = extractDependencies(root, files)

    if (chain.length === 0) {
      warnings.push(
        'CodeGraph found no callee for this route. The handler may be reached through a decorator or a dynamic dispatch.',
      )
    }
    if (candidates.length === 0) {
      warnings.push('no decision candidate was found in the files of this chain.')
    }
    if (status.pendingChanges.added + status.pendingChanges.modified + status.pendingChanges.removed > 0) {
      warnings.push(
        'the CodeGraph index is behind the working tree; run `codegraph sync` for an exact chain.',
      )
    }

    return {
      project,
      route,
      match: resolution.match,
      alternatives: resolution.alternatives,
      chain,
      candidates,
      entry,
      dependencies,
      files,
      warnings,
      branches: [],
    }
  }

  /**
   * Read every entry of the project into the graph.
   *
   * A large project has hundreds of entries, and a customer should not have
   * to name them one by one to get a graph. This walks the index once,
   * records the call chain and the branches of every entry, and reports its
   * progress as it goes — a run over a big repository takes minutes.
   *
   * The page routes of a front end have no method: they are screens, not
   * entries of the product, so they stay out unless they are asked for.
   */
  async analyzeAll(rootPath: string, options: AnalyzeAllOptions = {}): Promise<AnalyzeAllResult> {
    const root = resolve(rootPath)
    const project = await this.project(root)
    const status = await this.codeGraph.status(root)
    if (!status.initialized) {
      throw new Error(
        `${root} has no CodeGraph index. Run \`codegraph init ${root}\` before analysing it.`,
      )
    }

    const routes = await this.codeGraph.routes(root)
    const method = options.method?.trim().toUpperCase()
    const contains = options.contains?.trim()
    const wanted = routes.filter((route) => {
      if (method && route.method.toUpperCase() !== method) return false
      if (contains && !route.path.includes(contains)) return false
      if (!options.withPages && !route.method?.trim()) return false
      return true
    })
    const selected = wanted.slice(0, Math.max(1, options.limit ?? wanted.length))
    if (selected.length === 0) {
      throw new Error(
        `no route matches ${method ?? 'ANY'} ${contains ?? ''} in ${root}. ` +
          `CodeGraph knows ${routes.length} routes.`,
      )
    }

    // The files are read once, not once per entry.
    const cache = new Map<string, string>()
    const entries: AnalyzeAllEntry[] = []
    const failures: string[] = []
    for (let index = 0; index < selected.length; index += 1) {
      const route = selected[index]
      try {
        const chainNodes = await buildCallChain(this.codeGraph, root, route, {
          maxDepth: options.depth ?? 3,
        })
        const chain = chainToSteps(chainNodes)
        const files = [...new Set([route.file, ...chain.map((step) => step.file)])]
        const candidates = collectDecisionCandidates(root, files, {
          maxTotal: options.maxCandidates ?? 60,
          cache,
        })
        this.writeEntry(project.id, route.method, route.path, chain, candidates)
        const info = {
          method: route.method,
          path: route.path,
          steps: chain.length,
          decisions: candidates.length,
        }
        entries.push(info)
        options.onProgress?.({ done: index + 1, total: selected.length, ...info })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`${route.method} ${route.path}: ${message}`)
        options.onProgress?.({
          done: index + 1,
          total: selected.length,
          method: route.method,
          path: route.path,
          error: message,
        })
      }
    }

    const pages = routes.length - routes.filter((route) => route.method?.trim()).length
    const warnings: string[] = []
    if (pages > 0 && !options.withPages) {
      warnings.push(`skipped ${pages} page routes (no HTTP method)`)
    }
    return {
      project,
      analysed: entries.length,
      failed: failures.length,
      skipped: pages,
      entries,
      failures,
      warnings,
    }
  }

  /**
   * Write one entry into the knowledge base, keeping what is already known.
   *
   * An analysis writes the chain and the branches. It never touches the
   * rules, the name or the product: those are what a human decided.
   */
  private writeEntry(
    projectId: string,
    method: string,
    path: string,
    chain: ChainStep[],
    candidates: DecisionCandidate[],
  ): void {
    const existing = this.store.getProfileByRoute(projectId, method, path)
    this.store.saveProfile({
      projectId,
      method,
      path,
      title: existing?.title ?? '',
      summary: existing?.summary ?? '',
      product: existing?.product ?? '',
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
   * Write what an analysis found into the knowledge base.
   *
   * Analysing is how the knowledge base grows: the entry, the chain behind it
   * and the places where it decides something are written down, so the graph
   * can show them and the next requirement can be weighed against them.
   *
   * The rules are never touched. A rule is what a human accepted; an
   * analysis only knows where to look for one.
   */
  rememberAnalysis(rootPath: string, result: AnalysisResult): RememberAnalysisResult {
    return rememberAnalysis(this.store, {
      projectRoot: resolve(rootPath),
      method: result.route.method,
      path: result.route.path,
      chain: result.chain,
      candidates: result.candidates.slice(0, MAX_STORED_CANDIDATES),
      dependencies: result.dependencies,
      dataContract: result.entry
        ? {
            signature: result.entry.signature,
            parameters: result.entry.parameters,
            file: result.entry.file,
            line: result.entry.line,
          }
        : undefined,
    })
  }

  /**
   * Record one data-driven relation: the place where the product is assembled
   * by data instead of by code.
   *
   * The service checks what it can — does the site exist in the repository,
   * does the line exist in the file, is the entry known, do the implementations
   * exist — and reports the rest as warnings. A binding whose evidence is a
   * database query or an answer from a person is worth having even when the
   * static side cannot verify it; the warnings are what tells the reader how
   * much to trust it.
   */
  bind(rootPath: string, input: BindOptions): BindResult {
    const root = resolve(rootPath)
    const warnings: string[] = []

    const siteFile = input.site.file.trim()
    if (!siteFile) throw new Error('a binding needs the file of its site')
    const sitePath = join(root, siteFile)
    if (!existsSync(sitePath)) {
      warnings.push(
        `${siteFile} is not a file in this repository — check the path relative to the project root`,
      )
    } else if (input.site.line && input.site.line > 1) {
      const lines = readFileSync(sitePath, 'utf8').split('\n').length
      if (input.site.line > lines) {
        warnings.push(
          `${siteFile} has ${lines} lines, so line ${input.site.line} is past its end`,
        )
      }
    }

    const targets = (input.targets ?? []).filter((target) => target.file?.trim())
    for (const target of targets) {
      if (!existsSync(join(root, target.file))) {
        warnings.push(
          `${target.file} is not a file in this repository — the implementation it points at cannot be found`,
        )
      }
    }

    let entryKnown = false
    const method = (input.method ?? '').trim().toUpperCase()
    const path = (input.path ?? '').trim()
    if (method && path) {
      const profile = this.getProfileByRoute(root, method, path)
      entryKnown = profile !== null
      if (!entryKnown) {
        warnings.push(
          `${method} ${path} is not in the graph yet — analyse the entry first, so the binding has something to hang on`,
        )
      }
    } else if (!method && !path) {
      warnings.push(
        'the binding names no entry — it will sit beside the code instead of on a route',
      )
    }

    const binding = rememberBinding(this.store, {
      projectRoot: root,
      method,
      path,
      mode: input.mode ?? 'dispatch',
      site: { file: siteFile, line: input.site.line ?? 0, symbol: input.site.symbol },
      source: input.source,
      targets,
      evidence: input.evidence ?? [],
      status: input.status ?? 'candidate',
    })

    return { binding, entryKnown, warnings }
  }

  /** The runtime bindings of a project, or of one entry inside it. */
  listBindings(rootPath: string, query: BindingQuery = {}): RuntimeBinding[] {
    const root = resolve(rootPath)
    const id = projectId(root)
    return this.store.listBindings({
      projectId: query.projectId ?? id,
      method: query.method,
      path: query.path,
      sourceName: query.sourceName,
    })
  }

  /**
   * Review a batch of decision points in one round.
   *
   * This is the handover loop: an agent reads the code, decides which points
   * carry a rule and which are just plumbing, and hands the whole round over
   * at once. One bad point never stops the round.
   */
  review(rootPath: string, input: ReviewInput): ReviewResult {
    return reviewCandidates(this.store, {
      ...input,
      projectRoot: resolve(rootPath),
    })
  }

  /**
   * The knowledge coverage map of a project.
   *
   * The routes of the repository are part of the answer: a route nobody
   * analysed is a blank row, and a blank row is the work list.
   */
  async coverage(rootPath: string, options: CoverageOptions = {}): Promise<CoverageMap> {
    const root = resolve(rootPath)
    const project = this.store.getProjectByPath(root)
    const warnings: CoverageWarning[] = []

    let routes: CoverageRoute[] = []
    const status = await this.codeGraph.status(root)
    if (!status.initialized) {
      warnings.push({
        code: 'no-codegraph-index',
        text: `${root} has no CodeGraph index, so the map shows only the entries that were already analysed. Run \`codegraph init ${root}\` to see the rest.`,
        values: { root },
      })
    } else {
      try {
        routes = (await this.codeGraph.routes(root)).map((route) => ({
          method: route.method,
          path: route.path,
        }))
      } catch (error) {
        warnings.push({
          code: 'route-catalogue-unreadable',
          text: `the route catalogue could not be read: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    const map = buildCoverageMap(this.store, {
      projectId: options.projectId ?? project?.id,
      routes,
      limit: options.limit,
      includeBlank: options.includeBlank,
    })
    return { ...map, warnings: [...map.warnings, ...warnings] }
  }

  /**
   * The project a call is about, and the refusal to guess.
   *
   * The chains are read per project: without a registered project there is
   * nothing to read, and reading every project at once would answer a
   * question nobody asked.
   */
  private requireProject(root: string): ProjectInfo {
    const project = this.store.getProjectByPath(root)
    if (!project) {
      throw new Error(
        `${root} is not registered yet — run \`business-graph init ${root}\` first`,
      )
    }
    return project
  }

  /**
   * The route catalogue of a project.
   *
   * A repository without a CodeGraph index still has chains: what is missing
   * is the code behind the steps, and that is said in a warning rather than
   * thrown.
   */
  private async readRoutes(root: string, warnings: string[]): Promise<CodeGraphRoute[]> {
    const status = await this.codeGraph.status(root)
    if (!status.initialized) {
      warnings.push(
        `${root} has no CodeGraph index, so the seams that need code stay unknown. Run \`codegraph init ${root}\` to see them.`,
      )
      return []
    }
    try {
      return await this.codeGraph.routes(root)
    } catch (error) {
      warnings.push(
        `the route catalogue could not be read: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  }

  /**
   * The business chains of a project.
   *
   * A chain is the entries of one product, in the order the seams give. It is
   * not stored: it is read from the profiles and the bindings every time, so
   * it can never be older than what it is made of.
   */
  async chains(rootPath: string, options: ChainOptions = {}): Promise<ChainListResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const warnings: string[] = []
    const routes = await this.readRoutes(root, warnings)
    const chains = await buildChains(
      {
        store: this.store,
        codeGraph: this.codeGraph,
        projectRoot: root,
        projectId: project.id,
        routes,
      },
      options,
    )

    const entries = this.store.listProfiles(project.id)
    const inChain = new Set(
      chains.flatMap((chain) => chain.steps.map((step) => `${step.method.toUpperCase()} ${step.path}`)),
    )
    const unchained: ChainEntry[] = entries
      .filter((entry) => !inChain.has(`${entry.method.toUpperCase()} ${entry.path}`))
      .map((entry) => ({
        method: entry.method,
        path: entry.path,
        title: entry.title,
        product: (entry.product ?? '').trim(),
      }))

    return { project, chains, unchained, warnings }
  }

  /**
   * One chain of a project.
   *
   * The chain can be named by its id or by its product name; the product name
   * is what a person knows.
   */
  async chain(rootPath: string, name: string, options: ChainOptions = {}): Promise<ChainDetailResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const wanted = name.trim()
    if (!wanted) throw new Error('usage: business-graph chain <chain name or id>')

    const warnings: string[] = []
    const routes = await this.readRoutes(root, warnings)
    const chains = await buildChains(
      {
        store: this.store,
        codeGraph: this.codeGraph,
        projectRoot: root,
        projectId: project.id,
        routes,
      },
      options,
    )
    const chain =
      chains.find((entry) => entry.id === wanted) ??
      chains.find((entry) => entry.name === wanted) ??
      chains.find((entry) => entry.id.endsWith(`:${wanted}`)) ??
      null
    return { project, chain, warnings }
  }

  /**
   * The pairs of entries that look like one chain but are not joined yet.
   *
   * The tool reports where to look; it does not decide what the relation
   * means. `business bind` is how the answer is written down.
   */
  async seams(rootPath: string, options: ChainOptions = {}): Promise<SeamResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const warnings: string[] = []
    const routes = await this.readRoutes(root, warnings)
    const candidates = await buildSeamCandidates(
      {
        store: this.store,
        codeGraph: this.codeGraph,
        projectRoot: root,
        projectId: project.id,
        routes,
      },
      options,
    )
    return { project, candidates, warnings }
  }

  /**
   * Ask for two chains to be joined.
   *
   * The request waits for a decision: the tool does not join anything on its
   * own. When no entry is named, the last step of the first chain and the
   * first step of the second one are used — the place where the result is
   * handed over is where the two chains meet.
   */
  async proposeLink(rootPath: string, input: ProposeLinkInput): Promise<ProposalResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const warnings: string[] = []
    const chains = await buildChains(
      {
        store: this.store,
        codeGraph: this.codeGraph,
        projectRoot: root,
        projectId: project.id,
      },
      { skipCode: true },
    )

    const fromChain = this.findChain(chains, input.from)
    const toChain = this.findChain(chains, input.to)
    if (!fromChain) throw new Error(`there is no chain named ${input.from}`)
    if (!toChain) throw new Error(`there is no chain named ${input.to}`)
    if (fromChain.name === toChain.name) {
      throw new Error(`${fromChain.name} and ${toChain.name} are the same chain`)
    }

    const fromEntry = input.fromEntry
      ? this.findEntry(fromChain, input.fromEntry)
      : fromChain.steps[fromChain.steps.length - 1]
    const toEntry = input.toEntry
      ? this.findEntry(toChain, input.toEntry)
      : toChain.steps[0]
    if (!fromEntry) throw new Error(`${fromChain.name} has no step to start from`)
    if (!toEntry) throw new Error(`${toChain.name} has no step to end at`)

    const proposal = this.store.saveProposal({
      projectId: project.id,
      kind: 'chain_link',
      from: {
        method: fromEntry.method,
        path: fromEntry.path,
        product: fromChain.name,
      },
      to: {
        method: toEntry.method,
        path: toEntry.path,
        product: toChain.name,
      },
      reason: input.reason ?? '',
      evidence: input.evidence ?? [],
      actor: input.actor ?? 'user',
    })
    return { project, proposal, warnings }
  }

  /** The proposals of a project, newest first. */
  async proposals(
    rootPath: string,
    query: { status?: ProposalStatus | 'all'; product?: string } = {},
  ): Promise<ProposalListResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const proposals = this.store.listProposals({
      projectId: project.id,
      status: query.status ?? 'all',
      product: query.product,
    })
    return { project, proposals, warnings: [] }
  }

  /**
   * Decide one or more proposals.
   *
   * An approved proposal joins the two chains: the relation becomes one of the
   * seams the chains are built from. A rejected one is remembered, so the same
   * pair is not proposed again. Nothing is decided twice — the first decision
   * stands.
   */
  async decideProposals(
    rootPath: string,
    ids: string[],
    decision: 'approved' | 'rejected',
    options: { all?: boolean; product?: string } = {},
  ): Promise<DecisionResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const wanted = ids.map((id) => id.trim()).filter(Boolean)
    const candidates = this.store.listProposals({
      projectId: project.id,
      status: 'pending',
      product: options.product,
    })
    const targets = options.all
      ? candidates
      : candidates.filter((proposal) => wanted.includes(proposal.id))

    const decided: ChainLinkProposal[] = []
    const skipped: { id: string; reason: string }[] = []
    for (const proposal of targets) {
      const result = this.store.decideProposal(proposal.id, decision)
      if (!result) {
        skipped.push({ id: proposal.id, reason: 'the proposal is gone' })
        continue
      }
      if (result.status === decision) decided.push(result)
      else skipped.push({ id: proposal.id, reason: `already ${result.status}` })
    }
    for (const id of wanted) {
      if (targets.some((proposal) => proposal.id === id)) continue
      skipped.push({ id, reason: 'no pending proposal with this id' })
    }
    return { project, decided, skipped, warnings: [] }
  }

  /** One chain by name, or by the part of the name a person knows. */
  private findChain(chains: BusinessChain[], name: string): BusinessChain | null {
    const wanted = name.trim()
    if (!wanted) return null
    return (
      chains.find((chain) => chain.name === wanted) ??
      chains.find((chain) => chain.id === wanted) ??
      chains.find((chain) => chain.name.includes(wanted)) ??
      null
    )
  }

  /** One step of a chain, by route. */
  private findEntry(
    chain: BusinessChain,
    entry: { method: string; path: string },
  ): BusinessChain['steps'][number] | null {
    const method = entry.method.trim().toUpperCase()
    const path = entry.path.trim()
    return (
      chain.steps.find(
        (step) => step.method.toUpperCase() === method && step.path === path,
      ) ?? null
    )
  }

  /**
   * Store a profile.
   */
  saveProfile(input: SaveProfileInput): ProductEntry {
    return this.store.saveProfile(input)
  }
  /** One profile by id. */
  getProfile(id: string): ProductEntry | null {
    return this.store.getProfile(id)
  }

  /** One profile by project, method and path. */
  getProfileByRoute(rootPath: string, method: string, path: string): ProductEntry | null {
    const id = projectId(resolve(rootPath))
    return this.store.getProfileByRoute(id, method.toUpperCase(), path)
  }

  /** Search the knowledge base. */
  query(query: ProfileQuery): { profiles: ProductEntrySummary[]; total: number } {
    return this.store.queryProfiles(query)
  }

  /** The projects that are known. */
  listProjects(): ProjectInfo[] {
    return this.store.listProjects()
  }

  /** The counters of the knowledge base. */
  stats(): { projects: number; profiles: number; confirmed: number; rules: number } {
    return this.store.stats()
  }

  /**
   * Score the routes by how much the repository leans on them.
   *
   * The signals are weak on their own — a route has no inbound caller in the
   * index, because HTTP calls are strings — so the file level is used as the
   * proxy: a file with tests and several routes is a surface the product
   * actually uses.
   */
  private async scoreRoutes(
    root: string,
    routes: CodeGraphRoute[],
    all: CodeGraphRoute[],
  ): Promise<RouteSignals[]> {
    const grouped = groupRoutesByFile(all)
    const files = [...new Set(routes.map((route) => route.file))].slice(0, 40)

    const testCounts = new Map<string, number>()
    await Promise.all(
      files.map(async (file) => {
        try {
          const tests = await this.codeGraph.affectedTests(root, file)
          testCounts.set(file, tests.length)
        } catch {
          testCounts.set(file, 0)
        }
      }),
    )

    const commits = new Map<string, number>()
    await Promise.all(
      files.slice(0, 15).map(async (file) => {
        const count = await recentCommitCount(root, file)
        commits.set(file, count)
      }),
    )

    return routes.map((route) =>
      scoreRouteSignals({
        route,
        testCount: testCounts.get(route.file) ?? 0,
        dependentCount: 0,
        siblingRoutes: grouped.get(route.file)?.length ?? 1,
        recentCommits: commits.get(route.file) ?? 0,
      }),
    )
  }

  /**
   * Read the entry contract of a route from the source.
   */
  private readEntry(root: string, route: CodeGraphRoute): EntryContract | null {
    const content = readTextFile(resolve(root, route.file))
    if (!content) return null
    const lines = content.split(/\r?\n/)
    const start = Math.max(0, route.line - 1)

    // The handler sits close to the route: either just above it (a decorator
    // on the next line) or just below it (the function body follows the
    // registration).
    for (let offset = -6; offset <= 20; offset += 1) {
      const index = start + offset
      if (index < 0 || index >= lines.length) continue
      const text = lines[index]
      if (!text) continue
      if (!/^\s*(async\s+)?(def|function)\s+/.test(text) && !/^\s*(export\s+)?(async\s+)?function\s+/.test(text)) {
        continue
      }
      const signature = extractSignature(root, route.file, index + 1)
      if (signature) {
        return {
          file: route.file,
          line: signature.startLine,
          signature: signature.signature,
          parameters: signature.parameters,
        }
      }
    }
    return null
  }
}

/**
 * Collect the third-party packages the chain depends on.
 */
export function extractDependencies(root: string, files: string[]): string[] {
  const found = new Set<string>()

  for (const file of files.slice(0, 20)) {
    const content = readTextFile(resolve(root, file))
    if (!content) continue
    const lines = content.split(/\r?\n/)

    for (const line of lines) {
      const trimmed = line.trim()

      // Python
      const pythonFrom = trimmed.match(/^from\s+([A-Za-z_][\w.]*)\s+import\b/)
      if (pythonFrom) {
        const module = pythonFrom[1].split('.')[0]
        if (!PYTHON_STDLIB.has(module)) found.add(module)
        continue
      }
      const pythonImport = trimmed.match(/^import\s+([A-Za-z_][\w.]*)(\s+as\s+\w+)?$/)
      if (pythonImport) {
        const module = pythonImport[1].split('.')[0]
        if (!PYTHON_STDLIB.has(module)) found.add(module)
        continue
      }

      // JavaScript / TypeScript
      const esm = trimmed.match(/^import\s+.*from\s+['"]([^'"]+)['"]/)
      if (esm) {
        const specifier = esm[1]
        if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('@/')) {
          const pkg = specifier.startsWith('@')
            ? specifier.split('/').slice(0, 2).join('/')
            : specifier.split('/')[0]
          if (!NODE_BUILTINS.has(pkg)) found.add(pkg)
        }
        continue
      }
      const cjs = trimmed.match(/^const\s+.*=\s*require\(['"]([^'"]+)['"]\)/)
      if (cjs) {
        const specifier = cjs[1]
        if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
          const pkg = specifier.startsWith('@')
            ? specifier.split('/').slice(0, 2).join('/')
            : specifier.split('/')[0]
          if (!NODE_BUILTINS.has(pkg)) found.add(pkg)
        }
      }
    }
  }

  return [...found].sort().slice(0, 30)
}

/**
 * Read the source around one decision candidate.
 */
export function readCandidateSource(
  root: string,
  candidate: DecisionCandidate,
  radius = 8,
): string {
  const window = readSourceWindow(root, candidate.file, candidate.line, radius)
  if (!window) return ''
  return window.lines
    .map((entry) => `${String(entry.number).padStart(5, ' ')} | ${entry.text}`)
    .join('\n')
}

/**
 * The rule kinds the plugin understands.
 */
export const RULE_KIND_VALUES: readonly RuleKind[] = [
  'validation',
  'permission',
  'caliber',
  'degrade',
  'data',
  'business',
  'other',
]

/**
 * Coerce an arbitrary value into a rule kind.
 */
export function asRuleKind(value: unknown): RuleKind {
  return typeof value === 'string' && (RULE_KIND_VALUES as readonly string[]).includes(value)
    ? (value as RuleKind)
    : 'other'
}

/**
 * Coerce an arbitrary value into a profile status.
 */
export function asProfileStatus(value: unknown): ProfileStatus {
  return value === 'confirmed' ? 'confirmed' : 'draft'
}

/**
 * Coerce an arbitrary value into a list of rules.
 */
export function asRules(value: unknown): BusinessRule[] {
  if (!Array.isArray(value)) return []
  const rules: BusinessRule[] = []
  for (const raw of value) {
    const item = (raw ?? {}) as Record<string, unknown>
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!title) continue
    const evidence = Array.isArray(item.evidence)
      ? item.evidence
          .map((entry) => {
            const point = (entry ?? {}) as Record<string, unknown>
            const file = typeof point.file === 'string' ? point.file.trim() : ''
            const line = Number(point.line)
            if (!file || !Number.isFinite(line) || line < 1) return null
            return {
              file,
              line,
              quote: typeof point.quote === 'string' ? point.quote : undefined,
            }
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      : []
    rules.push({
      id:
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `rule-${rules.length + 1}`,
      title,
      statement: typeof item.statement === 'string' ? item.statement : '',
      kind: asRuleKind(item.kind),
      evidence,
    })
  }
  return rules
}

/**
 * Coerce an arbitrary value into a list of source references.
 */
export function asSourceRefs(value: unknown): SourceRef[] {
  if (!Array.isArray(value)) return []
  const refs: SourceRef[] = []
  for (const raw of value) {
    const item = (raw ?? {}) as Record<string, unknown>
    const file = typeof item.file === 'string' ? item.file.trim() : ''
    if (!file) continue
    const line = Number(item.line)
    refs.push({
      file,
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      note: typeof item.note === 'string' ? item.note : undefined,
    })
  }
  return refs
}
