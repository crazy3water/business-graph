/**
 * Static analysis on top of CodeGraph.
 *
 * Everything in this module answers one of three questions:
 *
 * 1. Which route did the user mean?
 * 2. Which code does this route reach?
 * 3. Which decisions inside that code carry business meaning?
 *
 * The third question is a *candidate* generator, not a judge. It finds the
 * places where the code decides something and hands them to the AI with the
 * exact file and line, so the AI can read the surrounding code and decide
 * whether the branch encodes a business rule.
 */
import { readFileSync, statSync } from 'node:fs'
import { basename, extname, relative, resolve } from 'node:path'

import type { ChainStep } from './protocol.js'
import type { CodeGraph, CodeGraphEdge, CodeGraphRoute } from './codegraph.js'

/** How sure we are that a route is the one the user meant. */
export type RouteMatchKind = 'exact' | 'path-parameters' | 'path-only' | 'suffix' | 'none'

/** The outcome of resolving a user-supplied method and path. */
export interface RouteResolution {
  route: CodeGraphRoute
  match: RouteMatchKind
  /** Other routes that also looked plausible. */
  alternatives: CodeGraphRoute[]
}

/** One node of the call chain. */
export interface ChainNode {
  symbol: string
  file: string
  line: number
  kind: string
  role: ChainStep['role']
  depth: number
  language?: string
  /** How the previous node reached this one. */
  via?: string
}

/** A place in the code where the program decides something. */
export interface DecisionCandidate {
  /** A stable handle for this decision point, `file:line`. */
  id: string
  file: string
  line: number
  kind: 'if' | 'switch' | 'case' | 'catch' | 'ternary' | 'loop'
  /** The source line, trimmed. */
  text: string
  /** The condition or discriminant, extracted where possible. */
  condition: string
  /** How likely this is to carry business meaning. 0 = unlikely. */
  importance: number
  /** Why the candidate was scored the way it was. */
  reasons: string[]
}

/** A slice of a source file with line numbers. */
export interface SourceWindow {
  file: string
  startLine: number
  endLine: number
  lines: { number: number; text: string }[]
}

/** Signals collected for one route, used to rank the catalogue. */
export interface RouteSignals {
  route: CodeGraphRoute
  testCount: number
  dependentCount: number
  siblingRoutes: number
  recentCommits: number
  score: number
  reasons: string[]
}

/** Options for chain building. */
export interface ChainOptions {
  maxDepth?: number
  maxNodes?: number
  maxFiles?: number
}

/** Options for candidate collection. */
export interface CandidateOptions {
  maxPerFile?: number
  maxTotal?: number
  /**
   * A cache for the file contents.
   *
   * A project has far fewer files than it has entries, and every entry reads
   * the files of its own chain. A run over the whole project would read the
   * same file once per entry that touches it; the cache reads it once.
   */
  cache?: Map<string, string>
}

/* ------------------------------------------------------------------ */
/* Route resolution                                                    */
/* ------------------------------------------------------------------ */

/**
 * Normalize a path for comparison.
 *
 * Path parameters become `*` so that `/api/x/{id}` and `/api/x/7` compare
 * equal, and a trailing slash never matters.
 */
export function pathShape(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '') || '/'
  return trimmed
    .split('/')
    .map((segment) => {
      if (!segment) return segment
      if (/^\{.*\}$/.test(segment)) return '*'
      if (/^[:][A-Za-z_]/.test(segment)) return '*'
      if (/^\d+$/.test(segment)) return '*'
      return segment.toLowerCase()
    })
    .join('/')
}

/**
 * Find the route the user meant.
 *
 * The order matters: an exact match always wins over a path-only match, and
 * a path-only match always wins over a suffix match. When nothing matches
 * exactly the alternatives are still returned, because a near miss is more
 * useful than "not found".
 */
export function resolveRoute(
  routes: CodeGraphRoute[],
  method: string,
  path: string,
): RouteResolution | null {
  const wantedMethod = method.trim().toUpperCase()
  const wantedPath = path.trim().replace(/\/+$/, '') || '/'
  const wantedShape = pathShape(path)

  const scored = routes.map((route) => ({
    route,
    score: scoreRoute(route, wantedMethod, wantedPath, wantedShape),
  }))
  scored.sort((a, b) => b.score - a.score)

  const best = scored[0]
  if (!best || best.score <= 0) return null

  const match: RouteMatchKind =
    best.score >= 90
      ? 'exact'
      : best.score >= 70
        ? 'path-parameters'
        : best.score >= 40
          ? 'path-only'
          : 'suffix'

  return {
    route: best.route,
    match,
    alternatives: scored
      .slice(1, 6)
      .filter((entry) => entry.score > 0)
      .map((entry) => entry.route),
  }
}

/**
 * Score one route against the wanted method and path.
 *
 * The literal path and the normalized shape are compared separately: a route
 * `/api/alerts/{ts}` and a request for `/api/alerts/7` are the same route, but
 * they are not the same *string*, and the difference is worth reporting.
 */
export function scoreRoute(
  route: CodeGraphRoute,
  method: string,
  path: string,
  shape: string,
): number {
  const routeShape = pathShape(route.path)
  const routePath = route.path.trim().replace(/\/+$/, '') || '/'
  const sameMethod = method === '' || route.method === method
  const samePath = routePath === path
  const sameShape = routeShape === shape

  if (sameMethod && samePath) return 100
  if (!method && samePath) return 90
  if (sameMethod && sameShape) return 70
  if (!method && sameShape) return 60
  if (sameMethod && routeShape.endsWith(path) && path.length > 3) return 45
  if (routeShape.endsWith(path) && path.length > 3) return 35
  if (sameShape) return 30
  if (path.length > 3 && routeShape.includes(path)) return 25
  return 0
}

/**
 * Group routes by the file that declares them.
 */
export function groupRoutesByFile(routes: CodeGraphRoute[]): Map<string, CodeGraphRoute[]> {
  const grouped = new Map<string, CodeGraphRoute[]>()
  for (const route of routes) {
    const list = grouped.get(route.file)
    if (list) list.push(route)
    else grouped.set(route.file, [route])
  }
  return grouped
}

/* ------------------------------------------------------------------ */
/* Call chain                                                          */
/* ------------------------------------------------------------------ */

/**
 * Walk the call chain behind a route.
 *
 * CodeGraph resolves `route -> handler` as a `references` edge and
 * `function -> function` as `calls` edges. The walk is breadth first and
 * bounded in depth, size and the number of distinct files, because a route
 * that reaches the whole repository is not a useful answer.
 */
export async function buildCallChain(
  codeGraph: CodeGraph,
  projectRoot: string,
  route: CodeGraphRoute,
  options: ChainOptions = {},
): Promise<ChainNode[]> {
  return buildCallChainFromSymbol(
    codeGraph,
    projectRoot,
    {
      symbol: route.symbol || `${route.method} ${route.path}`,
      file: route.file,
      line: route.line,
      kind: 'route',
    },
    options,
  )
}

/**
 * Walk the call chain behind a symbol.
 *
 * A boundary that is not a route — an RPC method, a queue consumer, a
 * scheduled job — starts its chain at a symbol rather than at a route. The
 * walk is the same one; only the door it starts from is different.
 */
export async function buildCallChainFromSymbol(
  codeGraph: CodeGraph,
  projectRoot: string,
  start: { symbol: string; file: string; line: number; kind?: string },
  options: ChainOptions = {},
): Promise<ChainNode[]> {
  const maxDepth = options.maxDepth ?? 3
  const maxNodes = options.maxNodes ?? 60
  const maxFiles = options.maxFiles ?? 12

  const seen = new Set<string>()
  const files = new Set<string>()
  const chain: ChainNode[] = []

  let frontier: ChainNode[] = [
    {
      symbol: start.symbol,
      file: start.file,
      line: start.line,
      kind: start.kind ?? 'method',
      role: 'handler',
      depth: 0,
    },
  ]
  seen.add(`${start.file}#${start.symbol}`)
  files.add(start.file)

  while (frontier.length > 0 && chain.length < maxNodes && files.size <= maxFiles) {
    const next: ChainNode[] = []
    for (const node of frontier) {
      if (node.depth >= maxDepth) continue
      const callees = await codeGraph.callees(projectRoot, node.symbol, node.file)
      for (const edge of callees.edges) {
        const key = edge.id ?? `${edge.filePath}#${edge.name}`
        if (seen.has(key)) continue
        seen.add(key)
        const child: ChainNode = {
          symbol: edge.name,
          file: edge.filePath,
          line: edge.startLine,
          kind: edge.kind,
          role: inferRole(edge, node),
          depth: node.depth + 1,
          via: edge.relationships?.join(',') ?? 'calls',
        }
        chain.push(child)
        if (!files.has(edge.filePath)) files.add(edge.filePath)
        next.push(child)
        if (chain.length >= maxNodes || files.size > maxFiles) break
      }
      if (chain.length >= maxNodes || files.size > maxFiles) break
    }
    frontier = next
  }

  return chain
}

/**
 * Guess what role a symbol plays.
 *
 * The guess is based on where the symbol lives, which is the cheapest signal
 * that is right most of the time in a layered backend.
 */
export function inferRole(edge: CodeGraphEdge, parent?: ChainNode): ChainStep['role'] {
  const file = edge.filePath.toLowerCase()
  if (isExternalPath(file)) return 'external'
  if (parent?.kind === 'route') return 'handler'
  if (/(^|\/)(api|apis|controllers?|routes?|endpoints?|handlers?|views?|resolvers?)(\/|$)/.test(file)) {
    return 'handler'
  }
  if (/(^|\/)(services?|usecases?|domain|business|commands?|queries?)(\/|$)/.test(file)) {
    return 'service'
  }
  if (/(^|\/)(repositories|repository|dao|db|database|store|stores|models?|entities|schemas?)(\/|$)/.test(file)) {
    return 'repository'
  }
  if (/(^|\/)(utils?|helpers?|common|shared|lib|support)($|\/)/.test(file)) {
    return 'util'
  }
  if (/(^|\/)(models?|entities|schemas?|types?)(\/|$)/.test(file)) {
    return 'model'
  }
  return edge.kind === 'method' || edge.kind === 'class' ? 'service' : 'util'
}

/**
 * Is this path outside the project?
 */
export function isExternalPath(path: string): boolean {
  const lower = path.toLowerCase()
  return (
    lower.startsWith('../') ||
    lower.includes('/site-packages/') ||
    lower.includes('/node_modules/') ||
    lower.startsWith('node_modules/')
  )
}

/**
 * Convert chain nodes into the shape stored in a profile.
 */
export function chainToSteps(chain: ChainNode[]): ChainStep[] {
  return chain.map((node) => ({
    symbol: node.symbol,
    file: node.file,
    line: node.line,
    role: node.role,
    depth: node.depth,
    language: node.language,
  }))
}

/* ------------------------------------------------------------------ */
/* Decision candidates                                                 */
/* ------------------------------------------------------------------ */

/**
 * Files that never contain business decisions.
 */
const EXCLUDED_PATH = /(^|\/)(node_modules|\.git|\.codegraph|dist|build|target|vendor|__pycache__|\.venv|venv|migrations?|alembic|fixtures?)(\/|$)/i

/**
 * Files that are worth scanning.
 */
const INCLUDED_PATH = /\.(py|js|jsx|ts|tsx|java|kt|go|rb|php|cs|c|cc|cpp|h|rs|scala|dart|swift|vue|svelte)$/i

/**
 * Patterns that never carry business meaning.
 */
const TRIVIAL_CONDITION = [
  /__name__/,
  /\bis\s+(not\s+)?None\b/,
  /\b==\s*null\b/i,
  /!=\s*null\b/i,
  /===\s*undefined\b/,
  /!==\s*undefined\b/,
  /\bisinstance\s*\(/,
  /\bissubclass\s*\(/,
  /\bhasattr\s*\(/,
  /\btype\s*\(/,
  /\blen\s*\([^)]*\)\s*(==|!=|>|<)/,
  /\blength\s*(==|!=|>|<)/,
  /^!\s*[A-Za-z_$][\w.$]*$/,
  /^not\s+[A-Za-z_$][\w.$]*$/,
  // A bare name is technical; an attribute of it (`user.is_admin`) is a rule.
  /^\(?[A-Za-z_$][\w]*\)?$/,
  /^\s*(else|try|finally|pass|return|raise|throw)\b/,
  /\bassert\b/,
  /\b(logging|logger|print|console)\b/,
]

interface ConditionPattern {
  kind: DecisionCandidate['kind']
  regex: RegExp
  /** How to pull the condition out of the matched text. */
  extract: (match: RegExpMatchArray) => string
}

/**
 * The condition patterns, ordered by how likely they are to be business logic.
 */
const CONDITION_PATTERNS: ConditionPattern[] = [
  {
    kind: 'if',
    regex: /^(?:el)?if\s*\((.+)\)\s*\{?\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'if',
    regex: /^(?:el)?if\s+(.+?):\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'switch',
    regex: /^switch\s*\((.+)\)\s*\{?\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'switch',
    regex: /^switch\s+(.+?)\s*\{$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'case',
    regex: /^case\s+(.+?):\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'case',
    regex: /^case\s+(.+?)\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'catch',
    regex: /^catch\s*\((.+)\)\s*\{?\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'catch',
    regex: /^except\s*(.+?):\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'loop',
    regex: /^(?:while|for)\s*\((.+)\)\s*\{?\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    kind: 'loop',
    regex: /^(?:while|for)\s+(.+?):\s*$/,
    extract: (match) => match[1].trim(),
  },
  {
    // `value if condition else other` — the shape Python and Rust use.
    kind: 'ternary',
    regex: /^(.+?)\s+if\s+(.+?)\s+else\s+(.+)$/,
    extract: (match) => match[2].trim(),
  },
  {
    kind: 'ternary',
    regex: /^(.*?)\?([^?:]+):(.+)$/,
    extract: (match) => `${match[2].trim()} : ${match[3].trim()}`,
  },
]

/**
 * Find the places in a set of files where the program decides something.
 *
 * The scanner is deliberately shallow — a regex over source lines — because
 * it has to work for ten languages without a parser per language. Its output
 * is a shortlist for the AI, never a verdict.
 */
export function collectDecisionCandidates(
  projectRoot: string,
  files: string[],
  options: CandidateOptions = {},
): DecisionCandidate[] {
  const maxPerFile = options.maxPerFile ?? 25
  const maxTotal = options.maxTotal ?? 120

  const candidates: DecisionCandidate[] = []
  const seen = new Set<string>()

  for (const file of files) {
    if (candidates.length >= maxTotal) break
    if (!shouldScanFile(file)) continue

    const path = resolve(projectRoot, file)
    let content = options.cache?.get(path)
    if (content === undefined) {
      content = readTextFile(path) ?? ''
      options.cache?.set(path, content)
    }
    if (!content) continue

    const lines = content.split(/\r?\n/)
    const perFile: DecisionCandidate[] = []
    let inDocstring = false
    let docstringDelimiter = ''

    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index]
      const lineNumber = index + 1
      const trimmed = raw.trim()

      if (inDocstring) {
        if (trimmed.startsWith(docstringDelimiter)) inDocstring = false
        continue
      }
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('*')) continue

      const candidate = classifyLine(trimmed, file, lineNumber)
      if (!candidate) continue

      const key = `${file}:${lineNumber}`
      if (seen.has(key)) continue
      seen.add(key)
      perFile.push(candidate)
      if (perFile.length >= maxPerFile) break
    }

    candidates.push(...perFile)
    if (candidates.length >= maxTotal) break
  }

  return candidates
}

/**
 * Decide whether one source line is a decision worth looking at.
 */
export function classifyLine(
  trimmed: string,
  file: string,
  lineNumber: number,
): DecisionCandidate | null {
  for (const pattern of CONDITION_PATTERNS) {
    const match = trimmed.match(pattern.regex)
    if (!match) continue

    const condition = pattern.extract(match)
    if (!condition || condition.length > 300) continue

    const reasons: string[] = []
    if (isTrivialCondition(condition)) continue

    let importance = 0.5
    reasons.push(`matched a ${pattern.kind} condition`)

    if (pattern.kind === 'case' || pattern.kind === 'switch') {
      importance += 0.1
      reasons.push('a switch case usually names a business state')
    }
    if (pattern.kind === 'catch') {
      importance += 0.05
      reasons.push('an exception branch often encodes a fallback or degrade rule')
    }
    if (pattern.kind === 'ternary') {
      importance -= 0.05
      reasons.push('a ternary is often a small inline default')
    }
    if (condition.includes('&&') || condition.includes('||') || condition.includes(' and ') || condition.includes(' or ')) {
      importance += 0.1
      reasons.push('a compound condition usually guards a rule with several parts')
    }
    if (/==|!=|>=|<=|>|</.test(condition)) {
      importance += 0.05
      reasons.push('a comparison against a threshold is often a numeric rule')
    }

    return {
      id: `${file}:${lineNumber}`,
      file,
      line: lineNumber,
      kind: pattern.kind,
      text: trimmed,
      condition,
      importance: Math.min(1, Number(importance.toFixed(2))),
      reasons,
    }
  }
  return null
}

/**
 * Is this condition technical rather than business?
 */
export function isTrivialCondition(condition: string): boolean {
  const normalized = condition.trim()
  if (!normalized) return true
  return TRIVIAL_CONDITION.some((pattern) => pattern.test(normalized))
}

/**
 * Should this file be scanned for decisions?
 */
export function shouldScanFile(file: string): boolean {
  if (!INCLUDED_PATH.test(file)) return false
  if (EXCLUDED_PATH.test(file)) return false
  if (/(^|\/)test[^/]*\.[a-z]+$/i.test(file)) return false
  if (/[^/]*_test\.[a-z]+$/i.test(file)) return false
  if (/\.(test|spec)\.[a-z]+$/i.test(file)) return false
  if (/(^|\/)tests?(\/|$)/i.test(file)) return false
  return true
}

/* ------------------------------------------------------------------ */
/* Source excerpts                                                     */
/* ------------------------------------------------------------------ */

/**
 * Read a window of lines around one line of a file.
 */
export function readSourceWindow(
  projectRoot: string,
  file: string,
  line: number,
  radius = 12,
): SourceWindow | null {
  const content = readTextFile(resolve(projectRoot, file))
  if (!content) return null
  const lines = content.split(/\r?\n/)
  const start = Math.max(1, line - radius)
  const end = Math.min(lines.length, line + radius)
  if (start > lines.length) return null
  return {
    file,
    startLine: start,
    endLine: end,
    lines: lines.slice(start - 1, end).map((text, index) => ({ number: start + index, text })),
  }
}

/**
 * Read the signature of the function that starts at or before `line`.
 *
 * This is how the plugin learns the shape of an entry payload without a
 * running system.
 */
export function extractSignature(
  projectRoot: string,
  file: string,
  line: number,
): { signature: string; parameters: string[]; startLine: number } | null {
  const content = readTextFile(resolve(projectRoot, file))
  if (!content) return null
  const lines = content.split(/\r?\n/)
  const index = Math.max(0, Math.min(lines.length - 1, line - 1))

  for (let cursor = index; cursor >= 0 && cursor > index - 40; cursor -= 1) {
    const text = lines[cursor]
    if (!text) continue
    if (/^\s*(async\s+)?def\s+/.test(text) || /^\s*(export\s+)?(async\s+)?function\s+/.test(text) || /^\s*(public|private|protected)\s+/.test(text)) {
      const parameters = parseParameters(text)
      return { signature: text.trim(), parameters, startLine: cursor + 1 }
    }
  }
  return null
}

/**
 * Pull parameter names out of a function signature.
 */
export function parseParameters(signature: string): string[] {
  const open = signature.indexOf('(')
  const close = signature.lastIndexOf(')')
  if (open === -1 || close === -1 || close < open) return []
  const inner = signature.slice(open + 1, close)
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const character of inner) {
    if (character === '(' || character === '[' || character === '{') depth += 1
    if (character === ')' || character === ']' || character === '}') depth -= 1
    if (character === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += character
  }
  if (current.trim()) parts.push(current)
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.split(/[:=]/)[0].trim())
    .filter(Boolean)
}

/* ------------------------------------------------------------------ */
/* Importance signals                                                  */
/* ------------------------------------------------------------------ */

/**
 * Rank routes by how much the repository leans on them.
 *
 * No single signal is trustworthy, so each one is kept in the result and the
 * score is only a starting point for a conversation.
 */
export function scoreRouteSignals(input: {
  route: CodeGraphRoute
  testCount: number
  dependentCount: number
  siblingRoutes: number
  recentCommits: number
}): RouteSignals {
  const reasons: string[] = []
  let score = 0

  if (input.testCount > 0) {
    score += 25 + Math.min(input.testCount, 4) * 5
    reasons.push(`${input.testCount} test file(s) depend on this file`)
  } else {
    reasons.push('no test file depends on this file')
  }
  if (input.dependentCount > 0) {
    score += Math.min(input.dependentCount, 6) * 4
    reasons.push(`${input.dependentCount} dependent symbol(s) in the index`)
  }
  if (input.siblingRoutes >= 3) {
    score += 10
    reasons.push(`${input.siblingRoutes} routes share this file, so it looks like a product surface`)
  }
  if (input.recentCommits > 0) {
    score += Math.min(input.recentCommits, 6) * 3
    reasons.push(`${input.recentCommits} commits in the last 90 days`)
  }
  if (/(^|\/)(api|apis|controllers?|routes?)(\/|$)/i.test(input.route.file)) {
    score += 5
  }

  return {
    route: input.route,
    testCount: input.testCount,
    dependentCount: input.dependentCount,
    siblingRoutes: input.siblingRoutes,
    recentCommits: input.recentCommits,
    score,
    reasons,
  }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

/**
 * Read a text file, returning null when it cannot be read.
 */
export function readTextFile(path: string): string | null {
  try {
    const stats = statSync(path)
    if (!stats.isFile()) return null
    // Refuse to load anything that is obviously not source.
    if (stats.size > 2 * 1024 * 1024) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * The file name of a path.
 */
export function fileName(path: string): string {
  return basename(path)
}

/**
 * The extension of a path, lower case.
 */
export function fileExtension(path: string): string {
  return extname(path).toLowerCase()
}

/**
 * A path relative to the project root.
 */
export function relativeToRoot(projectRoot: string, path: string): string {
  return relative(projectRoot, path) || path
}
