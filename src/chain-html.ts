/**
 * The chain axis: the business chains of a project, one card each.
 *
 * The graph view answers "what is connected to what". The chain view answers
 * "what is one thing": the entries of a business chain in the order the seams
 * give, the seam that joins two steps, the rules that were written down, and
 * the places where nothing is known yet.
 *
 * One chain is read in three ways, and the reader picks:
 *
 * - the **swimlane** shows the order, the responsibility and the branches;
 * - the **sequence** shows how the steps talk to each other — rpc, mq, and
 *   what happens when the call does not come back;
 * - the **steps and rules** shows what is written down about every step.
 *
 * Every chain is a card that can be folded away: a project with thirty chains
 * is a wall otherwise.
 *
 * The result is plain HTML — no script of its own, no network — so it can be
 * printed, archived, or read by anything that can read HTML.
 */

import type { BusinessChain, ChainEntry, SeamCandidate } from './chain.js'
import { SEAM_CANDIDATE_LABELS, retryLabel } from './chain.js'
import { renderSequence, renderSwimlane } from './diagram.js'
import type { ChainLinkProposal } from './protocol.js'

/** Everything the chain axis needs. */
export interface ChainView {
  /** The chains of the project. */
  chains: BusinessChain[]
  /** The entries that belong to no chain yet. */
  unchained: ChainEntry[]
  /** The pairs that look like one chain but are not joined yet. */
  candidates: SeamCandidate[]
  /** The connection requests that wait for a decision. */
  proposals?: ChainLinkProposal[]
}

/** Escape text that is placed into the HTML document itself. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Escape text, or say nothing when there is nothing to say. */
function text(value: string | undefined | null): string {
  if (!value) return ''
  return escapeHtml(value)
}

/** How a seam kind is called in the view. */
const SEAM_LABELS: Record<string, string> = {
  code: '代码',
  link: '连接',
}

/** How a candidate kind is called in the view. */
const CANDIDATE_LABELS: Record<string, string> = SEAM_CANDIDATE_LABELS

/** How a proposal status is called in the view. */
const PROPOSAL_LABELS: Record<string, string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已否决',
}

/** The name of a step: the title when there is one, the route otherwise. */
function stepName(step: { title: string; method: string; path: string }): string {
  return step.title || `${step.method} ${step.path}`
}

/** The lane of a step; an old graph may not have one. */
function laneOf(step: BusinessChain['steps'][number]): string {
  return step.lane || '未分泳道'
}

/** The branches of a step; an old graph may not have them. */
function branchesOf(step: BusinessChain['steps'][number]): BusinessChain['steps'][number]['branches'] {
  return step.branches ?? []
}

/** Render one step of a chain, with the seam that leads into the next one. */
function renderStep(chain: BusinessChain, index: number): string {
  const step = chain.steps[index]
  const next = chain.steps[index + 1]
  const lines: string[] = []
  lines.push(`<li class="chain-step">`)
  lines.push(
    `<div class="step-head"><span class="http method-${escapeHtml(step.method.toLowerCase())}">${text(step.method)}</span>` +
      `<code class="step-path">${text(step.path)}</code>` +
      (step.title ? `<span class="step-name">${text(step.title)}</span>` : '') +
      `<span class="step-lane">${text(laneOf(step))}${step.laneSource === 'module' ? '（按模块）' : ''}</span>` +
      `</div>`,
  )
  if (step.summary) lines.push(`<p class="step-summary">${text(step.summary)}</p>`)
  if (step.rules.length > 0) {
    lines.push('<ul class="step-rules">')
    for (const rule of step.rules) {
      const evidence = rule.evidence[0]
      const where = evidence ? ` <span class="rule-site">${text(evidence.file)}:${evidence.line}</span>` : ''
      lines.push(`<li><span class="rule-title">${text(rule.title)}</span>${where}<span class="rule-text">${text(rule.statement)}</span></li>`)
    }
    lines.push('</ul>')
  }
  const branches = branchesOf(step)
  if (branches.length > 0) {
    lines.push('<ul class="step-branches">')
    for (const branch of branches.slice(0, 8)) {
      lines.push(
        `<li><code class="branch-site">${text(branch.file)}:${branch.line}</code>` +
          `<span class="branch-kind">${text(branch.kind)}</span>` +
          `<span class="branch-text">${text(branch.condition || branch.text)}</span></li>`,
      )
    }
    if (branches.length > 8) {
      lines.push(`<li class="chain-more">…还有 ${branches.length - 8} 个分支点</li>`)
    }
    lines.push('</ul>')
  }
  if (step.chain.length > 0) {
    const shown = step.chain.slice(0, 6)
    const rest = step.chain.length - shown.length
    const nodes = shown
      .map(
        (node) =>
          `<code>${text(node.symbol)}</code><span class="chain-node-site">${text(node.file)}:${node.line}</span>`,
      )
      .join(' → ')
    lines.push(
      `<p class="step-code"><span class="step-code-label">代码</span>${nodes}${rest > 0 ? ` <span class="chain-more">…还有 ${rest} 个</span>` : ''}</p>`,
    )
  }
  for (const gap of step.gaps) {
    lines.push(`<p class="step-gap">${text(gap.message)}</p>`)
  }
  if (next) {
    // What somebody wrote down comes first: it is the relation, the code
    // seam is only the trace of it.
    const seam = next.linkIn ?? next.seamIn
    if (seam) {
      const kind = SEAM_LABELS[seam.kind] ?? seam.kind
      const site = seam.site ? `<span class="seam-site">${text(seam.site.file)}:${seam.site.line}</span>` : ''
      const via = seam.via ? `<span class="seam-via">via ${text(seam.via)}</span>` : ''
      const channel = seam.channel ? `<span class="seam-via">${text(seam.channel)}</span>` : ''
      const retry = seam.retry ? `<span class="seam-via">${text(retryLabel(seam.retry))}</span>` : ''
      lines.push(
        `<div class="seam seam-${escapeHtml(seam.kind)}"><span class="seam-kind">${text(kind)}</span>${site}${via}${channel}${retry}` +
          `<span class="seam-status">${text(seam.status)}</span>` +
          `<p class="seam-detail">${text(seam.detail)}</p></div>`,
      )
    } else if (chain.composed) {
      // The order of this chain was written down; the handover between two
      // neighbouring steps was not. The page offers the one door that writes
      // it down.
      lines.push(
        `<div class="seam seam-none seam-write"` +
          ` data-chain="${text(chain.name)}"` +
          ` data-from-method="${text(chain.steps[index].method)}"` +
          ` data-from-path="${text(chain.steps[index].path)}"` +
          ` data-to-method="${text(next.method)}"` +
          ` data-to-path="${text(next.path)}">` +
          '<span class="seam-kind">还没写为什么</span>' +
          '<p class="seam-detail">这两步挨着，顺序是写定的；但还没写这一步把什么交给了下一步。</p>' +
          '<div class="seam-write-row">' +
          '<input class="seam-reason" type="text" placeholder="这一步把什么交给了下一步？">' +
          '<input class="seam-via" type="text" placeholder="via 表 / 文件 / 主题（可不填）">' +
          '<input class="seam-channel" type="text" placeholder="rpc / mq / http（可不填）">' +
          '<input class="seam-retry" type="text" placeholder="重试策略（可不填）">' +
          '<button class="seam-write-btn" type="button">记下</button>' +
          '</div>' +
          '<span class="seam-msg" role="status"></span>' +
          '</div>',
      )
    } else {
      lines.push('<div class="seam seam-none"><span class="seam-kind">没有缝</span><p class="seam-detail">这两个接口之间还没有记下关系。</p></div>')
    }
  }
  lines.push('</li>')
  return lines.join('')
}

/**
 * Render the form that asks for two chains to be joined.
 *
 * The page never joins anything by itself: the button asks for a connection,
 * and the connection waits for a decision.
 */
function renderConnect(chain: BusinessChain, others: BusinessChain[]): string {
  if (others.length === 0) return ''
  const options = others
    .map(
      (other) =>
        `<option value="${text(other.name)}">${text(other.name)}</option>`,
    )
    .join('')
  return (
    '<div class="chain-connect" data-chain="' +
    text(chain.name) +
    '">' +
    '<label class="chain-connect-label">连接到</label>' +
    `<select class="chain-select"><option value="">选择另一条业务链…</option>${options}</select>` +
    '<input class="chain-connect-reason" type="text" placeholder="为什么是一条链？（可不填）">' +
    '<input class="chain-connect-channel" type="text" placeholder="rpc / mq（可不填）">' +
    '<button class="chain-connect-btn" type="button">连接</button>' +
    '<span class="chain-msg" role="status"></span>' +
    '</div>'
  )
}

/**
 * Render one chain as a card with the three ways of reading it.
 *
 * The card is a `details` element: a project with many chains would be a wall
 * otherwise, and the reader decides which ones to open.
 */
function renderChain(chain: BusinessChain, others: BusinessChain[], index: number): string {
  const lines: string[] = []
  const steps = chain.steps.length
  const seams = chain.seams.length
  const lanes = [...new Set(chain.steps.map((step) => laneOf(step)))]
  const rules = chain.steps.reduce((total, step) => total + step.rules.length, 0)
  const branches = chain.steps.reduce((total, step) => total + branchesOf(step).length, 0)
  const id = `chain-${index}`

  lines.push('<details class="chain-card" id="' + id + '">')
  lines.push(
    `<summary class="chain-head"><h2>${text(chain.title || chain.name)}</h2>` +
      `<span class="chain-meta">${steps} 步 · ${lanes.length} 泳道 · ${seams} 缝 · ${rules} 规则${branches > 0 ? ` · ${branches} 分支` : ''}${
        chain.composed ? ' · 顺序已写定' : ''
      }</span></summary>`,
  )
  if (chain.summary) lines.push(`<p class="chain-desc">${text(chain.summary)}</p>`)
  lines.push(renderConnect(chain, others))

  // The three ways of reading the chain. The radio buttons switch between the
  // panels without a line of script: the panel is shown when the radio of its
  // own name is checked.
  lines.push(
    '<div class="chain-views">' +
      `<input class="chain-tab-input tab-swim" type="radio" name="${id}-view" id="${id}-swim" checked>` +
      `<input class="chain-tab-input tab-seq" type="radio" name="${id}-view" id="${id}-seq">` +
      `<input class="chain-tab-input tab-rules" type="radio" name="${id}-view" id="${id}-rules">` +
      '<div class="chain-tab-labels">' +
      `<label for="${id}-swim">泳道流程图</label>` +
      `<label for="${id}-seq">交互时序图</label>` +
      `<label for="${id}-rules">步骤与规则</label>` +
      '</div>',
  )

  // The swimlane: order, responsibility, branches.
  const swim = renderSwimlane(chain, `${id}-swim`)
  lines.push(
    `<div class="chain-tab-panel tab-panel-swim">${swim || '<p class="chain-empty">这条链还没有步骤。</p>'}</div>`,
  )
  if (lanes.length > 1) {
    lines.push(
      `<p class="chain-lanes">${lanes
        .map((lane) => `<span class="chain-lane-chip">${text(lane)}</span>`)
        .join('')}</p>`,
    )
  }

  // The sequence: how the steps talk to each other.
  const sequence = renderSequence(chain, `${id}-seq`)
  lines.push(
    `<div class="chain-tab-panel tab-panel-seq">${sequence || '<p class="chain-empty">这条链还没有步骤。</p>'}</div>`,
  )

  // The steps and the rules: everything that is written down.
  lines.push('<div class="chain-tab-panel tab-panel-rules"><ol class="chain-steps">')
  for (let index2 = 0; index2 < steps; index2 += 1) {
    lines.push(renderStep(chain, index2))
  }
  lines.push('</ol></div>')
  lines.push('</div>')
  for (const gap of chain.gaps) {
    lines.push(`<p class="chain-gap">${text(gap.message)}</p>`)
  }
  lines.push('</details>')
  return lines.join('')
}

/** Render the pairs that look like one chain but are not joined yet. */
function renderCandidates(candidates: SeamCandidate[]): string {
  const lines: string[] = []
  lines.push('<section class="chain-candidates">')
  lines.push('<h2>还没接上的接口对</h2>')
  lines.push(
    '<p class="chain-hint">这些接口在代码上挨着，或者碰同一份数据，但还没有被记成一条链。读一遍它们之间的代码，就能判断是不是一件事的两半。</p>',
  )
  if (candidates.length === 0) {
    lines.push('<p class="chain-empty">没有待确认的接口对。</p>')
  } else {
    lines.push('<ol class="candidate-list">')
    for (const candidate of candidates) {
      const label = CANDIDATE_LABELS[candidate.kind] ?? candidate.kind
      const site = candidate.site
        ? `<span class="cand-site">${text(candidate.site.file)}:${candidate.site.line}</span>`
        : ''
      lines.push(
        `<li class="candidate candidate-${escapeHtml(candidate.kind)}">` +
          `<div class="cand-head"><span class="cand-kind">${text(label)}</span>` +
          `<code>${text(candidate.from.method)} ${text(candidate.from.path)}</code>` +
          `<span class="cand-arrow">↔</span>` +
          `<code>${text(candidate.to.method)} ${text(candidate.to.path)}</code>${site}</div>` +
          `<p class="cand-reason">${text(candidate.reason)}</p>` +
          `<p class="cand-action">${text(candidate.action)}</p>` +
          '</li>',
      )
    }
    lines.push('</ol>')
  }
  lines.push('</section>')
  return lines.join('')
}

/**
 * Render the connection requests that wait for a decision.
 *
 * The list is the agenda of the approval: every row says what is asked for,
 * and the command that decides it.
 */
function renderProposals(proposals: ChainLinkProposal[]): string {
  const lines: string[] = []
  lines.push('<section class="chain-proposals">')
  lines.push('<h2>连接审批</h2>')
  if (proposals.length === 0) {
    lines.push('<p class="chain-empty">没有待审批的连接。</p>')
  } else {
    lines.push(
      '<p class="chain-hint">连接请求要有人点头才算数。命令行里可以一条条批，也可以一次批完：<code>business-graph approve --all</code>。</p>',
    )
    lines.push('<ol class="proposal-list">')
    for (const proposal of proposals) {
      const label = PROPOSAL_LABELS[proposal.status] ?? proposal.status
      const from = proposal.from.product || proposal.from.path
      const to = proposal.to.product || proposal.to.path
      const command =
        proposal.status === 'pending'
          ? `business-graph approve ${proposal.id}   # 或者 business-graph reject ${proposal.id}`
          : ''
      lines.push(
        `<li class="proposal proposal-${escapeHtml(proposal.status)}">` +
          `<div class="prop-head"><span class="prop-id">${text(proposal.id)}</span>` +
          `<span class="prop-status">${text(label)}</span></div>` +
          `<p class="prop-arrow"><b>${text(from)}</b> <code>${text(proposal.from.method)} ${text(proposal.from.path)}</code>` +
          ` <span class="prop-to">→</span> <b>${text(to)}</b> <code>${text(proposal.to.method)} ${text(proposal.to.path)}</code></p>` +
          (proposal.reason ? `<p class="prop-reason">${text(proposal.reason)}</p>` : '') +
          (proposal.via ? `<p class="prop-via">via ${text(proposal.via)}</p>` : '') +
          (proposal.channel ? `<p class="prop-via">${text(proposal.channel)}</p>` : '') +
          (proposal.retry ? `<p class="prop-via">${text(retryLabel(proposal.retry))}</p>` : '') +
          (command ? `<p class="prop-action"><code>${text(command)}</code></p>` : '') +
          '</li>',
      )
    }
    lines.push('</ol>')
  }
  lines.push('</section>')
  return lines.join('')
}

/**
 * Render the chain axis of a project.
 *
 * The chain axis is the second view of the same page: the graph shows the
 * nodes, the axis shows the flows.
 */
export function renderChainViewHtml(view: ChainView): string {
  const chains = view.chains ?? []
  const unchained = view.unchained ?? []
  const candidates = view.candidates ?? []
  const proposals = view.proposals ?? []
  const stepCount = chains.reduce((total, chain) => total + chain.steps.length, 0)
  const seamCount = chains.reduce((total, chain) => total + chain.seams.length, 0)

  const lines: string[] = []
  lines.push('<div class="chain-summary">')
  lines.push(`<span class="chain-stat"><b>${chains.length}</b> 条业务链</span>`)
  lines.push(`<span class="chain-stat"><b>${stepCount}</b> 个接口在链上</span>`)
  lines.push(`<span class="chain-stat"><b>${seamCount}</b> 处缝</span>`)
  lines.push(`<span class="chain-stat"><b>${unchained.length}</b> 个接口还没归链</span>`)
  lines.push(`<span class="chain-stat"><b>${candidates.length}</b> 对接口还没接上</span>`)
  lines.push(`<span class="chain-stat"><b>${proposals.filter((p) => p.status === 'pending').length}</b> 个连接待审批</span>`)
  lines.push(
    '<span class="chain-fold"><button type="button" class="chain-fold-btn" data-chain-fold="open">全部展开</button>' +
      '<button type="button" class="chain-fold-btn" data-chain-fold="close">全部收起</button></span>',
  )
  lines.push('</div>')

  if (chains.length === 0) {
    lines.push(
      '<p class="chain-empty">还没有业务链。给入口填上 product（业务名），同名的入口就会排成一条链。<br>' +
        '<code>business-graph analyze GET /api/alerts --product 监控规则 --title "读取监控规则"</code></p>',
    )
  }
  chains.forEach((chain, index) => {
    const others = chains.filter((other) => other.name !== chain.name)
    lines.push(renderChain(chain, others, index))
  })

  if (unchained.length > 0) {
    const items = unchained
      .map((entry) => `<code>${text(entry.method)} ${text(entry.path)}</code>`)
      .join('、')
    lines.push(`<p class="chain-unchained">还没归入任何业务链的接口：${items}</p>`)
  }

  lines.push(renderCandidates(candidates))
  lines.push(renderProposals(proposals))
  return lines.join('\n')
}
