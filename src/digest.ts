/**
 * Turning analysis into something an AI can work with.
 *
 * The digest is the hand-off between the plugin and the model: it names the
 * entry, the chain and every decision point with an exact file and line, and
 * asks the questions the model has to answer. It lives in `shared/` because
 * the panel produces it and the tests check it, and it must not depend on
 * React or on the host.
 */
import type { AnalysisResult, ProductEntry } from './protocol.js'

/**
 * The digest of one analysis.
 *
 * @param analysis - the result of one analysis.
 * @param labels - the labels to write in the digest.
 */
export function buildAnalysisDigest(
  analysis: AnalysisResult,
  labels?: Partial<DigestLabels>,
): string {
  const text = { ...DEFAULT_LABELS, ...labels }
  const lines: string[] = []
  const route = analysis.route
  lines.push(`# ${text.analysisTitle}${route ? `：${route.method} ${route.path}` : ''}`)
  lines.push('')
  lines.push(`- ${text.repository}：${analysis.project.rootPath}`)
  if (route) {
    lines.push(`- ${text.entryLocation}：${route.file}:${route.line}`)
    lines.push(`- ${text.matchKind}：${analysis.match}`)
  }
  if (analysis.entry) {
    lines.push(`- ${text.entrySignature}：${analysis.entry.signature}`)
  }
  if (analysis.warnings.length > 0) {
    lines.push('')
    lines.push(`## ${text.warnings}`)
    for (const warning of analysis.warnings) lines.push(`- ${warning}`)
  }
  if (analysis.chain.length > 0) {
    lines.push('')
    lines.push(`## ${text.chain}`)
    for (const node of analysis.chain) {
      lines.push(
        `${'  '.repeat(Math.max(0, node.depth))}- ${node.symbol} — ${node.file}:${node.line}（${node.role}）`,
      )
    }
  }
  if (analysis.dependencies.length > 0) {
    lines.push('')
    lines.push(`## ${text.dependencies}`)
    for (const dependency of analysis.dependencies) lines.push(`- ${dependency}`)
  }
  if (analysis.candidates.length > 0) {
    lines.push('')
    lines.push(`## ${text.candidates}`)
    for (const candidate of analysis.candidates) {
      lines.push(`- ${candidate.file}:${candidate.line} [${candidate.kind}] \`${candidate.text}\``)
    }
  }
  if (analysis.alternatives.length > 0) {
    lines.push('')
    lines.push(`## ${text.alternatives}`)
    for (const alternative of analysis.alternatives) {
      lines.push(`- ${alternative.method} ${alternative.path} — ${alternative.file}:${alternative.line}`)
    }
  }
  lines.push('')
  lines.push(text.ask)
  lines.push(`1. ${text.askRule}`)
  lines.push(`2. ${text.askEvidence}`)
  lines.push(`3. ${text.askQuestions}`)
  return lines.join('\n')
}

/**
 * The digest of one stored profile.
 */
export function buildProfileDigest(
  profile: ProductEntry,
  labels?: Partial<DigestLabels>,
): string {
  const text = { ...DEFAULT_LABELS, ...labels }
  const lines: string[] = []
  lines.push(`# ${profile.method} ${profile.path}`)
  if (profile.title) lines.push(`- ${text.title}：${profile.title}`)
  if (profile.product) lines.push(`- ${text.product}：${profile.product}`)
  if (profile.summary) {
    lines.push('')
    lines.push(profile.summary)
  }
  if (profile.rules.length > 0) {
    lines.push('')
    lines.push(`## ${text.rules}`)
    for (const rule of profile.rules) {
      lines.push(`- [${rule.kind}] ${rule.title}：${rule.statement}`)
      for (const evidence of rule.evidence) {
        lines.push(`  - ${text.evidence}：${evidence.file}:${evidence.line}`)
      }
    }
  }
  if (profile.chain.length > 0) {
    lines.push('')
    lines.push(`## ${text.chain}`)
    for (const step of profile.chain) {
      lines.push(`- ${step.symbol} — ${step.file}:${step.line}`)
    }
  }
  return lines.join('\n')
}

/** The labels a digest is written with. */
export interface DigestLabels {
  analysisTitle: string
  repository: string
  entryLocation: string
  matchKind: string
  entrySignature: string
  warnings: string
  chain: string
  dependencies: string
  candidates: string
  alternatives: string
  rules: string
  evidence: string
  title: string
  product: string
  ask: string
  askRule: string
  askEvidence: string
  askQuestions: string
}

/** The labels used when the caller does not supply any. */
export const DEFAULT_LABELS: DigestLabels = {
  analysisTitle: '接口分析',
  repository: '仓库',
  entryLocation: '入口位置',
  matchKind: '匹配方式',
  entrySignature: '入口签名',
  warnings: '警告',
  chain: '调用链',
  dependencies: '依赖',
  candidates: '候选决策点（请阅读上下文，判断是否承载业务规则）',
  alternatives: '其他候选入口',
  rules: '业务规则',
  evidence: '证据',
  title: '名称',
  product: '所属产品',
  ask: '请逐条阅读候选决策点的上下文，输出：',
  askRule: '每条确实承载业务规则的判断，及其业务口径；',
  askEvidence: '对应的代码位置（文件:行号）；',
  askQuestions: '暂未沉淀的入口，先给出需要确认的问题。',
}
