/**
 * The boundary rules of a repository.
 *
 * CodeGraph knows the doors of a repository: the HTTP routes it found in the
 * source. It does not know the doors of a protocol nobody wrote a route
 * decorator for — an RPC service, a queue consumer, a scheduled job. Those
 * are boundaries too, and the business starts there.
 *
 * A rule says how to recognise them. It lives in the repository, in
 * `.business-graph/boundaries.yaml`, next to the code it describes, so that
 * it travels with the code and a reader can see why a boundary is there.
 * The tool reads the file; it only writes it when it is told to.
 *
 * The file is small and written by hand, so this module carries a parser for
 * the part of YAML the file uses: nested maps, lists of maps, and lists of
 * plain strings. It is not a YAML implementation.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Where the rules live inside a repository. */
export const BOUNDARY_RULES_DIR = '.business-graph'

/** The file the rules live in, relative to the repository root. */
export const BOUNDARY_RULES_FILE = 'boundaries.yaml'

/** The kinds of boundary a rule can describe. */
export const BOUNDARY_KINDS = ['http', 'rpc', 'mq', 'job', 'other'] as const

/** One kind of boundary. */
export type BoundaryKind = (typeof BOUNDARY_KINDS)[number]

/**
 * One rule: how to recognise the boundaries of one shape.
 */
export interface BoundaryRule {
  /** The name of the rule. It is how the rule is addressed on the command line. */
  name: string
  /** What kind of boundary the rule describes. */
  kind: BoundaryKind
  /** Whether the boundary is a class or one of its methods. */
  scope?: 'class' | 'method'
  /** How to find the boundary in the code. */
  match?: {
    /** Annotations or decorators that mark the boundary. */
    annotations?: string[]
    /** A glob for the files the rule applies to. */
    path?: string
    /** A glob for the symbol names the rule applies to. */
    symbol?: string
    /**
     * A glob for the interface a class implements.
     *
     * A lot of doors are not marked at all: they are the methods of a class
     * that implements a known interface — an RPC port, a job contract, a
     * handler SPI. The glob is matched against the name of the implemented
     * type, both as it is written and by its last part, so `OrderPort` and
     * `com.example.spi.OrderPort` both find `implements com.example.spi.OrderPort`.
     */
    implements?: string
  }
  /** How the boundary is named, e.g. `{package}.{class}#{method}`. */
  identity?: string
  /** The chain the boundary belongs to. */
  chain?: string
  /**
   * The lane the boundary works in — who is answerable for it.
   *
   * A business fact: the team, the service or the component that owns the
   * door. Written down here, never worked out.
   */
  lane?: string
  /** A title in the product's language. */
  title?: string
  /** One sentence about what the boundary does. */
  summary?: string
}

/**
 * The absolute path of the rules file of a repository.
 */
export function boundaryRulesPath(root: string): string {
  return join(resolve(root), BOUNDARY_RULES_DIR, BOUNDARY_RULES_FILE)
}

/**
 * Read the boundary rules of a repository.
 *
 * A repository without the file has no rules — that is not an error.
 */
export function loadBoundaryRules(root: string): BoundaryRule[] {
  const path = boundaryRulesPath(root)
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  const parsed = parseYaml(text)
  if (!isRecord(parsed)) {
    throw new Error(`${path} does not hold a mapping — the rules file is broken`)
  }
  const rules = parsed.rules
  if (rules === undefined || rules === null) return []
  if (!Array.isArray(rules)) {
    throw new Error(`${path}: "rules" must be a list`)
  }
  return rules.map((rule, index) => toRule(rule, index, path))
}

/**
 * Write the boundary rules of a repository.
 *
 * @returns the path that was written.
 */
export function saveBoundaryRules(root: string, rules: BoundaryRule[]): string {
  const path = boundaryRulesPath(root)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, renderRules(rules), 'utf8')
  return path
}

/**
 * One line about a rule, for the command line.
 */
export function describeBoundaryRule(rule: BoundaryRule): string {
  const parts = [`${rule.name}  [${rule.kind}]`]
  const annotations = rule.match?.annotations ?? []
  if (annotations.length > 0) parts.push(`annotations: ${annotations.join(', ')}`)
  if (rule.match?.path) parts.push(`path: ${rule.match.path}`)
  if (rule.match?.symbol) parts.push(`symbol: ${rule.match.symbol}`)
  if (rule.match?.implements) parts.push(`implements: ${rule.match.implements}`)
  if (rule.scope) parts.push(`scope: ${rule.scope}`)
  if (rule.identity) parts.push(`identity: ${rule.identity}`)
  if (rule.chain) parts.push(`chain: ${rule.chain}`)
  if (rule.lane) parts.push(`lane: ${rule.lane}`)
  if (rule.title) parts.push(`title: ${rule.title}`)
  return parts.join('  ·  ')
}

/* ------------------------------------------------------------------ */
/* reading                                                             */
/* ------------------------------------------------------------------ */

function toRule(value: unknown, index: number, path: string): BoundaryRule {
  if (!isRecord(value)) {
    throw new Error(`${path}: rule ${index + 1} is not a mapping`)
  }
  const name = String(value.name ?? '').trim()
  if (!name) {
    throw new Error(`${path}: rule ${index + 1} has no name`)
  }
  const kind = String(value.kind ?? 'other').trim() as BoundaryKind
  if (!BOUNDARY_KINDS.includes(kind)) {
    throw new Error(
      `${path}: rule "${name}" has the kind "${kind}" — known kinds are ${BOUNDARY_KINDS.join(', ')}`,
    )
  }
  const rule: BoundaryRule = { name, kind }
  if (value.scope === 'class' || value.scope === 'method') rule.scope = value.scope
  const match = value.match
  if (isRecord(match)) {
    rule.match = {}
    if (Array.isArray(match.annotations)) {
      rule.match.annotations = match.annotations.map((item) => String(item))
    }
    if (typeof match.path === 'string') rule.match.path = match.path
    if (typeof match.symbol === 'string') rule.match.symbol = match.symbol
    if (typeof match.implements === 'string') rule.match.implements = match.implements
  }
  if (typeof value.identity === 'string') rule.identity = value.identity
  if (typeof value.chain === 'string') rule.chain = value.chain
  if (typeof value.lane === 'string') rule.lane = value.lane
  if (typeof value.title === 'string') rule.title = value.title
  if (typeof value.summary === 'string') rule.summary = value.summary
  return rule
}

/* ------------------------------------------------------------------ */
/* writing                                                             */
/* ------------------------------------------------------------------ */

/**
 * Render the rules as YAML.
 */
export function renderRules(rules: BoundaryRule[]): string {
  const lines: string[] = [
    '# Boundary rules — the doors CodeGraph does not know.',
    '#',
    '# A rule says: in the files that look like this, the symbols that carry',
    '# this annotation are boundaries of this kind. The tool reads this file;',
    '# it only writes it when you ask it to.',
    'version: 1',
    'rules:',
  ]
  for (const rule of rules) {
    lines.push(`  - name: ${quote(rule.name)}`)
    lines.push(`    kind: ${quote(rule.kind)}`)
    if (rule.scope) lines.push(`    scope: ${quote(rule.scope)}`)
    const annotations = rule.match?.annotations ?? []
    const hasPath = Boolean(rule.match?.path)
    const hasSymbol = Boolean(rule.match?.symbol)
    const hasImplements = Boolean(rule.match?.implements)
    if (annotations.length > 0 || hasPath || hasSymbol || hasImplements) {
      lines.push('    match:')
      if (annotations.length > 0) {
        lines.push(`      annotations: [${annotations.map((item) => quote(item)).join(', ')}]`)
      }
      if (hasPath) lines.push(`      path: ${quote(rule.match!.path!)}`)
      if (hasSymbol) lines.push(`      symbol: ${quote(rule.match!.symbol!)}`)
      if (hasImplements) lines.push(`      implements: ${quote(rule.match!.implements!)}`)
    }
    if (rule.identity) lines.push(`    identity: ${quote(rule.identity)}`)
    if (rule.chain) lines.push(`    chain: ${quote(rule.chain)}`)
    if (rule.lane) lines.push(`    lane: ${quote(rule.lane)}`)
    if (rule.title) lines.push(`    title: ${quote(rule.title)}`)
    if (rule.summary) lines.push(`    summary: ${quote(rule.summary)}`)
  }
  return `${lines.join('\n')}\n`
}

function quote(value: string): string {
  if (value === '') return "''"
  if (/^[A-Za-z_][\w.\-/#{}@ ]*$/.test(value) && !value.endsWith(' ')) return value
  return `'${value.replace(/'/g, "''")}'`
}

/* ------------------------------------------------------------------ */
/* a small YAML                                                        */
/* ------------------------------------------------------------------ */

interface Line {
  indent: number
  text: string
}

function parseYaml(text: string): unknown {
  const lines = tokenize(text)
  if (lines.length === 0) return {}
  const [value] = parseBlock(lines, 0, lines[0].indent)
  return value
}

function tokenize(text: string): Line[] {
  const out: Line[] = []
  for (const raw of text.split(/\r?\n/)) {
    const stripped = stripComment(raw)
    if (!stripped.trim()) continue
    const indent = stripped.length - stripped.trimStart().length
    out.push({ indent, text: stripped.trim() })
  }
  return out
}

/**
 * Remove a trailing comment.
 *
 * A `#` that is not inside a quoted string starts a comment. The rules file
 * holds glob patterns, so the rule has to be careful with the sharp signs.
 */
function stripComment(line: string): string {
  let quoteChar = ''
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quoteChar) {
      if (char === quoteChar) quoteChar = ''
      continue
    }
    if (char === '"' || char === "'") {
      quoteChar = char
      continue
    }
    if (char === '#' && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index)
    }
  }
  return line
}

function parseBlock(lines: Line[], start: number, indent: number): [unknown, number] {
  if (start >= lines.length) return [{}, start]
  if (lines[start].text.startsWith('- ') || lines[start].text === '-') {
    return parseSequence(lines, start, indent)
  }
  return parseMapping(lines, start, indent)
}

function parseSequence(lines: Line[], start: number, indent: number): [unknown[], number] {
  const items: unknown[] = []
  let index = start
  while (index < lines.length && lines[index].indent === indent) {
    const text = lines[index].text
    if (!text.startsWith('- ') && text !== '-') break
    const inline = text === '-' ? '' : text.slice(2).trim()
    index += 1
    if (!inline) {
      if (index < lines.length && lines[index].indent > indent) {
        const [value, next] = parseBlock(lines, index, lines[index].indent)
        items.push(value)
        index = next
      } else {
        items.push(null)
      }
      continue
    }
    // `- key: value` opens a mapping that continues on the following lines.
    const colon = findKeyColon(inline)
    if (colon >= 0) {
      const synthetic: Line[] = [{ indent: indent + 2, text: inline }]
      let scan = index
      while (scan < lines.length && lines[scan].indent > indent) {
        synthetic.push(lines[scan])
        scan += 1
      }
      const [value] = parseMapping(synthetic, 0, indent + 2)
      items.push(value)
      index = scan
      continue
    }
    items.push(parseScalar(inline))
  }
  return [items, index]
}

function parseMapping(lines: Line[], start: number, indent: number): [Record<string, unknown>, number] {
  const map: Record<string, unknown> = {}
  let index = start
  while (index < lines.length && lines[index].indent === indent) {
    const text = lines[index].text
    if (text.startsWith('- ')) break
    const colon = findKeyColon(text)
    if (colon < 0) {
      index += 1
      continue
    }
    const key = text.slice(0, colon).trim().replace(/^['"]|['"]$/g, '')
    const inline = text.slice(colon + 1).trim()
    index += 1
    if (inline) {
      map[key] = parseScalar(inline)
      continue
    }
    if (index < lines.length && lines[index].indent > indent) {
      const [value, next] = parseBlock(lines, index, lines[index].indent)
      map[key] = value
      index = next
      continue
    }
    if (index < lines.length && lines[index].indent === indent && lines[index].text.startsWith('- ')) {
      const [value, next] = parseSequence(lines, index, indent)
      map[key] = value
      index = next
      continue
    }
    map[key] = null
  }
  return [map, index]
}

/**
 * The position of the colon that separates a key from its value.
 *
 * A colon inside a quoted string does not count, and neither does one that
 * is part of a value like `12:30`.
 */
function findKeyColon(text: string): number {
  let quoteChar = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoteChar) {
      if (char === quoteChar) quoteChar = ''
      continue
    }
    if (char === '"' || char === "'") {
      quoteChar = char
      continue
    }
    if (char === ':' && (index + 1 >= text.length || /\s/.test(text[index + 1]))) {
      return index
    }
  }
  return -1
}

function parseScalar(raw: string): unknown {
  const text = raw.trim()
  if (!text) return ''
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim()
    if (!inner) return []
    return splitFlow(inner).map((item) => parseScalar(item))
  }
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text.slice(1, -1)
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'")
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+$/.test(text)) return Number(text)
  return text
}

function splitFlow(text: string): string[] {
  const parts: string[] = []
  let current = ''
  let quoteChar = ''
  for (const char of text) {
    if (quoteChar) {
      current += char
      if (char === quoteChar) quoteChar = ''
      continue
    }
    if (char === '"' || char === "'") {
      quoteChar = char
      current += char
      continue
    }
    if (char === ',') {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
