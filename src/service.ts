/**
 * The service facade.
 *
 * Both the model-facing tools and the sidebar IPC routes talk to this class,
 * so the two halves can never drift apart: whatever the sidebar shows is
 * exactly what the agent sees.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

import type {
  EntryKind,
  ProductEntry,
  ProductEntrySummary,
  BusinessRule,
  BranchCoverage,
  ChainLinkProposal,
  ChainStep,
  CoverageMap,
  CoverageWarning,
  ProfileStatus,
  ProjectInfo,
  ProposalStatus,
  RuleKind,
  SourceRef,
} from './protocol.js'
import {
  buildCallChain,
  buildCallChainFromSymbol,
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
import type { KnowledgeStore, ProfileQuery, SaveProfileInput } from './store.js'
import { projectId } from './store.js'
import { rememberAnalysis, reviewCandidates } from './query.js'
import type { RememberAnalysisResult, ReviewInput, ReviewResult } from './query.js'
import { loadBoundaryRules } from './boundary-rules.js'
import { boundaryRulesPath } from './boundary-rules.js'
import type { BoundaryRule } from './boundary-rules.js'
import { findSymbolAtLine, scanBoundaries } from './boundary-scan.js'
import type { BoundaryCandidate } from './boundary-scan.js'

/** How a boundary scan should behave. */
export interface BoundaryScanOptions {
  /** Write the doors into the graph. Defaults to true. */
  write?: boolean
  /** How deep the call chain behind a door may go. */
  depth?: number
  /** How many files the scan may read. */
  maxFiles?: number
  /** How many doors one rule may find. */
  maxPerRule?: number
}

/** A door a person puts in by hand. */
export interface AddBoundaryInput {
  /** What kind of door it is: an rpc call, a queue, a scheduled job. */
  kind: EntryKind
  /** What callers use to reach it. */
  identity: string
  /** Where it lives in the code. */
  file?: string
  /** The line the definition starts at. */
  line?: number
  /** The name of the definition, when it is not written down. */
  symbol?: string
  /** The chain it starts. */
  chain?: string
  /** The name a person gives it. */
  title?: string
  /** One line about what it does. */
  summary?: string
  /** Labels. */
  tags?: string[]
  /** How deep the call chain behind it may go. */
  depth?: number
}

/** What a boundary scan found and what it wrote down. */
export interface BoundaryScanResult {
  project: ProjectInfo
  /** How many rules the repository has. */
  rules: number
  /** The doors the rules pointed at. */
  candidates: BoundaryCandidate[]
  /** How many doors were written into the graph. */
  written: number
  /** How many doors keep the name a person gave them. */
  kept: number
  warnings: string[]
}

/** Options of a boundary scan. */
export interface BoundaryScanOptions {
  /** Write the doors into the graph. Off by default: a scan may look. */
  write?: boolean
  /** How deep the call chain behind a door is walked. */
  depth?: number
  /** How many files are read at most. */
  maxFiles?: number
  /** How many doors one rule may find. */
  maxPerRule?: number
}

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

/** What to write down when a chain is put together. */
export interface ChainCreateInput {
  /** The name of the chain. */
  name: string
  /** What the chain is called, in the language of the business. */
  title?: string
  /** One or two sentences about the chain. */
  summary?: string
}

/** One door that goes into a chain, or comes out of it. */
export interface ChainStepInput {
  /** The name of the chain. */
  name: string
  /** The door: an HTTP method and a path, or the name of another door. */
  method: string
  path: string
  /** Where the door stands, counting from one. */
  at?: number
}

/** One door that moves to another place in its chain. */
export interface ChainMoveInput extends ChainStepInput {
  /** Where the door stands now, counting from one. */
  to: number
}

/** What to change about a chain. */
export interface ChainSetInput {
  /** The name of the chain. */
  name: string
  /** What the chain is called, in the language of the business. */
  title?: string
  /** One or two sentences about the chain. */
  summary?: string
}

/** What a chain looks like after a change. */
export interface ChainCompositionResult {
  project: ProjectInfo
  /** The name of the chain. */
  name: string
  /** What the chain is called, in the language of the business. */
  title: string
  /** One or two sentences about the chain. */
  summary: string
  /** The doors of the chain, in the order they stand. */
  steps: { order: number; method: string; path: string; title: string }[]
  /** Doors that carry this name but are not in the chain. */
  unplaced: ChainEntry[]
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
  /**
   * What the two stand on the way to each other.
   *
   * A table, a file, a queue topic — the thing one boundary writes and the
   * other one reads. Nobody works it out from the code: the person or the
   * agent that read it writes it down.
   */
  via?: string
  /**
   * How the two talk to each other: rpc, mq, http, a table, a file.
   *
   * The code says which function calls which; it never says that the call
   * goes over the wire, or through a queue, or that it is retried. Only a
   * person or an agent that read it knows, so it is written down here.
   */
  channel?: string
  /**
   * What happens when the call does not come back: the number of tries, the
   * back-off, the queue that swallows it.
   */
  retry?: string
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

/** What to write down about one boundary. */
export interface DescribeInput {
  /** The entry the boundary is, e.g. `POST`. */
  method: string
  /** Route path of the entry. */
  path: string
  /** The chain the boundary belongs to. */
  chain?: string
  /** A title in the product's language. */
  title?: string
  /** One sentence about what the boundary does. */
  summary?: string
  /**
   * The lane the boundary works in — who is answerable for it.
   *
   * The swimlane puts every step of a chain in a row; this is the row it goes
   * in. It is a business fact, so it is written down and never worked out.
   */
  lane?: string
}

/** What describing a boundary produced. */
export interface DescribeResult {
  /** The entry as it is now stored. */
  profile: ProductEntry
  /** Which parts were written. */
  changed: { chain: boolean; title: boolean; summary: boolean; lane: boolean }
}

/** Options of {@link GraphService.uninit}. */
export interface UninitOptions {
  /**
   * Keep what a person wrote and drop only what the code says.
   *
   * The call chains and the decision points are read again by `analyze`; the
   * rules and the reviews are not.
   */
  keep?: boolean
}

/** What forgetting a project produced. */
export interface UninitResult {
  /** The repository the project was about. */
  rootPath: string
  /** True when the written knowledge was kept. */
  kept: boolean
  /** How many entries were touched. */
  entries: number
  /** What was removed. */
  removed: {
    entries: number
    rules: number
    reviews: number
    proposals: number
    aliases: number
  }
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
      // Not a route — but it may be a door that was put in by hand or found
      // by a rule. A door is analysed the same way: the call chain behind
      // it, the decisions inside it, the files it touches.
      const door = this.store.getProfileByRoute(project.id, method.toUpperCase(), path)
      if (door && door.entryKind !== 'http') {
        return this.analyzeDoor(root, project, door, options)
      }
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
   * Analyse a door that is not a route.
   *
   * An RPC method, a queue consumer or a scheduled job has no route, but it
   * has the same anatomy: a place in the code, a call chain behind it and
   * the decisions inside it. The chain is rebuilt from CodeGraph when the
   * door knows its symbol, and the file the door lives in is what the
   * decisions are looked for in.
   */
  private async analyzeDoor(
    root: string,
    project: ProjectInfo,
    door: ProductEntry,
    options: AnalyzeOptions,
  ): Promise<AnalysisResult> {
    const warnings: string[] = []
    const file = door.entryFile ?? ''
    const symbol = door.entrySymbol ?? ''
    let chain = door.chain
    if (chain.length === 0 && symbol && file) {
      const nodes = await this.readBoundaryChain(
        root,
        {
          symbol,
          className: '',
          file,
          line: door.entryLine ?? 1,
        } as BoundaryCandidate,
        options.depth ?? 3,
      )
      chain = nodes
    }
    if (chain.length === 0) {
      warnings.push(
        'the call chain behind this door is empty — CodeGraph could not resolve its symbol, or the door has no callee.',
      )
    }
    const files = [...new Set([file, ...chain.map((step) => step.file)].filter(Boolean))]
    const candidates = collectDecisionCandidates(root, files, {
      maxTotal: options.maxCandidates ?? 80,
    })
    if (candidates.length === 0 && files.length > 0) {
      warnings.push('no decision candidate was found in the files of this door.')
    }

    const route: CodeGraphRoute = {
      id: `door:${door.method}:${door.path}`,
      symbol: symbol || door.title || door.path,
      method: door.method,
      path: door.path,
      file,
      line: door.entryLine ?? 0,
    }
    const entry = this.readEntry(root, route)
    const dependencies = extractDependencies(root, files)

    return {
      project,
      route,
      match: 'exact',
      alternatives: [],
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
  /**
   * Find the doors the boundary rules point at.
   *
   * A rule says how to recognise a door the route index cannot see: an RPC
   * method, a queue consumer, a scheduled job. The scan walks the repository,
   * finds the places the rules point at and — when it is told to write — puts
   * them into the graph as entries of their own kind, with the call chain
   * CodeGraph knows behind them.
   *
   * A door a person has taken over is never overwritten.
   */
  async scanBoundaries(
    rootPath: string,
    options: BoundaryScanOptions = {},
  ): Promise<BoundaryScanResult> {
    const root = resolve(rootPath)
    // The project is registered on the way: a repository that has doors but
    // no graph yet still deserves one.
    const project = await this.project(root)
    const warnings: string[] = []
    const rules = this.readBoundaryRules(root, warnings)
    const candidates = scanBoundaries(root, rules, {
      maxFiles: options.maxFiles,
      maxPerRule: options.maxPerRule,
      onLimit: (hit) => {
        if (hit.kind === 'files') {
          warnings.push(
            `the scan stopped after ${hit.limit} file(s) — raise the limit with --max-files if the repository is bigger.`,
          )
          return
        }
        warnings.push(
          `the rule "${hit.rule}" found ${hit.limit} door(s) and stopped there — raise the limit with --max-per-rule to see the rest.`,
        )
      },
    })
    const seen = new Set<string>()
    const unique = candidates.filter((candidate) => {
      const key = `${candidate.kind}:${candidate.identity}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })

    let written = 0
    let kept = 0
    if (options.write !== false) {
      for (const candidate of unique) {
        const method = candidate.kind.toUpperCase()
        const path = candidate.identity
        const existing = this.store.getProfileByRoute(project.id, method, path)
        if (existing?.locked) kept += 1
        const steps = await this.readBoundaryChain(root, candidate, options.depth ?? 3)
        this.store.saveProfile({
          projectId: project.id,
          method,
          path,
          title: candidate.title || existing?.title || '',
          summary: candidate.summary || existing?.summary || '',
          product: candidate.chain || existing?.product || '',
          tags: existing?.tags ?? [],
          status: existing?.status,
          rules: existing?.rules,
          chain: steps.length > 0 ? steps : (existing?.chain ?? []),
          candidates: existing?.candidates,
          dependencies: existing?.dependencies,
          dataContract: existing?.dataContract,
          coverage: existing?.coverage,
          sourceRefs: existing?.sourceRefs ?? [],
          entryKind: candidate.kind,
          entrySource: existing?.entrySource === 'human' ? 'human' : 'rule',
          entryFile: candidate.file,
          entryLine: candidate.line,
          entrySymbol: candidate.symbol,
        })
        written += 1
      }
      this.rememberBoundaryScan(root, project.id)
    }

    return { project, rules: rules.length, candidates: unique, written, kept, warnings }
  }

  /**
   * Put a door in by hand.
   *
   * A rule only points at doors whose shape the code already wears — a
   * decorator, an annotation. But a business knows its doors in another way:
   * someone says "this is where a message comes in". Adding one is not a
   * lookup, it is the beginning of a chain: the door gets a name, a place in
   * a chain, and the call chain CodeGraph knows behind it.
   *
   * A door added this way belongs to the person who added it: a later scan
   * refreshes the code behind it but never renames it.
   */
  async addBoundary(rootPath: string, input: AddBoundaryInput): Promise<ProductEntry> {
    const root = resolve(rootPath)
    const project = await this.project(root)
    const kind = input.kind
    const method = kind.toUpperCase()
    const path = input.identity.trim()
    if (!path) throw new Error('a door needs an identity: what callers use to reach it')

    const warnings: string[] = []
    const file = input.file ? resolve(root, input.file) : ''
    let symbol = input.symbol ?? ''
    let line = input.line ?? 0
    let className = ''
    if (!symbol && file) {
      const text = readTextFile(file)
      const definition = text ? findSymbolAtLine(text, line || 1) : null
      if (definition) {
        symbol = definition.name
        className = definition.className
        line = definition.line
      } else {
        warnings.push(`no definition found at ${input.file}:${line || 1} — pass --symbol`)
      }
    }

    const steps =
      symbol && file
        ? await this.readBoundaryChain(root, { symbol, className, file: relative(root, file), line } as BoundaryCandidate, input.depth ?? 3)
        : []

    this.store.saveProfile({
      projectId: project.id,
      method,
      path,
      title: input.title ?? path,
      summary: input.summary ?? '',
      product: input.chain ?? '',
      tags: input.tags ?? [],
      status: 'draft',
      rules: [],
      chain: steps,
      candidates: [],
      dependencies: [],
      dataContract: {},
      coverage: undefined,
      sourceRefs: [],
      entryKind: kind,
      entrySource: 'human',
      locked: true,
      entryFile: input.file ? relative(root, resolve(root, input.file)) : undefined,
      entryLine: line || undefined,
      entrySymbol: symbol || undefined,
    }, { overwrite: true })

    const entry = this.store.getProfileByRoute(project.id, method, path)
    if (!entry) throw new Error(`the door ${method} ${path} did not stay in the graph`)
    // A door added by hand to a chain starts that chain: the chain is written
    // down, and the order it has is the order the person worked in.
    const named = (input.chain ?? '').trim()
    if (named) this.attachToChain(project.id, entry.id, named, true)
    return entry
  }

  /**
   * Put a door into the chain that carries its name.
   *
   * A chain that was written down keeps the order it has, and the door joins
   * at the end. A chain that only exists as a name takes the doors that
   * already carry that name — in the order they stand — when it is started
   * by hand.
   */
  private attachToChain(
    projectId: string,
    entryId: string,
    chainName: string,
    seed: boolean,
  ): void {
    const record = this.store.saveChain({ projectId, name: chainName })
    const steps = this.store.listChainSteps(record.id)
    if (steps.some((step) => step.entryId === entryId)) return
    if (steps.length === 0) {
      if (!seed) return
      const others = this.store
        .listProfiles(projectId)
        .filter((entry) => (entry.product ?? '').trim() === chainName && entry.id !== entryId)
        .map((entry) => entry.id)
      this.store.setChainSteps(record.id, [...others, entryId])
      return
    }
    this.store.addChainStep(record.id, entryId)
  }

  /**
   * What taking a door out would cost.
   *
   * A door that a person wrote rules for is worth a second look before it
   * goes: the rules go with it. The preview says how many rules are on it,
   * so the caller can ask first.
   */
  removeBoundaryPreview(
    rootPath: string,
    method: string,
    path: string,
  ): { entry: ProductEntry | null; rules: number } {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const entry = this.store.getProfileByRoute(project.id, method.toUpperCase(), path)
    return { entry, rules: entry?.rules.length ?? 0 }
  }

  /**
   * Take a door out of the graph.
   *
   * The door and the rules that hang on it go together — a rule without its
   * door says nothing. Everything else stays: the chains, the relations and
   * the decisions that were made about other doors.
   */
  removeBoundary(
    rootPath: string,
    method: string,
    path: string,
  ): { method: string; path: string; rules: number } {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const entry = this.store.getProfileByRoute(project.id, method.toUpperCase(), path)
    if (!entry) throw new Error(`there is no door ${method.toUpperCase()} ${path} in this project`)
    const rules = entry.rules.length
    this.store.deleteProfile(entry.id)
    return { method: entry.method, path: entry.path, rules }
  }

  /**
   * The call chain behind a door.
   *
   * CodeGraph knows the edges; the scanner only knows where the door is.
   * When the symbol cannot be resolved the chain is empty — a door without a
   * chain is still a door.
   */
  private async readBoundaryChain(
    root: string,
    candidate: BoundaryCandidate,
    depth: number,
  ): Promise<ChainStep[]> {
    const names = candidate.className
      ? [`${candidate.className}::${candidate.symbol}`, candidate.symbol]
      : [candidate.symbol]
    for (const name of names) {
      try {
        const nodes = await buildCallChainFromSymbol(
          this.codeGraph,
          root,
          { symbol: name, file: candidate.file, line: candidate.line },
          { maxDepth: depth },
        )
        if (nodes.length > 0) return chainToSteps(nodes)
      } catch {
        // A symbol CodeGraph cannot resolve simply has no chain.
      }
    }
    return []
  }

  /**
   * Read the boundary rules of a repository.
   *
   * A broken rules file is a warning, not a failure: the rest of the tool
   * still works without it.
   */
  private readBoundaryRules(root: string, warnings: string[]): BoundaryRule[] {
    try {
      return loadBoundaryRules(root)
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error))
      return []
    }
  }

  /**
   * Refresh the doors when the rules changed.
   *
   * The rules file travels with the repository, so it changes when the code
   * changes. The tool notices that the file was touched and looks for the
   * doors again — quietly, in the background of a command that asked for
   * something else.
   */
  private async ensureBoundaries(root: string, project: ProjectInfo, warnings: string[]): Promise<void> {
    const path = boundaryRulesPath(root)
    if (!existsSync(path)) return
    let stamp = 0
    try {
      stamp = statSync(path).mtimeMs
    } catch {
      return
    }
    const key = `boundary-scan:${project.id}`
    const last = Number(this.store.getMeta(key) ?? '0')
    if (last >= stamp) return
    try {
      await this.scanBoundaries(root, { write: true })
    } catch (error) {
      warnings.push(
        `the boundary rules could not be applied: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * When the doors were looked for last.
   */
  private rememberBoundaryScan(root: string, projectId: string): void {
    try {
      const stamp = statSync(boundaryRulesPath(root)).mtimeMs
      this.store.setMeta(`boundary-scan:${projectId}`, String(stamp))
    } catch {
      // A repository without a rules file has nothing to remember.
    }
  }

  async chains(rootPath: string, options: ChainOptions = {}): Promise<ChainListResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const warnings: string[] = []
    await this.ensureBoundaries(root, project, warnings)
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
    await this.ensureBoundaries(root, project, warnings)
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
   * Write down a business chain.
   *
   * A chain is a name and an order of doors. Writing it down is what makes
   * the order somebody's decision instead of the tool's guess; the doors the
   * chain already had are kept.
   */
  async chainCreate(rootPath: string, input: ChainCreateInput): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project, chains } = await this.chainContext(root)
    const name = input.name.trim()
    if (!name) throw new Error('a chain needs a name')
    const record = this.store.saveChain({
      projectId: project.id,
      name,
      title: input.title,
      summary: input.summary,
    })
    const known = chains.find((chain) => chain.name === name)
    if (known && this.store.listChainSteps(record.id).length === 0) {
      this.seedChain(project.id, record.id, known)
    }
    return this.chainComposition(project, name)
  }

  /**
   * Put a door into a chain.
   *
   * The door keeps its place in the chain it was in; a chain that was only
   * worked out before keeps what it had, so the new door lands in the right
   * place instead of at the end of nothing.
   */
  async chainAdd(rootPath: string, input: ChainStepInput): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project, chains } = await this.chainContext(root)
    const name = input.name.trim()
    if (!name) throw new Error('a chain needs a name')
    const entry = this.store.getProfileByRoute(
      project.id,
      input.method.trim().toUpperCase(),
      input.path.trim(),
    )
    if (!entry) {
      throw new Error(`${input.method} ${input.path} is not in the graph yet`)
    }
    const record = this.store.saveChain({ projectId: project.id, name })
    const known = chains.find((chain) => chain.name === name)
    if (known && this.store.listChainSteps(record.id).length === 0) {
      this.seedChain(project.id, record.id, known)
    }
    this.store.addChainStep(record.id, entry.id, input.at)
    this.relabel(project.id, entry, name)
    return this.chainComposition(project, name)
  }

  /** Take a door out of a chain; the door itself stays. */
  async chainRemove(rootPath: string, input: ChainStepInput): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project } = await this.chainContext(root)
    const name = input.name.trim()
    const record = this.store.getChain(project.id, name)
    if (!record) throw new Error(`no chain named ${name}`)
    const entry = this.store.getProfileByRoute(
      project.id,
      input.method.trim().toUpperCase(),
      input.path.trim(),
    )
    if (!entry) throw new Error(`${input.method} ${input.path} is not in the graph yet`)
    this.store.removeChainStep(record.id, entry.id)
    // A door that was only in this chain has no home any more.
    const elsewhere = this.store
      .listChains(project.id)
      .filter((chain) => chain.id !== record.id)
      .some((chain) =>
        this.store.listChainSteps(chain.id).some((step) => step.entryId === entry.id),
      )
    if (!elsewhere && (entry.product ?? '').trim() === name) {
      this.relabel(project.id, entry, '')
    }
    return this.chainComposition(project, name)
  }

  /** Move a door to another place in its chain. */
  async chainMove(rootPath: string, input: ChainMoveInput): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project } = await this.chainContext(root)
    const name = input.name.trim()
    const record = this.store.getChain(project.id, name)
    if (!record) throw new Error(`no chain named ${name}`)
    const entry = this.store.getProfileByRoute(
      project.id,
      input.method.trim().toUpperCase(),
      input.path.trim(),
    )
    if (!entry) throw new Error(`${input.method} ${input.path} is not in the graph yet`)
    this.store.addChainStep(record.id, entry.id, input.to)
    return this.chainComposition(project, name)
  }

  /** Change what a chain is called, or what it is about. */
  async chainSet(rootPath: string, input: ChainSetInput): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project } = await this.chainContext(root)
    const name = input.name.trim()
    // A chain that exists as a name on its doors can be named; one that does
    // not exist at all is a mistake worth reporting.
    const known = this.store.getChain(project.id, name)
    if (!known) {
      const doors = this.store
        .listProfiles(project.id)
        .filter((entry) => (entry.product ?? '').trim() === name)
      if (doors.length === 0) throw new Error(`no chain named ${name}`)
    }
    this.store.saveChain({
      projectId: project.id,
      name,
      title: input.title,
      summary: input.summary,
    })
    return this.chainComposition(project, name)
  }

  /**
   * Remove a chain.
   *
   * The doors it held leave the chain with it: a door that has no other
   * chain has no home any more, and one that has another chain keeps it.
   * The doors themselves stay in the graph.
   */
  async chainDelete(rootPath: string, name: string): Promise<ChainCompositionResult> {
    const root = resolve(rootPath)
    const { project } = await this.chainContext(root)
    const wanted = name.trim()
    const record = this.store.getChain(project.id, wanted)
    if (!record) throw new Error(`no chain named ${wanted}`)
    const doors = this.store
      .listChainSteps(record.id)
      .map((step) => this.store.listProfiles(project.id).find((entry) => entry.id === step.entryId))
      .filter((entry): entry is ProductEntry => entry !== undefined)
    for (const door of doors) {
      this.store.removeChainStep(record.id, door.id)
      const elsewhere = this.store
        .listChains(project.id)
        .filter((chain) => chain.id !== record.id)
        .some((chain) =>
          this.store.listChainSteps(chain.id).some((step) => step.entryId === door.id),
        )
      if (!elsewhere && (door.product ?? '').trim() === wanted) {
        this.relabel(project.id, door, '')
      }
    }
    this.store.deleteChain(project.id, wanted)
    return this.chainComposition(project, wanted)
  }

  /** The chains of a project, read the same way the view reads them. */
  private async chainContext(
    root: string,
  ): Promise<{ project: ProjectInfo; chains: BusinessChain[] }> {
    // A chain is about a repository, not about an index: a repository that was
    // never registered is registered now, and the code behind it may still be
    // missing.
    const project = await this.project(root)
    const warnings: string[] = []
    await this.ensureBoundaries(root, project, warnings)
    const routes = await this.readRoutes(root, warnings)
    const chains = await buildChains(
      {
        store: this.store,
        codeGraph: this.codeGraph,
        projectRoot: root,
        projectId: project.id,
        routes,
      },
      {},
    )
    return { project, chains }
  }

  /** Write the doors of a chain down, in the order the chain shows today. */
  private seedChain(projectId: string, chainId: string, chain: BusinessChain): void {
    const ids = chain.steps
      .map((step) =>
        this.store.getProfileByRoute(projectId, step.method, step.path)?.id,
      )
      .filter((id): id is string => typeof id === 'string')
    this.store.setChainSteps(chainId, ids)
  }

  /** Give a door another home, keeping everything else about it. */
  private relabel(projectId: string, entry: ProductEntry, product: string): void {
    this.store.saveProfile(
      {
        projectId,
        method: entry.method,
        path: entry.path,
        operationId: entry.operationId ?? undefined,
        title: entry.title,
        summary: entry.summary,
        product,
        tags: entry.tags,
        status: entry.status,
        rules: entry.rules,
        chain: entry.chain,
        candidates: entry.candidates,
        dependencies: entry.dependencies,
        dataContract: entry.dataContract,
        coverage: entry.coverage,
        sourceRefs: entry.sourceRefs,
        entryKind: entry.entryKind,
        entrySource: entry.entrySource,
        entryFile: entry.entryFile ?? undefined,
        entryLine: entry.entryLine ?? undefined,
        entrySymbol: entry.entrySymbol ?? undefined,
        locked: entry.locked,
      },
      { overwrite: true },
    )
  }

  /** What a chain looks like after a change. */
  private chainComposition(project: ProjectInfo, name: string): ChainCompositionResult {
    const record = this.store.getChain(project.id, name)
    const steps = record ? this.store.listChainSteps(record.id) : []
    const entries = this.store.listProfiles(project.id)
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const list = steps
      .map((step, index) => {
        const entry = byId.get(step.entryId)
        if (!entry) return null
        return {
          order: index + 1,
          method: entry.method,
          path: entry.path,
          title: entry.title,
        }
      })
      .filter((step): step is { order: number; method: string; path: string; title: string } =>
        step !== null,
      )
    const inChain = new Set(list.map((step) => `${step.method.toUpperCase()} ${step.path}`))
    const unplaced = entries
      .filter((entry) => (entry.product ?? '').trim() === name)
      .filter((entry) => !inChain.has(`${entry.method.toUpperCase()} ${entry.path}`))
      .map((entry) => ({
        method: entry.method,
        path: entry.path,
        title: entry.title,
        product: (entry.product ?? '').trim(),
      }))
    return {
      project,
      name,
      title: record?.title ?? '',
      summary: record?.summary ?? '',
      steps: list,
      unplaced,
    }
  }

  /**
   * The pairs of entries that look like one chain but are not joined yet.
   *
   * The tool reports where to look; it does not decide what the relation
   * means. `business-graph propose link` is how the answer is written down.
   */
  async seams(rootPath: string, options: ChainOptions = {}): Promise<SeamResult> {
    const root = resolve(rootPath)
    const project = this.requireProject(root)
    const warnings: string[] = []
    await this.ensureBoundaries(root, project, warnings)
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
   *
   * Two steps of the *same* chain can be linked as well, when both of them
   * are named: that is how a person says which one happens first. The order
   * of a chain is what the seams decide, and a seam nobody wrote down leaves
   * the order to the fallback.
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
    const sameChain = fromChain.name === toChain.name
    if (sameChain && (!input.fromEntry || !input.toEntry)) {
      throw new Error(
        `同一条链里的两步要指名：--from-method/--from-path 和 --to-method/--to-path（${fromChain.name} 的哪一步在前，只有你知道）`,
      )
    }

    const fromEntry = input.fromEntry
      ? this.findEntry(fromChain, input.fromEntry)
      : fromChain.steps[fromChain.steps.length - 1]
    const toEntry = input.toEntry
      ? this.findEntry(toChain, input.toEntry)
      : toChain.steps[0]
    if (!fromEntry) throw new Error(`${fromChain.name} has no step to start from`)
    if (!toEntry) throw new Error(`${toChain.name} has no step to end at`)
    if (fromEntry.method === toEntry.method && fromEntry.path === toEntry.path) {
      throw new Error('a step cannot be linked to itself')
    }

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
      via: input.via ?? '',
      channel: input.channel ?? '',
      retry: input.retry ?? '',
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

  /**
   * Write what a boundary is: the chain it belongs to, its name, its summary.
   *
   * The analysis wrote down what the code does; this writes down what the
   * business calls it. Both live on the same entry, so the chain view can
   * show the code and the name together.
   */
  describe(rootPath: string, input: DescribeInput): DescribeResult {
    const root = resolve(rootPath)
    const project = this.store.getProjectByPath(root)
    if (!project) {
      throw new Error('this project is not registered yet — run `business-graph init` first')
    }
    const method = input.method.trim().toUpperCase()
    const path = input.path.trim()
    const existing = this.store.getProfileByRoute(project.id, method, path)
    if (!existing) {
      throw new Error(
        `${method} ${path} is not in the graph yet — analyse the entry first, then describe it`,
      )
    }

    const profile = this.store.saveProfile(
      {
        projectId: project.id,
        method,
        path,
        operationId: existing.operationId ?? undefined,
        title: input.title ?? existing.title ?? '',
        summary: input.summary ?? existing.summary ?? '',
        product: input.chain ?? existing.product ?? '',
        tags: existing.tags,
        status: existing.status,
        rules: existing.rules,
        chain: existing.chain,
        candidates: existing.candidates,
        dependencies: existing.dependencies,
        dataContract: existing.dataContract,
        coverage: existing.coverage,
        sourceRefs: existing.sourceRefs,
        entryKind: existing.entryKind,
        entrySource: existing.entrySource,
        lane: input.lane ?? existing.lane ?? '',
        // A person has taken this entry over: the tool refreshes what the
        // code says, but it no longer overwrites what the business calls it.
        locked: true,
      },
      { overwrite: true },
    )

    // A chain whose doors were written down keeps them: the door that is
    // named here joins the chain. A chain nobody wrote down yet keeps the
    // doors that carry its name, and the order is worked out when the chain
    // is written down for the first time.
    const named = (input.chain ?? '').trim()
    if (named) {
      const record =
        this.store.getChain(project.id, named) ??
        this.store.saveChain({ projectId: project.id, name: named })
      const steps = this.store.listChainSteps(record.id)
      if (steps.length > 0 && !steps.some((step) => step.entryId === profile.id)) {
        this.store.addChainStep(record.id, profile.id)
      }
    }
    return {
      profile,
      changed: {
        chain: input.chain !== undefined && input.chain !== (existing.product ?? ''),
        title: input.title !== undefined && input.title !== (existing.title ?? ''),
        summary: input.summary !== undefined && input.summary !== (existing.summary ?? ''),
        lane: input.lane !== undefined && input.lane !== (existing.lane ?? ''),
      },
    }
  }

  /**
   * What forgetting the project would remove.
   *
   * The command line asks this before it deletes anything.
   */
  uninitPreview(rootPath: string): { rootPath: string; registered: boolean; removed: UninitResult['removed'] } {
    const root = resolve(rootPath)
    const project = this.store.getProjectByPath(root)
    if (!project) {
      return {
        rootPath: root,
        registered: false,
        removed: { entries: 0, rules: 0, reviews: 0, proposals: 0, aliases: 0 },
      }
    }
    const profiles = this.store.listProfiles(project.id, 2000)
    return {
      rootPath: root,
      registered: true,
      removed: {
        entries: profiles.length,
        rules: profiles.reduce((sum, profile) => sum + profile.rules.length, 0),
        reviews: this.store.listReviews({ projectId: project.id }).length,
        proposals: this.store.listProposals({ projectId: project.id }).length,
        aliases: this.store.listAliases(project.id).length,
      },
    }
  }

  /**
   * Forget the project.
   *
   * With `keep` the written knowledge stays and only what the code says is
   * dropped: the call chains and the decision points, which `analyze` reads
   * again in a moment. Without it the project is gone from the tool: the
   * entries, the rules, the reviews and the relations between the entries.
   *
   * The CodeGraph index of the repository is not touched — it belongs to the
   * repository. Neither is the boundary rules file.
   */
  uninit(rootPath: string, options: UninitOptions = {}): UninitResult {
    const root = resolve(rootPath)
    const project = this.store.getProjectByPath(root)
    if (!project) {
      throw new Error('this project is not registered — there is nothing to forget')
    }

    if (options.keep) {
      const entries = this.store.clearAnalysis(project.id)
      return {
        rootPath: root,
        kept: true,
        entries,
        removed: { entries: 0, rules: 0, reviews: 0, proposals: 0, aliases: 0 },
      }
    }

    const profiles = this.store.listProfiles(project.id, 2000)
    const removed = {
      entries: profiles.length,
      rules: profiles.reduce((sum, profile) => sum + profile.rules.length, 0),
      reviews: this.store.listReviews({ projectId: project.id }).length,
      proposals: this.store.listProposals({ projectId: project.id }).length,
      aliases: this.store.listAliases(project.id).length,
    }
    this.store.deleteProject(project.id)

    return { rootPath: root, kept: false, entries: removed.entries, removed }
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
