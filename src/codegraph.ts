/**
 * Adapter for the CodeGraph CLI.
 *
 * The plugin does not build its own symbol graph. CodeGraph already knows the
 * routes of twenty frameworks, the call edges between symbols and which tests
 * touch which source file; rebuilding that here would be a second, worse
 * implementation of the same thing.
 *
 * Only three commands are used:
 *
 * - `query -k route`  — the route catalogue of a repository.
 * - `callees`         — the call chain behind one route or symbol.
 * - `affected`        — the tests that cover a file.
 *
 * Everything the CLI returns is treated as untrusted data: it is parsed
 * defensively and every shape is optional.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

import { planSpawn, resolveBinary, resolveTimeout } from './spawn.js'

/** One route as CodeGraph knows it. */
export interface CodeGraphRoute {
  /** Node id, stable for a given index. */
  id: string
  /**
   * The node name CodeGraph uses, e.g. `GET /api/alerts`.
   *
   * This is the handle the `callees` command expects, so the call chain can
   * start at the route itself instead of guessing the handler's name.
   */
  symbol: string
  /** HTTP method, upper case. Empty when CodeGraph did not name one. */
  method: string
  /** Route path, e.g. `/api/backtest/run`. */
  path: string
  /** Repository-relative path of the file that declares the route. */
  file: string
  /** 1-based start line. */
  line: number
  /** 1-based end line, when known. */
  endLine?: number
  /** Source language. */
  language?: string
}

/** One symbol CodeGraph resolved. */
export interface CodeGraphSymbol {
  name: string
  kind: string
  filePath: string
  startLine: number
  qualifiedName?: string
  id?: string
  language?: string
}

/** One edge of the call chain. */
export interface CodeGraphEdge {
  id?: string
  name: string
  kind: string
  filePath: string
  startLine: number
  relationships?: string[]
  recursive?: boolean
}

/** The result of one `callees` call. */
export interface CodeGraphCallees {
  targets: CodeGraphSymbol[]
  edges: CodeGraphEdge[]
  ambiguous: boolean
}

/** What `codegraph status` reports about one repository. */
export interface CodeGraphStatus {
  initialized: boolean
  version: string
  projectPath: string
  fileCount: number
  nodeCount: number
  edgeCount: number
  routeCount: number
  languages: string[]
  lastIndexed: string | null
  pendingChanges: { added: number; modified: number; removed: number }
}

/** Options for the adapter. */
export interface CodeGraphOptions {
  /** Path of the `codegraph` executable. */
  binary?: string
  /** Hard limit for one CLI call. */
  timeoutMs?: number
  /** How long a route catalogue stays fresh. */
  cacheTtlMs?: number
  /** Logger for non-fatal problems. */
  logger?: { warn?: (message: string) => void }
}

const DEFAULT_CACHE_TTL_MS = 60_000

interface CacheEntry {
  at: number
  value: CodeGraphRoute[]
}

/**
 * Talks to the CodeGraph CLI.
 */
export class CodeGraph {
  private readonly binary: string
  private readonly timeoutMs: number
  private readonly cacheTtlMs: number
  private readonly logger?: { warn?: (message: string) => void }
  private readonly routeCache = new Map<string, CacheEntry>()
  private availability: { at: number; ok: boolean } | null = null

  constructor(options: CodeGraphOptions = {}) {
    this.binary = resolveBinary(options.binary)
    this.timeoutMs = resolveTimeout(options.timeoutMs)
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.logger = options.logger
  }

  /**
   * Is the CLI reachable?
   *
   * The answer is cached briefly: the plugin calls this before every project
   * operation, and a missing binary should be reported once, not on every
   * keystroke of the sidebar.
   */
  async isAvailable(): Promise<boolean> {
    if (this.availability && Date.now() - this.availability.at < 30_000) {
      return this.availability.ok
    }
    const ok = await this.run(['--version']).then(
      () => true,
      () => false,
    )
    this.availability = { at: Date.now(), ok }
    return ok
  }

  /**
   * Read the index state of one repository.
   */
  async status(projectRoot: string): Promise<CodeGraphStatus> {
    const raw = await this.runJson(['status', '-j'], projectRoot)
    const data = (raw ?? {}) as Record<string, unknown>
    const nodesByKind = (data.nodesByKind ?? {}) as Record<string, unknown>
    const pending = (data.pendingChanges ?? {}) as Record<string, unknown>
    return {
      initialized: data.initialized === true,
      version: typeof data.version === 'string' ? data.version : '',
      projectPath: typeof data.projectPath === 'string' ? data.projectPath : projectRoot,
      fileCount: numberOf(data.fileCount),
      nodeCount: numberOf(data.nodeCount),
      edgeCount: numberOf(data.edgeCount),
      routeCount: numberOf(nodesByKind.route),
      languages: Array.isArray(data.languages)
        ? data.languages.filter((item): item is string => typeof item === 'string')
        : [],
      lastIndexed: typeof data.lastIndexed === 'string' ? data.lastIndexed : null,
      pendingChanges: {
        added: numberOf(pending.added),
        modified: numberOf(pending.modified),
        removed: numberOf(pending.removed),
      },
    }
  }

  /**
   * The route catalogue of one repository.
   *
   * The catalogue is cached for a short while: a single analysis pass asks for
   * it several times and the CLI would otherwise re-read the same index.
   */
  async routes(projectRoot: string, limit = 2000): Promise<CodeGraphRoute[]> {
    const cached = this.routeCache.get(projectRoot)
    if (cached && Date.now() - cached.at < this.cacheTtlMs) return cached.value

    const raw = await this.runJson(['query', '-k', 'route', '-l', String(limit), '-j', ''], projectRoot)
    const routes: CodeGraphRoute[] = []
    const rows = Array.isArray(raw) ? raw : []
    for (const row of rows) {
      const node = ((row as Record<string, unknown>)?.node ?? {}) as Record<string, unknown>
      const parsed = parseRoute(node)
      // A route a test file declares is a fixture of that test, not a door the
      // product opens. Keeping it would let a test shadow the real handler of
      // the same path.
      if (parsed && !looksLikeTest(parsed.file)) routes.push(parsed)
    }
    this.routeCache.set(projectRoot, { at: Date.now(), value: routes })
    return routes
  }

  /**
   * The symbols one node calls.
   */
  async callees(
    projectRoot: string,
    symbol: string,
    file?: string,
  ): Promise<CodeGraphCallees> {
    const args = ['callees', '-j']
    if (file) args.push('-f', file)
    args.push(symbol)
    const raw = await this.runJson(args, projectRoot)
    const data = (raw ?? {}) as Record<string, unknown>
    const targets = Array.isArray(data.targets)
      ? (data.targets as unknown[]).map(parseSymbol).filter((s): s is CodeGraphSymbol => !!s)
      : []
    const edges: CodeGraphEdge[] = []
    const definitions = Array.isArray(data.definitions) ? data.definitions : []
    for (const definition of definitions) {
      const list = ((definition as Record<string, unknown>)?.callees ?? []) as unknown[]
      for (const edge of list) {
        const parsed = parseEdge(edge)
        if (parsed) edges.push(parsed)
      }
    }
    if (edges.length === 0 && Array.isArray(data.callees)) {
      for (const edge of data.callees as unknown[]) {
        const parsed = parseEdge(edge)
        if (parsed) edges.push(parsed)
      }
    }
    return { targets, edges, ambiguous: data.ambiguous === true }
  }

  /**
   * The tests that cover one file.
   */
  async affectedTests(projectRoot: string, file: string, crossTier = false): Promise<string[]> {
    const args = ['affected', '-j']
    if (crossTier) args.push('--cross-tier')
    args.push(file)
    const raw = await this.runJson(args, projectRoot)
    const data = (raw ?? {}) as Record<string, unknown>
    const tests = Array.isArray(data.affectedTests) ? data.affectedTests : []
    const changed = Array.isArray(data.changedFiles) ? data.changedFiles : []
    const names = [...tests, ...changed].filter(
      (item): item is string => typeof item === 'string' && looksLikeTest(item),
    )
    return [...new Set(names)]
  }

  /**
   * Run the CLI and return its stdout.
   */
  private async run(args: string[], cwd?: string): Promise<string> {
    return new Promise<string>((resolvePromise, reject) => {
      const plan = planSpawn(this.binary, args)
      execFile(
        plan.file,
        plan.args,
        {
          cwd,
          timeout: this.timeoutMs,
          maxBuffer: 32 * 1024 * 1024,
          env: { ...process.env, NO_COLOR: '1' },
          windowsVerbatimArguments: plan.verbatim,
        },
        (error, stdout, stderr) => {
          if (error) {
            const detail =
              describeFailure(error, this.binary, this.timeoutMs) ||
              (stderr || '').trim() ||
              error.message ||
              'the CLI could not be started'
            reject(new Error(`codegraph ${args[0]} failed: ${detail}`))
            return
          }
          resolvePromise(stdout)
        },
      )
    })
  }

  /**
   * Run the CLI and parse its stdout as JSON.
   *
   * A command that prints something unexpected is not fatal: the caller gets
   * `null` and decides what an empty answer means.
   */
  private async runJson(args: string[], cwd?: string): Promise<unknown> {
    let stdout: string
    try {
      stdout = await this.run(args, cwd)
    } catch (error) {
      this.logger?.warn?.(`[business-graph] ${(error as Error).message}`)
      return null
    }
    const text = stdout.trim()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      // The CLI sometimes prints a decoration line before the payload.
      const start = text.search(/[[{]/)
      if (start === -1) return null
      try {
        return JSON.parse(text.slice(start))
      } catch {
        return null
      }
    }
  }
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * What to say when the CLI could not be started at all.
 *
 * The usual cause is that the CLI is not installed, or that it is installed
 * under a name Node does not look for — on Windows that is `codegraph.cmd`
 * against a bare `codegraph`. The message says which of the two it is
 * instead of repeating ENOENT.
 */
export function describeFailure(
  error: {
    code?: string | number | null
    message?: string
    killed?: boolean
    signal?: string | null
  },
  binary: string,
  timeoutMs?: number,
): string | undefined {
  if (error.killed && error.signal) {
    const limit = timeoutMs ?? 0
    const shown = limit >= 1000 ? `${Math.round(limit / 1000)}s` : `${limit}ms`
    return (
      `the CLI was stopped after ${shown} without finishing. A very large project ` +
      'needs more time: raise the limit with CODEGRAPH_TIMEOUT_MS or --codegraph-timeout.'
    )
  }
  if (error.code === 'ENOENT') {
    return (
      `the CLI "${binary}" was not found. Install it with ` +
      '`npm i -g @colbymchenry/codegraph`, or point CODEGRAPH_BIN at the executable.'
    )
  }
  if (error.code === 'EINVAL') {
    return (
      `"${binary}" could not be started. On Windows the CLI is installed as a ` +
      '.cmd file, which Node cannot run directly: set CODEGRAPH_BIN to the ' +
      'JavaScript entry of the package instead.'
    )
  }
  return undefined
}

/**
 * Turn a route node into the plugin's own shape.
 */
export function parseRoute(node: Record<string, unknown>): CodeGraphRoute | null {
  const name = typeof node.name === 'string' ? node.name : ''
  const file = typeof node.filePath === 'string' ? node.filePath : ''
  if (!name || !file) return null

  const { method, path } = splitRouteName(name)
  if (!path) return null

  return {
    id: typeof node.id === 'string' ? node.id : `${method} ${path}`,
    symbol: name,
    method,
    path,
    file,
    line: numberOf(node.startLine),
    endLine: typeof node.endLine === 'number' ? node.endLine : undefined,
    language: typeof node.language === 'string' ? node.language : undefined,
  }
}

/**
 * Split a CodeGraph route name into method and path.
 *
 * CodeGraph names HTTP routes `GET /api/foo`. A name without a method is kept
 * as a path with an empty method, so a route is never silently dropped.
 */
export function splitRouteName(name: string): { method: string; path: string } {
  const trimmed = name.trim()
  const space = trimmed.indexOf(' ')
  if (space === -1) {
    return { method: '', path: trimmed.startsWith('/') ? trimmed : `/${trimmed}` }
  }
  const method = trimmed.slice(0, space).toUpperCase()
  const path = trimmed.slice(space + 1).trim()
  const known = new Set([
    'GET',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'HEAD',
    'OPTIONS',
    'TRACE',
    'CONNECT',
  ])
  if (!known.has(method)) {
    return { method: '', path: trimmed }
  }
  return { method, path: path.startsWith('/') ? path : `/${path}` }
}

/**
 * Normalize a route so that `get /api/foo/` and `GET /api/foo` are the same.
 */
export function normalizeRoute(method: string, path: string): { method: string; path: string } {
  const trimmed = path.trim()
  const withoutTrailing = trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed
  return { method: method.trim().toUpperCase(), path: withoutTrailing || '/' }
}

function parseSymbol(raw: unknown): CodeGraphSymbol | null {
  const value = (raw ?? {}) as Record<string, unknown>
  const name = typeof value.name === 'string' ? value.name : ''
  const filePath = typeof value.filePath === 'string' ? value.filePath : ''
  if (!name || !filePath) return null
  return {
    name,
    kind: typeof value.kind === 'string' ? value.kind : 'function',
    filePath,
    startLine: numberOf(value.startLine),
    qualifiedName:
      typeof value.qualifiedName === 'string' ? value.qualifiedName : undefined,
    id: typeof value.id === 'string' ? value.id : undefined,
    language: typeof value.language === 'string' ? value.language : undefined,
  }
}

function parseEdge(raw: unknown): CodeGraphEdge | null {
  const value = (raw ?? {}) as Record<string, unknown>
  const name = typeof value.name === 'string' ? value.name : ''
  const filePath = typeof value.filePath === 'string' ? value.filePath : ''
  if (!name || !filePath) return null
  return {
    id: typeof value.id === 'string' ? value.id : undefined,
    name,
    kind: typeof value.kind === 'string' ? value.kind : 'function',
    filePath,
    startLine: numberOf(value.startLine),
    relationships: Array.isArray(value.relationships)
      ? value.relationships.filter((item): item is string => typeof item === 'string')
      : undefined,
    recursive: value.recursive === true,
  }
}

/**
 * Does this path look like a test file?
 */
export function looksLikeTest(path: string): boolean {
  return (
    /(^|\/)tests?\//i.test(path) ||
    /(^|\/)__tests__\//i.test(path) ||
    /(^|\/)test_[^/]*\.py$/i.test(path) ||
    /[^/]*_test\.(py|go|js|ts|jsx|tsx)$/i.test(path) ||
    /[^/]*\.(test|spec)\.(js|ts|jsx|tsx|mjs|cjs)$/i.test(path)
  )
}

/**
 * Resolve a repository path that the user gave.
 *
 * A relative path is resolved against `base`; a path that does not exist is
 * still returned, because the caller may want to report why it was rejected.
 */
export function resolveProjectPath(input: string, base = process.cwd()): string {
  const trimmed = input.trim()
  if (!trimmed) return resolve(base)
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(base, trimmed)
}

/**
 * Does this directory look like something worth indexing?
 */
export function looksLikeRepository(root: string): boolean {
  if (!existsSync(root)) return false
  const markers = [
    '.git',
    '.codegraph',
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'pom.xml',
    'build.gradle',
    'go.mod',
    'Cargo.toml',
    'src',
  ]
  return markers.some((marker) => existsSync(resolve(root, marker)))
}

/**
 * Can this directory be written to? Used before offering to index a project.
 */
export function isWritable(root: string): boolean {
  try {
    accessSync(root, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The directory CodeGraph would index for a project.
 */
export function codeGraphIndexPath(root: string): string {
  return resolve(root, '.codegraph')
}

/**
 * The parent directory of a path, used to walk up to a repository root.
 */
export function parentDirectory(path: string): string {
  return dirname(resolve(path))
}
