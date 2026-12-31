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
  /** Told when a limit cut the scan short, so the tool can say so. */
  onLimit?: (hit: LimitHit) => void
}

/** A limit that cut the scan short. */
export interface LimitHit {
  /** Which limit it was. */
  kind: 'files' | 'per-rule'
  /** The number that was reached. */
  limit: number
  /** The rule that ran out of room, when it was one rule. */
  rule?: string
}

/** How many files a scan reads when nobody says otherwise. */
export const DEFAULT_MAX_FILES = 20000

/** How many doors one rule may find when nobody says otherwise. */
export const DEFAULT_MAX_PER_RULE = 1000

/** Directories that hold no doors and are never worth reading. */
const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  '.codegraph',
  '.business-graph',
  '.coverage',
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
const FN_RE = /^\s*(?:export\s+)?(?:pub\s+)?(?:default\s+)?(?:async\s+)?(?:function|fn)\s+([A-Za-z_][\w]*)/
const KT_FUNC_RE =
  /^\s*(?:(?:public|private|protected|internal|open|override|suspend|inline|operator|abstract)\s+)*fun\s+([A-Za-z_][\w]*)/
/**
 * A method as it is written in Java, C#, Kotlin, TypeScript or Go.
 *
 * The return type is written before the name — `public void save(Order o)`
 * — and it is optional, because TypeScript may leave it out. The name is
 * the word right before the parenthesis, and it is never a word of the
 * language: `function`, `if` and `return` are not methods.
 */
const METHOD_RE =
  /^\s*(?:(?:public|private|protected|internal|static|final|override|suspend|async|export|default|pub|open|inline|operator|abstract|readonly|sealed)\s+)*(?:[A-Za-z_][\w$.]*(?:\s*<[^<>;{}]*>)?(?:\s*\[\s*\])*\s+)?(?!(?:function|fn|fun|def|return|if|else|for|while|switch|case|catch|new|class|interface|enum|struct|trait|try|do|var|let|const)\b)([A-Za-z_][\w]*)\s*\([^;{]*\)\s*(?::\s*[^{;]+)?(?:\s+throws\s+[^{;]+)?\{/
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
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
  const maxPerRule = options.maxPerRule ?? DEFAULT_MAX_PER_RULE
  const maxFileSize = options.maxFileSize ?? 1_000_000
  if (rules.length === 0) return []

  const base = resolve(root)
  const collected = collectFiles(base, maxFiles)
  if (collected.truncated) {
    options.onLimit?.({ kind: 'files', limit: maxFiles })
  }
  const candidates: BoundaryCandidate[] = []

  for (const rule of rules) {
    const pathPattern = rule.match?.path ? globToRegExp(rule.match.path) : null
    const symbolPattern = rule.match?.symbol ? globToRegExp(rule.match.symbol) : null
    const implementsPattern = rule.match?.implements ?? null
    const annotations = rule.match?.annotations ?? []
    const scope = rule.scope ?? 'method'
    let found = 0

    const add = (
      definition: Definition,
      className: string,
      file: string,
      packageName: string,
    ): void => {
      if (symbolPattern && !symbolPattern.test(definition.name)) return
      const identity = expandIdentity(rule, {
        symbol: definition.name,
        className,
        packageName,
        file,
        scope,
      })
      if (!identity) return
      candidates.push({
        rule: rule.name,
        kind: rule.kind,
        identity,
        symbol: definition.name,
        className,
        file,
        line: definition.line,
        scope,
        chain: rule.chain ?? '',
        title: rule.title ?? identity,
        summary: rule.summary ?? '',
      })
      found += 1
    }

    for (const file of collected.paths) {
      if (found >= maxPerRule) break
      if (pathPattern && !pathPattern.test(file)) continue
      const text = readText(join(base, file), maxFileSize)
      if (text === null) continue
      const lines = text.split(/\r?\n/)
      const packageName = detectPackage(lines, file)

      // Doors that an annotation marks.
      if (annotations.length > 0) {
        for (let index = 0; index < lines.length; index += 1) {
          if (found >= maxPerRule) break
          const line = lines[index]
          if (!annotations.some((annotation) => line.includes(annotation))) continue

          const definition = findDefinition(lines, index + 1, scope)
          if (!definition) continue
          // A rule that names an interface wants the doors of the classes
          // that implement it, and nothing else.
          if (
            implementsPattern &&
            !enclosingClassImplements(lines, definition.line, implementsPattern)
          ) {
            continue
          }
          add(definition, definition.className, file, packageName)
        }
      }

      // Doors of the classes that implement an interface.
      if (implementsPattern) {
        for (const info of findImplementingClasses(lines, implementsPattern)) {
          if (found >= maxPerRule) break
          const definitions =
            scope === 'class'
              ? [{ name: info.name, className: info.name, line: info.line }]
              : methodsOfClass(lines, info)
          for (const definition of definitions) {
            if (found >= maxPerRule) break
            if (
              annotations.length > 0 &&
              !hasAnnotationAt(lines, definition.line, annotations)
            ) {
              continue
            }
            add(definition, info.name, file, packageName)
          }
        }
      }
    }

    if (found >= maxPerRule) {
      options.onLimit?.({ kind: 'per-rule', limit: maxPerRule, rule: rule.name })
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
      KT_FUNC_RE.exec(lines[scan]) ??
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

function collectFiles(root: string, maxFiles: number): { paths: string[]; truncated: boolean } {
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
      if (out.length >= maxFiles) return { paths: out, truncated: true }
    }
  }
  return { paths: out, truncated: false }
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
/* the interface a class implements                                    */
/* ------------------------------------------------------------------ */

/** One class that says what it implements. */
interface ClassInfo {
  /** The name of the class. */
  name: string
  /** 1-based line of the declaration. */
  line: number
  /** The indentation of the declaration. */
  indent: number
}

/**
 * The classes of a file that implement the wanted interface.
 *
 * "Implements" is written differently in every language, and the rule only
 * cares about the name: `implements A, B` in Java and TypeScript, `extends`
 * plus `implements` in PHP, `: IBar` in C# and Kotlin, `(Base)` in Python.
 * All of them are read the same way — what is left is the name of the type.
 */
function findImplementingClasses(lines: string[], pattern: string): ClassInfo[] {
  const out: ClassInfo[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const classMatch = CLASS_RE.exec(line)
    if (!classMatch) continue
    const names = implementedNames(line)
    if (!names.some((name) => matchesImplements(pattern, name))) continue
    out.push({
      name: classMatch[1],
      line: index + 1,
      indent: indentationOf(line),
    })
  }
  return out
}

/**
 * The types a class declaration says it implements.
 */
function implementedNames(line: string): string[] {
  // Java, TypeScript, Kotlin (with `:`), PHP: `implements A, B`.
  const implementsMatch = /\bimplements\s+([^{]+)/i.exec(line)
  if (implementsMatch) return splitTypeList(implementsMatch[1])

  // Python: `class Handler(Base, metaclass=Meta):` — the bases are the
  // interfaces it takes on. A Kotlin constructor takes parentheses too, but
  // what is written in them is `name: Type`, not a list of bases.
  const pythonMatch = /^\s*class\s+[A-Za-z_]\w*\s*\(([^)]*)\)/.exec(line)
  if (pythonMatch && !pythonMatch[1].includes(':')) {
    return splitTypeList(pythonMatch[1]).filter((name) => !name.includes('='))
  }

  // C# and Kotlin: `class Handler : IHandler`.
  const colon = colonOutsideParens(line)
  if (colon >= 0) return splitTypeList(line.slice(colon + 1))

  return []
}

/**
 * Split a list of types into single names.
 *
 * Generics and arguments are dropped: `IHandler<T>` is `IHandler`, and
 * `IHandler()` is `IHandler`.
 */
function splitTypeList(text: string): string[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .map((part) => part.replace(/[{}].*$/, '').trim())
    .map((part) => part.replace(/<.*$/, '').trim())
    .map((part) => part.replace(/\(.*$/, '').trim())
    .map((part) => part.replace(/^new\s+/, '').trim())
    .filter((part) => part.length > 0)
}

/**
 * Does a type name answer to the pattern?
 *
 * The pattern is matched against the name as it is written and against its
 * last part, so `OrderPort` finds `com.example.spi.OrderPort` and
 * `com.example.spi.OrderPort` finds `OrderPort`. A pattern with a `*` in it
 * is matched as a glob.
 */
function matchesImplements(pattern: string, name: string): boolean {
  const simple = name.split('.').pop() ?? name
  if (pattern.includes('*')) {
    const glob = globToRegExp(pattern)
    return glob.test(name) || glob.test(simple)
  }
  const wanted = pattern.split('.').pop() ?? pattern
  return wanted === simple
}

/**
 * The colon that starts the list of base types, if there is one.
 *
 * A colon inside the parentheses of a constructor does not count: in Kotlin
 * `class Handler(val id: String) : IHandler` the list starts after the
 * closing parenthesis.
 */
function colonOutsideParens(line: string): number {
  let depth = 0
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ':' && depth === 0) return index
  }
  return -1
}

/**
 * The methods of a class that a person may call.
 *
 * The ones that are not part of the contract are left out: private methods,
 * names that begin with an underscore, and the constructors — a door is
 * something somebody else opens.
 */
function methodsOfClass(lines: string[], info: ClassInfo): Definition[] {
  const bodyIndent = bodyIndentOf(lines, info)
  if (bodyIndent === null) return []
  const out: Definition[] = []
  for (let index = info.line; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.trim()) continue
    const indent = indentationOf(line)
    if (indent <= info.indent) break
    if (indent !== bodyIndent) continue
    const match =
      PY_DEF_RE.exec(line) ??
      GO_FUNC_RE.exec(line) ??
      KT_FUNC_RE.exec(line) ??
      FN_RE.exec(line) ??
      METHOD_RE.exec(line)
    if (!match) continue
    const name = match[1]
    if (NOT_A_SYMBOL.has(name)) continue
    if (name.startsWith('_')) continue
    // A constructor has the name of its class: it is how the object is
    // made, not a door somebody opens.
    if (name === info.name) continue
    if (name === 'constructor' || name === '__init__') continue
    if (/^\s*(?:private|protected)\b/.test(line)) continue
    out.push({ name, className: info.name, line: index + 1 })
  }
  return out
}

/**
 * The indentation of the body of a class.
 */
function bodyIndentOf(lines: string[], info: ClassInfo): number | null {
  for (let index = info.line; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.trim()) continue
    const indent = indentationOf(line)
    if (indent <= info.indent) return null
    return indent
  }
  return null
}

/**
 * Does the class around a definition implement the wanted interface?
 */
function enclosingClassImplements(
  lines: string[],
  definitionLine: number,
  pattern: string,
): boolean {
  const index = enclosingClassLine(lines, definitionLine - 1)
  if (index < 0) return false
  const names = implementedNames(lines[index] ?? '')
  return names.some((name) => matchesImplements(pattern, name))
}

/**
 * The line of the class a definition lives in.
 *
 * @returns the 0-based index, or -1 when it is not inside a class.
 */
function enclosingClassLine(lines: string[], index: number): number {
  const definitionIndent = indentationOf(lines[index] ?? '')
  for (let scan = index - 1; scan >= 0; scan -= 1) {
    const line = lines[scan] ?? ''
    if (!line.trim()) continue
    const indent = indentationOf(line)
    if (indent >= definitionIndent) continue
    if (CLASS_RE.test(line)) return scan
    return -1
  }
  return -1
}

/**
 * Does the definition carry one of the annotations?
 *
 * The annotation sits on the definition or on the line above it.
 */
function hasAnnotationAt(lines: string[], definitionLine: number, annotations: string[]): boolean {
  const index = definitionLine - 1
  for (let scan = Math.max(0, index - 1); scan <= index; scan += 1) {
    const line = lines[scan] ?? ''
    if (annotations.some((annotation) => line.includes(annotation))) return true
  }
  return false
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
      PY_DEF_RE.exec(line) ??
      GO_FUNC_RE.exec(line) ??
      KT_FUNC_RE.exec(line) ??
      FN_RE.exec(line) ??
      METHOD_RE.exec(line)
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
