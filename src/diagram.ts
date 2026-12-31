/**
 * The two diagrams a business chain is read with.
 *
 * A chain says: this step happens, then that one, and these two talk to each
 * other over rpc. Two pictures carry that better than a list of steps:
 *
 * - the **swimlane** puts every step in the row of whoever is answerable for
 *   it, so the order, the responsibility and the places where the code forks
 *   are one picture;
 * - the **sequence** puts every step on its own line, in time, so the way the
 *   steps talk to each other — rpc, mq, a table, and what happens when the
 *   call does not come back — is visible.
 *
 * Both are plain SVG: no script, no network, printable, and readable by
 * anything that can read SVG.
 */

import type { BusinessChain, BusinessStep } from './chain.js'
import { retryLabel } from './chain.js'

/** Escape text that is placed into the SVG document itself. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Cut a long text so it fits the box it is drawn in. */
function clip(value: string, length: number): string {
  const trimmed = value.trim()
  if (trimmed.length <= length) return trimmed
  return `${trimmed.slice(0, Math.max(1, length - 1))}…`
}

/** How a decision kind is called in the diagram. */
const BRANCH_LABELS: Record<string, string> = {
  if: 'if',
  switch: 'switch',
  case: 'case',
  catch: 'catch',
  ternary: '三元',
  loop: '循环',
}

/** The rows of the swimlane: the lanes, in the order they are first used. */
export function lanesOf(chain: BusinessChain): string[] {
  const lanes: string[] = []
  for (const step of chain.steps) {
    const lane = step.lane || '未分泳道'
    if (!lanes.includes(lane)) lanes.push(lane)
  }
  return lanes
}

/** The seam that leads into one step: what somebody wrote down comes first. */
export function seamInto(step: BusinessStep): BusinessStep['seamIn'] {
  return step.linkIn ?? step.seamIn
}

/**
 * The swimlane of one chain.
 *
 * Every lane is a row; every step is a box in the row of the lane it works
 * in; the boxes are placed left to right in the order of the chain, and an
 * arrow joins every step to the next one. A step with branches in its code
 * says so on the box, because that is where the flow forks.
 */
export function renderSwimlane(chain: BusinessChain, prefix: string): string {
  const lanes = lanesOf(chain)
  if (chain.steps.length === 0) return ''

  const laneWidth = 118
  const colWidth = 196
  const nodeWidth = 166
  const nodeHeight = 82
  const rowHeight = 112
  const top = 26
  const left = laneWidth
  const width = left + chain.steps.length * colWidth + 24
  const height = top + lanes.length * rowHeight + 26

  const laneY = (lane: string): number => top + lanes.indexOf(lane) * rowHeight
  const stepX = (index: number): number => left + index * colWidth + 14

  const parts: string[] = []
  parts.push(
    `<svg class="swimlane" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(chain.title || chain.name)} 的泳道图">`,
  )
  parts.push(
    `<defs><marker id="${escapeXml(prefix)}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--text-faint)"/></marker></defs>`,
  )

  // The lanes themselves.
  lanes.forEach((lane, index) => {
    const y = laneY(lane)
    parts.push(
      `<rect x="0" y="${y}" width="${width}" height="${rowHeight}" fill="${index % 2 === 0 ? 'var(--panel-2)' : 'var(--panel)'}"/>`,
    )
    parts.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="var(--border)" stroke-width="1"/>`)
    parts.push(
      `<text x="12" y="${y + 26}" class="swim-lane-name">${escapeXml(clip(lane, 14))}</text>`,
    )
  })
  parts.push(
    `<line x1="0" y1="${top + lanes.length * rowHeight}" x2="${width}" y2="${top + lanes.length * rowHeight}" stroke="var(--border)" stroke-width="1"/>`,
  )

  // The arrows: one from every step to the next.
  for (let index = 0; index < chain.steps.length - 1; index += 1) {
    const from = chain.steps[index]
    const to = chain.steps[index + 1]
    const x1 = stepX(index) + nodeWidth
    const y1 = laneY(from.lane) + rowHeight / 2
    const x2 = stepX(index + 1)
    const y2 = laneY(to.lane) + rowHeight / 2
    if (y1 === y2) {
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2 - 8}" y2="${y2}" stroke="var(--text-faint)" stroke-width="1.5" marker-end="url(#${escapeXml(prefix)}-arrow)"/>`,
      )
    } else {
      const mid = x1 + (x2 - x1) / 2
      parts.push(
        `<path d="M ${x1} ${y1} H ${mid} V ${y2} H ${x2 - 8}" fill="none" stroke="var(--text-faint)" stroke-width="1.5" marker-end="url(#${escapeXml(prefix)}-arrow)"/>`,
      )
    }
  }

  // The steps.
  chain.steps.forEach((step, index) => {
    const x = stepX(index)
    const y = laneY(step.lane || '未分泳道') + (rowHeight - nodeHeight) / 2
    parts.push(
      `<g class="swim-step" data-method="${escapeXml(step.method)}" data-path="${escapeXml(step.path)}">`,
    )
    parts.push(
      `<rect x="${x}" y="${y}" width="${nodeWidth}" height="${nodeHeight}" rx="9" fill="var(--panel)" stroke="var(--border)" stroke-width="1"/>`,
    )
    parts.push(
      `<text x="${x + 11}" y="${y + 19}" class="swim-step-order">${step.order}</text>`,
    )
    parts.push(
      `<text x="${x + 11}" y="${y + 36}" class="swim-step-title">${escapeXml(clip(step.title || `${step.method} ${step.path}`, 20))}</text>`,
    )
    parts.push(
      `<text x="${x + 11}" y="${y + 52}" class="swim-step-path">${escapeXml(clip(`${step.method} ${step.path}`, 24))}</text>`,
    )
    const branches = step.branches ?? []
    if (branches.length > 0) {
      const kinds = [...new Set(branches.map((branch) => BRANCH_LABELS[branch.kind] ?? branch.kind))]
      parts.push(
        `<text x="${x + 11}" y="${y + 70}" class="swim-step-branch">分支 ${branches.length} · ${escapeXml(kinds.join('/'))}</text>`,
      )
    } else if (step.rules.length > 0) {
      parts.push(
        `<text x="${x + 11}" y="${y + 70}" class="swim-step-branch">规则 ${step.rules.length}</text>`,
      )
    }
    if (step.laneSource === 'module') {
      parts.push(`<text x="${x + nodeWidth - 10}" y="${y + 19}" class="swim-step-lane">按模块</text>`)
    }
    parts.push('</g>')
  })

  parts.push('</svg>')
  return parts.join('')
}

/**
 * The sequence of one chain.
 *
 * Every lane is a participant with a life line; every step is a message from
 * the lane before it to the lane it belongs to. The label of a message says
 * how the two talk to each other — rpc, mq, a table — and what happens when
 * the call does not come back.
 */
export function renderSequence(chain: BusinessChain, prefix: string): string {
  if (chain.steps.length === 0) return ''
  const lanes = lanesOf(chain)

  const laneWidth = 176
  const headerHeight = 54
  const messageHeight = 74
  const top = 16
  const width = Math.max(360, lanes.length * laneWidth + 48)
  const height = top + headerHeight + Math.max(1, chain.steps.length - 1) * messageHeight + 40

  const laneX = (lane: string): number => 24 + lanes.indexOf(lane) * laneWidth + laneWidth / 2

  const parts: string[] = []
  parts.push(
    `<svg class="sequence" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(chain.title || chain.name)} 的交互时序图">`,
  )
  parts.push(
    `<defs><marker id="${escapeXml(prefix)}-seq" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="var(--text-faint)"/></marker></defs>`,
  )

  // The participants.
  lanes.forEach((lane) => {
    const x = laneX(lane)
    parts.push(
      `<rect x="${x - laneWidth / 2 + 12}" y="${top}" width="${laneWidth - 24}" height="34" rx="8" fill="var(--panel-2)" stroke="var(--border)"/>`,
    )
    parts.push(
      `<text x="${x}" y="${top + 22}" text-anchor="middle" class="seq-participant">${escapeXml(clip(lane, 18))}</text>`,
    )
    parts.push(
      `<line x1="${x}" y1="${top + 34}" x2="${x}" y2="${height - 26}" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4"/>`,
    )
  })

  // The messages.
  for (let index = 1; index < chain.steps.length; index += 1) {
    const from = chain.steps[index - 1]
    const to = chain.steps[index]
    const seam = seamInto(to)
    const x1 = laneX(from.lane || '未分泳道')
    const x2 = laneX(to.lane || '未分泳道')
    const y = top + headerHeight + (index - 1) * messageHeight
    const label = clip(to.title || `${to.method} ${to.path}`, 22)
    if (x1 === x2) {
      parts.push(
        `<path d="M ${x1} ${y - 22} h 34 v 22 h -34" fill="none" stroke="var(--text-faint)" stroke-width="1.4" marker-end="url(#${escapeXml(prefix)}-seq)"/>`,
      )
      parts.push(
        `<text x="${x1 + 42}" y="${y - 8}" class="seq-label">${escapeXml(label)}</text>`,
      )
    } else {
      const left = Math.min(x1, x2)
      const right = Math.max(x1, x2)
      parts.push(
        `<line x1="${left + 4}" y1="${y}" x2="${right - 6}" y2="${y}" stroke="var(--text-faint)" stroke-width="1.4" marker-end="url(#${escapeXml(prefix)}-seq)"/>`,
      )
      parts.push(
        `<text x="${(left + right) / 2}" y="${y - 8}" text-anchor="middle" class="seq-label">${escapeXml(label)}</text>`,
      )
    }
    // How the two talk to each other, and what happens when it does not work.
    const notes: string[] = []
    if (seam?.channel) notes.push(seam.channel)
    if (seam?.via) notes.push(`via ${seam.via}`)
    if (seam?.retry) notes.push(retryLabel(seam.retry))
    if (notes.length > 0) {
      parts.push(
        `<text x="${(x1 + x2) / 2}" y="${y + 14}" text-anchor="middle" class="seq-note">${escapeXml(clip(notes.join(' · '), 72))}</text>`,
      )
    }
  }

  parts.push('</svg>')
  return parts.join('')
}
