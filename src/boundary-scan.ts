/**
 * Finding the doors CodeGraph does not know.
 *
 * A boundary rule says how to recognise a door: the files it may live in, the
 * annotation that marks it, the name it should be given. This module walks
 * the repository, finds the symbols the rule points at and turns them into
 * candidates — the things a person or an agent can then accept.
 *
 * The scanner reads the text of the repository; it does not build a symbol
 * graph of its own. What it finds is a *place in the code* — a file, a line, a
 * symbol — and the call chain behind that place is still read from CodeGraph,
 * because CodeGraph knows the edges and this module only knows the doors.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { join, resolve } from 'node:path'

import type { BoundaryKind, BoundaryRule } from './boundary-rules.js'

/** One door a rule pointed at. */
export interface BoundaryCandidate {
  /** The rule that found it. */
  rule: string
  /** What kind of door it is. */
  kind: BoundaryKind
  /** The name the door is given. */
  identity: string
  /** The symbol in the code. */
  symbol: string
  /** The class the symbol lives in, when there is one. */
  className: string
  /** Repository-relative path of the file. */
  file: string
  /** 1-based line of the definition. */
  line: number
  /** Whether the rule looks at a class or at one of its methods. */
  scope: 'class' | 'method'
  /** The chain the door belongs to, as the rule says it. */
  chain: string
  /** A title in the product's language. */
  title: string
  /** One sentence about what the door does. */
  summary: string
}

/** Limits the scan, so that a large repository cannot stall the tool. */
export interface ScanOptions {
  /** How many files are read at most. */
  maxFiles?: number
  /** How many doors one rule may contribute at most. */
  maxPerRule?: number
  /** Files larger than this are not read. */
  maxFileSize?: number
}

/** Directories that hold no doors and are never worth reading. */
const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  '.codegraph',
  '.business-graph',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.tox',
  '.venv',
  'venv',
  '__pycache__',
  'node_modules',
  'bower_components',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  'vendor',
  'site-packages',
  '.next',
  '.nuxt',
  '.gradle',
])

/** Keywords that look like a call but are not a definition. */
const NOT_A_SYMBOL = new Set([
  'if',
  'elif',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'catch',
  'try',
  'except',
  'finally',
  'return',
  'new',
  'do',
  'with',
  'print',
  'assert',
  'del',
  'import',
  'from',
  'await',
  'yield',
  'match',
  'unless',
  'lambda',
  'function',
  'class',
  'def',
  'struct',
  'interface',
  'enum',
  'trait',
  'func',
  'fn',
  'var',
  'let',
  'const',
])

const CLASS_RE =
  /^\s*(?:export\s+)?(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|final\s+|abstract\s+|sealed\s+|partial\s+|data\s+)*(?:class|struct|interface|enum|trait|object)\s+([A-Za-z_][\w]*)/
const PY_DEF_RE = /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/
const GO_FUNC_RE = /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/
const FN_RE = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|fn)\s+([A-Za-z_][\w]*)/
const METHOD_RE =
  /^\s*(?:(?:public|private|protected|internal|static|final|override|suspend|async|export|default|pub|open)\s+)*([A-Za-z_][\w]*)\s*\([^;{]*\)\s*(?::\s*[^{;]+)?\{/
const PACKAGE_RE = /^\s*package\s+([A-Za-z_][\w.]*)/

/**
 * Walk the repository and find the doors the rules point at.
 *
 * The rules are read one after the other and the files are read once, so a
 * repository with many rules is not read many times over.
 */
export function scanBoundaries(
  root: string,
  rules: BoundaryRule[],
  options: ScanOptions = {},
): BoundaryCandidate[] {
  const maxFiles = options.maxFiles ?? 5000
  const maxPerRule = options.maxPerRule ?? 200
  const maxFileSize = options.maxFileSize ?? 1_000_000
  if (rules.length === 0) return []

  const base = resolve(root)
  const files = collectFiles(base, maxFiles)
  const candidates: BoundaryCandidate[] = []

  for (const rule of rules) {
    const pathPattern = rule.match?.path ? globToRegExp(rule.match.path) : null
    const symbolPattern = rule.match?.symbol ? globToRegExp(rule.match.symbol) : null
    const annotations = rule.match?.annotations ?? []
    const scope = rule.scope ?? 'method'
    let found = 0

    for (const file of files) {
      if (found >= maxPerRule) break
      if (pathPattern && !pathPattern.test(file)) continue
      const text = readText(join(base, file), maxFileSize)
      if (text === null) continue
      const lines = text.split(/\r?\n/)
      const packageName = detectPackage(lines, file)

      for (let index = 0; index < lines.length; index += 1) {
        if (found >= maxPerRule) break
        const line = lines[index]
        if (annotations.length === 0) continue
        if (!annotations.some((annotation) => line.includes(annotation))) continue

        const definition = findDefinition(lines, index + 1, scope)
        if (!definition) continue
        if (symbolPattern && !symbolPattern.test(definition.name)) continue

        const identity = expandIdentity(rule, {
          symbol: definition.name,
          className: definition.className,
          packageName,
          file,
          scope,
        })
        if (!identity) continue

        candidates.push({
          rule: rule.name,
          kind: rule.kind,
          identity,
          symbol: definition.name,
          className: definition.className,
          file,
          line: definition.line,
          scope,
          chain: rule.chain ?? '',
          title: rule.title ?? identity,
          summary: rule.summary ?? '',
        })
        found += 1
      }
    }
  }

  return candidates
}

/**
 * One line about a door, for the command line.
 */
export function describeCandidate(candidate: BoundaryCandidate): string {
  const where = `${candidate.file}:${candidate.line}`
  const chain = candidate.chain ? `  ·  chain: ${candidate.chain}` : ''
  return `${candidate.identity}  [${candidate.kind}]  ${where}  ·  ${candidate.symbol}${chain}`
}

/**
 * The symbol that starts at a line.
 *
 * A person who points at a place in the code usually means the definition
 * that begins there or just below it — the line of a decorator is the line
 * above the definition it decorates.
 */
export function findSymbolAtLine(text: string, line: number): Definition | null {
  const lines = text.split(/\r?\n/)
  const index = Math.max(0, Math.min(lines.length - 1, line - 1))
  for (let scan = index; scan < Math.min(lines.length, index + 3); scan += 1) {
    const classMatch = CLASS_RE.exec(lines[scan])
    if (classMatch) {
      return { name: classMatch[1], className: classMatch[1], line: scan + 1 }
    }
    const match =
      PY_DEF_RE.exec(lines[scan]) ??
      GO_FUNC_RE.exec(lines[scan]) ??
      FN_RE.exec(lines[scan]) ??
      METHOD_RE.exec(lines[scan])
    if (!match) continue
    const name = match[1]
    if (NOT_A_SYMBOL.has(name)) continue
    return { name, className: findEnclosingClass(lines, scan), line: scan + 1 }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* the files                                                           */
/* ------------------------------------------------------------------ */

function collectFiles(root: string, maxFiles: number): string[] {
  const out: string[] = []
  const stack: string[] = ['']
  while (stack.length > 0) {
    const dir = stack.pop() as string
    const absolute = dir ? join(root, dir) : root
    let entries: Dirent[]
    try {
      entries = readdirSync(absolute, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.') {
        if (SKIP_DIRS.has(entry.name)) continue
      }
      const relativePath = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        stack.push(relativePath)
        continue
      }
      if (!entry.isFile()) continue
      out.push(relativePath)
      if (out.length >= maxFiles) return out
    }
  }
  return out
}

function readText(path: string, maxFileSize: number): string | null {
  try {
    const stats = statSync(path)
    if (stats.size > maxFileSize) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* the definitions                                                     */
/* ------------------------------------------------------------------ */

interface Definition {
  name: string
  className: string
  line: number
}

/**
 * Find the definition that belongs to an annotation.
 *
 * The annotation is on one line and the definition is on one of the next
 * few: a decorator sits above what it decorates. How far the search looks
 * depends on the language — a decorator is one line above, a Java annotation
 * is one line above, an annotation with arguments can be several lines long.
 */
function findDefinition(lines: string[], from: number, scope: 'class' | 'method'): Definition | null {
  const limit = Math.min(lines.length, from + 12)
  let className = ''
  for (let index = from; index < limit; index += 1) {
    const line = lines[index]
    const classMatch = CLASS_RE.exec(line)
    if (classMatch) {
      className = classMatch[1]
      if (scope === 'class') {
        return { name: className, className, line: index + 1 }
      }
      continue
    }
    if (scope === 'class') continue

    const match =
      PY_DEF_RE.exec(line) ?? GO_FUNC_RE.exec(line) ?? FN_RE.exec(line) ?? METHOD_RE.exec(line)
    if (!match) continue
    const name = match[1]
    if (NOT_A_SYMBOL.has(name)) continue
    const enclosing = className || findEnclosingClass(lines, index)
    return { name, className: enclosing, line: index + 1 }
  }
  return null
}

/**
 * The class a line lives in.
 *
 * The nearest class declaration above the line wins; a class that starts
 * after it does not count.
 */
function findEnclosingClass(lines: string[], index: number): string {
  // The class a definition belongs to is the one it is nested in: the class
  // line is indented less than the definition, and nothing of the same
  // level comes between them. A module-level function has no class at all,
  // even when the file names one further up.
  const definitionIndent = indentationOf(lines[index] ?? '')
  for (let scan = index - 1; scan >= 0; scan -= 1) {
    const line = lines[scan] ?? ''
    if (!line.trim()) continue
    const indent = indentationOf(line)
    if (indent >= definitionIndent) continue
    const match = CLASS_RE.exec(line)
    if (match) return match[1]
    // Something else stands between the two: the definition is not inside
    // that block any more.
    return ''
  }
  return ''
}

/**
 * How far a line is indented, in spaces.
 */
function indentationOf(line: string): number {
  const match = /^[ \t]*/.exec(line)
  return match ? match[0].length : 0
}

/**
 * The package a file belongs to.
 *
 * Java and Go say it in the file. Python says it in the path. Anything else
 * gets the directory it lives in, so that the identity of a door reads like
 * a place rather than a name.
 */
function detectPackage(lines: string[], file: string): string {
  for (const line of lines.slice(0, 40)) {
    const match = PACKAGE_RE.exec(line)
    if (match) return match[1]
  }
  const withoutExtension = file.replace(/\.[^./]+$/, '')
  const parts = withoutExtension.split('/')
  if (parts[parts.length - 1] === '__init__') parts.pop()
  parts.pop()
  return parts.join('.')
}

/* ------------------------------------------------------------------ */
/* the identity                                                        */
/* ------------------------------------------------------------------ */

interface IdentityContext {
  symbol: string
  className: string
  packageName: string
  file: string
  scope: 'class' | 'method'
}

/**
 * The name a door is given.
 *
 * A rule may name the door itself with a template such as
 * `{package}.{class}#{method}`. Without a template the door is named after
 * the code it lives in: the class and the method, or the class alone.
 */
function expandIdentity(rule: BoundaryRule, context: IdentityContext): string {
  const template = rule.identity?.trim()
  if (!template) {
    return context.className
      ? `${context.className}#${context.symbol}`
      : context.symbol
  }
  const values: Record<string, string> = {
    symbol: context.symbol,
    name: context.symbol,
    class: context.className,
    method: context.scope === 'method' ? context.symbol : '',
    package: context.packageName,
    file: context.file,
  }
  let identity = template
  for (const [key, value] of Object.entries(values)) {
    identity = identity.split(`{${key}}`).join(value)
  }
  // A template can ask for a piece the code does not have — a function that
  // lives outside a class has no class to name. What is left behind is a
  // name with holes in it, so the holes are closed and the rest is tidied.
  identity = identity.replace(/\{[a-z]+\}/g, '')
  identity = identity.replace(/\.{2,}/g, '.')
  identity = identity.replace(/\.\s*#/, '#')
  identity = identity.replace(/^[.\s]+|[.\s]+$/g, '')
  identity = identity.replace(/#\s*$/, '')
  identity = identity.replace(/\s+/g, ' ').trim()
  return identity || context.symbol
}

/* ------------------------------------------------------------------ */
/* the glob                                                            */
/* ------------------------------------------------------------------ */

/**
 * Turn a glob into a regular expression.
 *
 * `*` stays inside one path segment, `**` crosses them, `?` is one character.
 * That is the whole language the rules file uses.
 */
export function globToRegExp(pattern: string): RegExp {
  let out = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1
        if (pattern[index + 1] === '/') {
          index += 1
          out += '(?:.*/)?'
          continue
        }
        // A `**` at the end has to swallow the file name itself, not only
        // the directories above it.
        out += '.*'
        continue
      }
      out += '[^/]*'
      continue
    }
    if (char === '?') {
      out += '[^/]'
      continue
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}
