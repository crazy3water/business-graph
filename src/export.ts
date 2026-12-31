/**
 * The export layer: turning the graph and the path traces into files.
 *
 * The graph is only useful when it can be looked at, so this module writes
 * it out in three shapes: `index.html`, one standalone page that opens from
 * disk with `file://`; `graph.json`, the document itself, for other tools;
 * and `paths.md` / `paths.ndjson`, the change-impact report, once for a human
 * and once for a program.
 *
 * Nothing here throws for a file it cannot write: a report that is missing
 * one file is still worth reading, so the failure is recorded as a warning
 * and the rest of the export carries on.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { renderGraphHtml } from './html.js'
import type { ChainView } from './chain-html.js'
import { renderWiringHtml } from './wiring-html.js'
import type { GraphDocument } from './model.js'
import type { RuleKind } from './protocol.js'
import type { EntryImpact, PathsResult } from './query.js'

/** One written file. */
export interface ExportFile {
  /** Absolute path of the file. */
  path: string
  /** What kind of file it is. */
  kind: 'graph' | 'html' | 'markdown' | 'ndjson'
  /** How many bytes were written. */
  bytes: number
}

/** Options shared by the exporters. */
export interface ExportOptions {
  /** Directory the files are written into. It is created when missing. */
  outDir: string
  /** Write `index.html`. Defaults to true. */
  html?: boolean
  /** Write `graph.json`. Defaults to true. */
  json?: boolean
  /** Write `paths.md`. Defaults to true, but only when paths are given. */
  markdown?: boolean
  /** Write `paths.ndjson`. Defaults to true, but only when paths are given. */
  ndjson?: boolean
  /** Title used in the HTML page and the markdown heading. */
  title?: string
  /** The business chains of the project; the HTML page gains the chain axis. */
  chains?: ChainView
  /** Write `wiring.html`, the page that joins the chains by hand. Defaults to true. */
  wiring?: boolean
}

/** What an export produced. */
export interface ExportResult {
  /** The directory the files went into. */
  outDir: string
  /** The files that were written. */
  files: ExportFile[]
  /** Anything that went wrong. */
  warnings: string[]
}

/** The title used when the caller does not give one. */
const DEFAULT_TITLE = '业务图谱 · Business Graph'

/** The names of the files that are written. */
const HTML_FILE = 'index.html'
const WIRING_FILE = 'wiring.html'
const JSON_FILE = 'graph.json'
const MARKDOWN_FILE = 'paths.md'
const NDJSON_FILE = 'paths.ndjson'

/** How a rule kind is called in the report. */
const RULE_KIND_LABELS: Record<RuleKind, string> = {
  validation: '校验',
  permission: '权限',
  caliber: '口径',
  degrade: '降级',
  data: '数据',
  business: '业务',
  other: '其他',
}

/**
 * Write the graph: `index.html` and `graph.json`.
 *
 * The HTML page is the human view, the JSON file is the machine view; both
 * come from the same document, so they never disagree.
 */
export function exportGraph(
  graph: GraphDocument,
  options: ExportOptions,
): ExportResult {
  const warnings: string[] = []
  const outDir = resolve(options.outDir)
  ensureDir(outDir, warnings)
  const files: ExportFile[] = []

  if (options.html !== false) {
    try {
      const html = renderGraphHtml(graph, {
        title: options.title ?? DEFAULT_TITLE,
        subtitle: `${graph.project.name} · ${graph.generatedAt}`,
        projectLabel: graph.project.name,
        chains: options.chains,
        // The wiring desk sits next to the graph in the exported folder; the
        // link only shows up when the desk is written as well.
        ...(options.chains && options.wiring !== false ? { wiringUrl: WIRING_FILE } : {}),
      })
      const file = writeFile(outDir, HTML_FILE, 'html', html, warnings)
      if (file) files.push(file)
    } catch (error) {
      warnings.push(`could not render ${HTML_FILE}: ${message(error)}`)
    }
  }

  if (options.json !== false) {
    const json = `${JSON.stringify(graph, null, 2)}\n`
    const file = writeFile(outDir, JSON_FILE, 'graph', json, warnings)
    if (file) files.push(file)
  }

  // The wiring desk: the page a person uses to join the chains by hand. It
  // carries its own copy of the chains, so it opens from disk; the buttons
  // fall back to the command line when there is no server to talk to.
  if (options.chains && options.wiring !== false) {
    try {
      const html = renderWiringHtml(
        {
          chains: options.chains.chains,
          unchained: options.chains.unchained,
          proposals: options.chains.proposals ?? [],
        },
        { title: options.title ? `${options.title} · 连线台` : undefined },
      )
      const file = writeFile(outDir, WIRING_FILE, 'html', html, warnings)
      if (file) files.push(file)
    } catch (error) {
      warnings.push(`could not render ${WIRING_FILE}: ${message(error)}`)
    }
  }

  return { outDir, files, warnings }
}

/**
 * Write the change-impact report: `paths.md` and `paths.ndjson`.
 *
 * The markdown is the page a person reads in a review; the ndjson is the
 * same content one entry per line, so a tool can consume it without parsing
 * the whole file.
 */
export function exportPaths(
  paths: PathsResult[],
  options: ExportOptions,
): ExportResult {
  const warnings: string[] = []
  const outDir = resolve(options.outDir)
  ensureDir(outDir, warnings)
  const files: ExportFile[] = []

  if (paths.length === 0) {
    warnings.push('there are no paths to export, so no report was written.')
    return { outDir, files, warnings }
  }

  if (options.markdown !== false) {
    const markdown = renderPathsMarkdown(paths, options)
    const file = writeFile(outDir, MARKDOWN_FILE, 'markdown', markdown, warnings)
    if (file) files.push(file)
  }

  if (options.ndjson !== false) {
    const ndjson = renderPathsNdjson(paths)
    const file = writeFile(outDir, NDJSON_FILE, 'ndjson', ndjson, warnings)
    if (file) files.push(file)
  }

  return { outDir, files, warnings }
}

/* ------------------------------------------------------------------ */
/* the markdown report                                                 */
/* ------------------------------------------------------------------ */

/**
 * Render the change-impact report.
 */
function renderPathsMarkdown(
  paths: PathsResult[],
  options: ExportOptions,
): string {
  const lines: string[] = [`# ${inline(options.title ?? DEFAULT_TITLE)} · 变更影响报告`]
  lines.push('')
  lines.push(`> 生成时间：${new Date().toISOString()} · 项目：${inline(projectNameOf(paths))}`)
  lines.push('')

  for (const result of paths) {
    if (result.entries.length === 0) {
      lines.push(`## ${inline(result.term)}`, '', '_无_', '')
    } else {
      for (const entry of result.entries) {
        lines.push(...renderEntrySection(result.term, entry))
      }
    }
    if (result.warnings.length > 0) {
      lines.push(...renderSection('警告', result.warnings.length, result.warnings.map((warning) => `- ${inline(warning)}`)))
    }
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

/**
 * Render one entry of one path.
 */
function renderEntrySection(term: string, entry: EntryImpact): string[] {
  const effort = entry.effort
  const lines: string[] = [`## ${inline(term)} · ${entry.method} ${entry.path}`]
  lines.push('')
  lines.push(`- 入口：\`${entry.method} ${entry.path}\` — ${inline(entry.title)}`)
  lines.push(
    `- 工作量：**${effort.level}**（文件 ${effort.files} · 符号 ${effort.symbols} · 未沉淀决策 ${effort.uncoveredDecisions} · 已知规则 ${effort.knownRules}）`,
  )
  lines.push('')
  lines.push(...renderRulesSection(entry))
  lines.push(...renderDecisionSection(entry))
  lines.push(...renderChainSection(entry))
  lines.push(...renderGapsSection(entry))
  return lines
}

/**
 * The rules that live in the code of the path.
 */
function renderRulesSection(entry: EntryImpact): string[] {
  const rules = entry.affectedRules
  const rows = rules.map((rule) => {
    const statement = truncate(collapse(rule.statement), 120)
    const evidence =
      rule.evidence.length > 0
        ? rule.evidence.map((point) => `\`${inline(point.file)}:${point.line}\``).join('、')
        : '—'
    return `| ${cell(rule.title)} | ${RULE_KIND_LABELS[rule.kind]} | ${cell(statement)} | ${evidence} | ${rule.inPath ? '是' : '否'} |`
  })
  if (rules.length > 0) rows.unshift('| 规则 | 类型 | 说明 | 代码位置 | 在路径内 |', '| --- | --- | --- | --- | --- |')
  return renderSection('已沉淀规则', rules.length, rows)
}

/**
 * The places where the code decides something.
 */
function renderDecisionSection(entry: EntryImpact): string[] {
  const points = entry.decisionPoints
  const rows = points.map((point) => {
    const covered = point.coveredBy ? `已有：${cell(point.coveredBy.title)}` : '**未沉淀**'
    const condition = point.condition || point.text || '—'
    return `| \`${inline(point.file)}:${point.line}\` | ${cell(point.kind)} | ${cell(condition)} | ${covered} |`
  })
  if (points.length > 0) rows.unshift('| 位置 | 类型 | 条件 | 是否已有规则 |', '| --- | --- | --- | --- |')
  return renderSection('待确认决策点', points.length, rows)
}

/**
 * The call chain from the entry.
 */
function renderChainSection(entry: EntryImpact): string[] {
  const chain = entry.chain
  const rows = chain.map(
    (step, index) =>
      `${index + 1}. \`${inline(step.symbol)}\` — \`${inline(step.file)}:${step.line}\`（${step.role}）`,
  )
  return renderSection('调用链', chain.length, rows)
}

/**
 * What the graph does not know yet.
 */
function renderGapsSection(entry: EntryImpact): string[] {
  const gaps = entry.gaps
  const rows = gaps.map(
    (gap) => `- **[${gap.kind}]** ${inline(gap.message)} → ${inline(gap.action)}`,
  )
  return renderSection('知识缺口', gaps.length, rows)
}

/**
 * One `###` section of the report, or `_无_` when it holds nothing.
 */
function renderSection(title: string, count: number, rows: string[]): string[] {
  const lines: string[] = [`### ${title}（${count}）`, '']
  if (count === 0) {
    lines.push('_无_', '')
    return lines
  }
  lines.push(...rows, '')
  return lines
}

/* ------------------------------------------------------------------ */
/* the ndjson report                                                  */
/* ------------------------------------------------------------------ */

/**
 * Render one JSON object per entry, one per line.
 */
function renderPathsNdjson(paths: PathsResult[]): string {
  const lines: string[] = []
  for (const result of paths) {
    for (const entry of result.entries) {
      lines.push(JSON.stringify({ term: result.term, ...entry }))
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/**
 * The project the paths belong to.
 *
 * A path result carries the project id of the entry it found, but not the
 * name of the project, so the id is the most precise thing available here.
 */
function projectNameOf(paths: PathsResult[]): string {
  for (const result of paths) {
    for (const match of result.matches) {
      const projectId = match.entry?.projectId?.trim()
      if (projectId) return projectId
    }
  }
  return '未知项目'
}

/** Make sure the output directory exists. */
function ensureDir(outDir: string, warnings: string[]): void {
  try {
    mkdirSync(outDir, { recursive: true })
  } catch (error) {
    warnings.push(`could not create ${outDir}: ${message(error)}`)
  }
}

/** Write one file, and report it — or record why it could not be written. */
function writeFile(
  outDir: string,
  name: string,
  kind: ExportFile['kind'],
  content: string,
  warnings: string[],
): ExportFile | null {
  const target = join(outDir, name)
  try {
    writeFileSync(target, content, 'utf8')
    return { path: target, kind, bytes: Buffer.byteLength(content, 'utf8') }
  } catch (error) {
    warnings.push(`could not write ${target}: ${message(error)}`)
    return null
  }
}

/** The message of a thrown value. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Put a text on one line, so that it cannot break the table it sits in. */
function collapse(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim()
}

/** Escape a text that is written into the document as plain text. */
function inline(text: string): string {
  return collapse(text).replace(/`/g, "'")
}

/** Escape a text that is written into a table cell. */
function cell(text: string): string {
  return inline(text).replace(/\|/g, '\\|')
}

/** Shorten a text that is too long for one line. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max).trimEnd()}…`
}
