/**
 * Render a graph document as one standalone HTML page.
 *
 * The page is written for a human who opens it from disk: no network, no
 * fonts, no scripts from anywhere else. Styles, behaviour and the graph
 * itself are inlined, so the file works on a plane, in a meeting room, in a
 * document that has to be archived.
 *
 * Everything the customer supplies (labels, ids, file paths) is untrusted
 * text: it reaches the page through `textContent` or through the JSON block,
 * never through `innerHTML`.
 */

import type { GraphDocument } from './model.js'
import { renderChainViewHtml, type ChainView } from './chain-html.js'

export interface HtmlOptions {
  /** Page title. Defaults to "业务图谱 · Business Graph". */
  title?: string
  /** Optional subtitle line under the title. */
  subtitle?: string
  /** Optional label for the project, shown next to the title. */
  projectLabel?: string
  /** The business chains of the project; when given, the page gains the chain axis. */
  chains?: ChainView
  /**
   * Where the wiring desk lives. The exported page has no desk, so this is
   * left out there; the served page points at it.
   */
  wiringUrl?: string
}

const DEFAULT_TITLE = '业务图谱 · Business Graph'

/** Escape text that is placed into the HTML document itself. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Make a JSON string safe to embed in a `<script>` block.
 *
 * The only sequence that could end the block is `</script`, so every `<`
 * becomes `<`. A JSON parser reads that back as the same character.
 */
function escapeForScript(json: string): string {
  return json.replace(/</g, '\\u003c')
}

/** `JSON.stringify` that never throws and never returns a non-string. */
function safeStringify(value: unknown): string {
  try {
    const json = JSON.stringify(value)
    return typeof json === 'string' ? json : '{}'
  } catch {
    return '{}'
  }
}

/** A graph with nothing in it, used when the caller passes something odd. */
function emptyGraph(): GraphDocument {
  return {
    version: 0,
    generatedAt: '',
    project: { id: '', name: '', rootPath: '' },
    nodes: [],
    edges: [],
    stats: { nodes: 0, edges: 0, confirmed: 0, candidate: 0, capabilities: 0 },
  }
}

const STYLE = String.raw`
:root {
  color-scheme: light dark;
  --font: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --bg: #f5f7f9; --panel: #fff; --panel-2: #f7f9fb; --border: #e1e5ea;
  --text: #1c2430; --text-dim: #5a6472; --text-faint: #8b94a1;
  --accent: #2f6feb; --accent-soft: rgba(47, 111, 235, .10);
  --shadow: 0 1px 2px rgba(16, 24, 40, .06), 0 10px 28px rgba(16, 24, 40, .08);
  --k-entry: #2f6feb; --k-capability: #7a5bd0; --k-rule: #c2571b; --k-decision: #b23a6b;
  --k-symbol: #2f8f6f; --k-resource: #5a6b7d; --k-other: #7a8593; --edge: #a9b3c0;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #11141a; --panel: #181c23; --panel-2: #1e232b; --border: #2a313b;
    --text: #e4e9f0; --text-dim: #a2acba; --text-faint: #79838f;
    --accent: #6fa1ff; --accent-soft: rgba(111, 161, 255, .16);
    --shadow: 0 1px 2px rgba(0, 0, 0, .45), 0 12px 32px rgba(0, 0, 0, .35);
    --k-entry: #6fa1ff; --k-capability: #a98cf0; --k-rule: #e0965a; --k-decision: #e07bab;
    --k-symbol: #5fc7a3; --k-resource: #93a1b3; --k-other: #8d97a4; --edge: #46516a;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; }
body { margin: 0; font: 13px/1.55 var(--font); background: var(--bg); color: var(--text); -webkit-font-smoothing: antialiased; }
.app { display: flex; flex-direction: column; height: 100vh; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 11px 18px; background: var(--panel); border-bottom: 1px solid var(--border); }
.brand { display: flex; align-items: center; gap: 11px; min-width: 0; }
.logo { width: 26px; height: 26px; border-radius: 8px; flex: none; background: linear-gradient(140deg, var(--k-entry), var(--k-capability)); }
.titles { min-width: 0; }
.titles h1 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: .2px; }
.subtitle { margin: 1px 0 0; font-size: 12px; color: var(--text-dim); }
.topmeta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-dim); }
.project { padding: 3px 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel-2); }
.stats { white-space: nowrap; font-variant-numeric: tabular-nums; }
.body { flex: 1; display: grid; grid-template-columns: 290px 1fr; min-height: 0; }
.sidebar { background: var(--panel); border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
.side-section { padding: 12px 14px; border-bottom: 1px solid var(--border); }
.side-section.grow { flex: 1; min-height: 0; display: flex; flex-direction: column; border-bottom: none; }
.side-title { margin: 0 0 8px; font-size: 11px; font-weight: 600; letter-spacing: .08em; color: var(--text-faint); text-transform: uppercase; }
.count { font-weight: 400; color: var(--text-faint); }
.search input { width: 100%; padding: 7px 10px; border-radius: 8px; font: inherit; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); }
.search input:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
.filters { display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
.check { display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
.check-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.check-count { color: var(--text-faint); font-variant-numeric: tabular-nums; }
.swatch { width: 10px; height: 10px; border-radius: 50%; flex: none; background: var(--kind-color, var(--k-other)); }
.swatch.kind-entry { --kind-color: var(--k-entry); }
.swatch.kind-capability { --kind-color: var(--k-capability); }
.swatch.kind-rule { --kind-color: var(--k-rule); }
.swatch.kind-decision { --kind-color: var(--k-decision); }
.swatch.kind-symbol { --kind-color: var(--k-symbol); }
.swatch.kind-resource { --kind-color: var(--k-resource); }
.node-list { list-style: none; margin: 0; padding: 0; overflow: auto; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.node-item { padding: 7px 8px; border-radius: 8px; cursor: pointer; display: grid; grid-template-columns: 1fr auto; grid-template-areas: "label badge" "sub sub"; gap: 2px 8px; }
.node-item:hover { background: var(--panel-2); }
.node-item.selected { background: var(--accent-soft); }
.node-label { grid-area: label; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.node-sub { grid-area: sub; font-size: 11px; color: var(--text-faint); font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { grid-area: badge; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--text-dim); background: var(--panel-2); }
.badge.kind-entry { color: var(--k-entry); }
.badge.kind-capability { color: var(--k-capability); }
.badge.kind-rule { color: var(--k-rule); }
.badge.kind-decision { color: var(--k-decision); }
.badge.kind-symbol { color: var(--k-symbol); }
.badge.kind-resource { color: var(--k-resource); }
.empty-list { padding: 14px 8px; color: var(--text-faint); text-align: center; }
.canvas-wrap { position: relative; overflow: hidden; background: var(--bg); }
#canvas { width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; }
#canvas.panning { cursor: grabbing; }
.node { cursor: pointer; }
.node .dot { fill: none; stroke: var(--dot-color, var(--k-other)); stroke-width: 1.6; }
.node.st-confirmed .dot { fill: var(--dot-color, var(--k-other)); }
.node.kind-entry { --dot-color: var(--k-entry); }
.node.kind-capability { --dot-color: var(--k-capability); }
.node.kind-rule { --dot-color: var(--k-rule); }
.node.kind-decision { --dot-color: var(--k-decision); }
.node.kind-symbol { --dot-color: var(--k-symbol); }
.node.kind-resource { --dot-color: var(--k-resource); }
.node .ring { fill: none; stroke: var(--accent); stroke-width: 2; opacity: 0; }
.node.selected .ring { opacity: 1; }
.node.selected .dot { stroke-width: 2.4; }
.node .label { font-size: var(--label-size, 11px); fill: var(--text-dim); opacity: 0; pointer-events: none; paint-order: stroke; stroke: var(--bg); stroke-width: 3px; stroke-linejoin: round; }
.node.show-label .label { opacity: 1; }
.node.selected .label { fill: var(--text); font-weight: 600; }
.node.dim { opacity: .22; }
.node.hidden { display: none; }
.edge { stroke: var(--edge); stroke-width: 1; opacity: .6; }
.edge.hidden { display: none; }
.drawer { position: absolute; top: 0; right: 0; height: 100%; width: 340px; max-width: 88%; background: var(--panel); border-left: 1px solid var(--border); box-shadow: var(--shadow); transform: translateX(102%); transition: transform .18s ease; display: flex; flex-direction: column; z-index: 5; }
.drawer.open { transform: none; }
.drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 13px 16px; border-bottom: 1px solid var(--border); }
.drawer-head h2 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.45; word-break: break-word; }
.icon-btn { width: 26px; height: 26px; flex: none; border-radius: 8px; cursor: pointer; font: inherit; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); }
.icon-btn:hover { color: var(--text); border-color: var(--accent); }
.drawer-body { padding: 14px 16px 28px; overflow: auto; flex: 1; }
.meta { display: grid; grid-template-columns: 64px 1fr; gap: 6px 12px; margin: 0; }
.meta dt { color: var(--text-faint); font-size: 12px; }
.meta dd { margin: 0; word-break: break-word; }
.meta dd.mono { font-family: var(--mono); font-size: 12px; }
.sec-title { margin: 18px 0 7px; font-size: 11px; font-weight: 600; letter-spacing: .08em; color: var(--text-faint); text-transform: uppercase; }
.detail { margin: 0; line-height: 1.75; }
.ref-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ref { width: 100%; text-align: left; font: inherit; color: inherit; cursor: pointer; display: flex; align-items: center; gap: 8px; padding: 6px 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel-2); }
.ref:hover { border-color: var(--accent); background: var(--accent-soft); }
.ref-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ref-kind { color: var(--text-faint); font-size: 11px; white-space: nowrap; }
.canvas-toolbar { position: absolute; top: 12px; right: 12px; z-index: 4; }
.tool-btn { padding: 5px 11px; font: inherit; font-size: 12px; cursor: pointer; color: var(--text-dim); background: var(--panel); border: 1px solid var(--border); border-radius: 8px; }
.tool-btn:hover { color: var(--text); border-color: var(--accent); }
.canvas-hint { position: absolute; left: 12px; bottom: 10px; margin: 0; font-size: 11px; color: var(--text-faint); pointer-events: none; }
.empty-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
.empty-card { max-width: 420px; padding: 24px 28px; text-align: center; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; box-shadow: var(--shadow); }
.empty-card h2 { margin: 0 0 8px; font-size: 15px; }
.empty-card p { margin: 0; color: var(--text-dim); line-height: 1.75; }

/* the chain axis --------------------------------------------------------- */
.view-switch { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); }
.view-switch button { padding: 4px 12px; border: 0; border-radius: 7px; background: transparent; color: var(--text-dim); font: inherit; font-size: 12px; cursor: pointer; }
.view-switch button.on { background: var(--panel); color: var(--text); box-shadow: 0 1px 2px rgba(16, 24, 40, .10); }
.wiring-link { padding: 4px 12px; border: 1px solid var(--border); border-radius: 9px; color: var(--text-dim); font-size: 12px; text-decoration: none; }
.wiring-link:hover { border-color: var(--accent); color: var(--accent); }
.chain-view { overflow: auto; padding: 18px 22px 40px; background: var(--bg); }
.chain-summary { display: flex; flex-wrap: wrap; gap: 18px; margin-bottom: 16px; padding: 12px 16px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; }
.chain-stat { color: var(--text-dim); font-size: 12px; }
.chain-stat b { color: var(--text); font-size: 15px; font-variant-numeric: tabular-nums; margin-right: 4px; }
.chain-lane { margin-bottom: 18px; padding: 16px 18px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; }
.chain-head { display: flex; align-items: baseline; gap: 10px; }
.chain-head h2 { margin: 0; font-size: 14px; font-weight: 600; }
.chain-meta { color: var(--text-faint); font-size: 12px; }
.chain-desc { margin: 6px 0 0; color: var(--text-dim); }
.chain-steps { list-style: none; margin: 14px 0 0; padding: 0; }
.chain-step { position: relative; margin: 0 0 0 14px; padding: 0 0 0 18px; border-left: 2px solid var(--border); }
.chain-step:last-child { border-left-color: transparent; }
.step-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; }
.http { padding: 1px 7px; border-radius: 5px; font: 600 11px/1.6 var(--mono); color: #fff; background: var(--k-entry); }
.method-get { background: #2f8f6f; }
.method-post { background: #2f6feb; }
.method-put, .method-patch { background: #c2571b; }
.method-delete { background: #b23a6b; }
.step-path { font: 12px/1.6 var(--mono); color: var(--text); }
.step-name { color: var(--text-dim); font-size: 12px; }
.step-summary { margin: 6px 0 0; color: var(--text-dim); }
.step-rules { margin: 8px 0 0; padding-left: 16px; }
.step-rules li { margin-bottom: 3px; color: var(--text-dim); }
.rule-title { color: var(--text); font-weight: 600; }
.rule-text { display: block; color: var(--text-dim); }
.rule-site, .chain-node-site, .seam-site, .cand-site { color: var(--text-faint); font: 11px var(--mono); }
.chain-node-site { margin-left: 4px; }
.step-code { margin: 8px 0 0; color: var(--text-dim); font-size: 12px; line-height: 1.9; }
.step-code-label { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 5px; background: var(--panel-2); color: var(--text-faint); font-size: 11px; }
.step-code code { margin-right: 2px; font: 11px var(--mono); color: var(--text); }
.chain-more { color: var(--text-faint); font-size: 11px; }
.step-gap, .chain-gap { margin: 6px 0 0; color: #c2571b; font-size: 12px; }
.step-gap::before { content: "! "; }
.chain-gap::before { content: "! "; }
.seam { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin: 8px 0 14px; padding: 7px 12px; border-radius: 8px; background: var(--panel-2); font-size: 12px; }
.seam::before { content: "↓"; color: var(--text-faint); }
.seam-kind { padding: 1px 7px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); font-size: 11px; }
.seam-none .seam-kind { background: rgba(194, 87, 27, .12); color: #c2571b; }
.seam-source { font: 11px var(--mono); color: var(--text); }
.seam-status { color: var(--text-faint); font-size: 11px; }
.seam-detail { width: 100%; margin: 2px 0 0; color: var(--text-dim); }
.chain-candidates { padding: 16px 18px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; }
.chain-candidates h2 { margin: 0; font-size: 14px; font-weight: 600; }
.chain-hint { margin: 6px 0 0; color: var(--text-dim); }
.candidate-list { list-style: none; margin: 12px 0 0; padding: 0; }
.candidate { margin-bottom: 10px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); }
.cand-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
.cand-kind { padding: 1px 7px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); font-size: 11px; }
.candidate-missing .cand-kind { background: rgba(194, 87, 27, .12); color: #c2571b; }
.cand-head code { font: 12px var(--mono); }
.cand-arrow { color: var(--text-faint); }
.cand-source { font: 11px var(--mono); color: var(--text-dim); }
.cand-reason { margin: 6px 0 0; }
.cand-action { margin: 4px 0 0; color: var(--text-dim); }
.chain-empty, .chain-unchained { margin: 10px 0 0; color: var(--text-dim); }
.chain-unchained code { font: 12px var(--mono); color: var(--text); }
.chain-connect { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 2px; }
.chain-connect-label { color: var(--text-dim); font-size: 12px; }
.chain-select { padding: 5px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel-2); color: var(--text); font: inherit; font-size: 12px; }
.chain-connect-btn { padding: 5px 14px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel-2); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.chain-connect-btn:hover { border-color: var(--accent); color: var(--accent); }
.chain-connect-btn:disabled { opacity: .5; cursor: default; }
.chain-msg { font-size: 12px; color: var(--text-dim); }
.chain-msg.ok { color: var(--accent); }
.chain-msg.err { color: #c2571b; }
.chain-msg code { font: 11px var(--mono); }
.seam-write { border-style: dashed; }
.seam-write-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
.seam-reason, .seam-via { padding: 5px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel); color: var(--text); font: inherit; font-size: 12px; }
.seam-reason { min-width: 240px; flex: 1 1 240px; }
.seam-via { min-width: 140px; flex: 0 1 180px; }
.seam-write-btn { padding: 5px 14px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel-2); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.seam-write-btn:hover { border-color: var(--accent); color: var(--accent); }
.seam-write-btn:disabled { opacity: .5; cursor: default; }
.seam-msg { display: block; margin-top: 6px; font-size: 12px; color: var(--text-dim); }
.seam-msg.ok { color: var(--accent); }
.seam-msg.err { color: #c2571b; }
.seam-msg code { font: 11px var(--mono); }
.chain-proposals { padding: 16px 18px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; }
.chain-proposals h2 { margin: 0; font-size: 14px; font-weight: 600; }
/* a chain is a card that can be folded away */
.chain-card { margin-bottom: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); overflow: hidden; }
.chain-card > summary { padding: 14px 18px; cursor: pointer; list-style: none; }
.chain-card > summary::-webkit-details-marker { display: none; }
.chain-card > summary::before { content: "▸"; margin-right: 8px; color: var(--text-faint); }
.chain-card[open] > summary::before { content: "▾"; }
.chain-card > summary:hover { background: var(--panel-2); }
.chain-card[open] > summary { border-bottom: 1px solid var(--border); }
.chain-card > .chain-desc, .chain-card > .chain-connect, .chain-card > .chain-views, .chain-card > .chain-gap, .chain-card > .chain-lanes { margin-left: 18px; margin-right: 18px; }
.chain-card > .chain-desc { margin-top: 12px; }
.chain-card > .chain-views { margin-top: 12px; margin-bottom: 16px; }
.chain-fold { display: inline-flex; gap: 6px; margin-left: auto; }
.chain-fold-btn { padding: 3px 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel-2); color: var(--text-dim); font: inherit; font-size: 11px; cursor: pointer; }
.chain-fold-btn:hover { border-color: var(--accent); color: var(--accent); }
/* the three ways of reading a chain */
.chain-tab-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.chain-tab-labels { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); width: fit-content; }
.chain-tab-labels label { padding: 4px 14px; border-radius: 7px; color: var(--text-dim); font-size: 12px; cursor: pointer; }
.chain-views:has(.tab-swim:checked) label[for$="-swim"], .chain-views:has(.tab-seq:checked) label[for$="-seq"], .chain-views:has(.tab-rules:checked) label[for$="-rules"] { background: var(--panel); color: var(--text); box-shadow: 0 1px 2px rgba(16, 24, 40, .10); }
.chain-views:has(.tab-swim:checked) .tab-panel-swim, .chain-views:has(.tab-seq:checked) .tab-panel-seq, .chain-views:has(.tab-rules:checked) .tab-panel-rules { display: block; }
.chain-tab-panel { display: none; margin-top: 14px; }
.chain-lanes { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 0; }
.chain-lane-chip { padding: 2px 9px; border-radius: 999px; background: var(--panel-2); color: var(--text-dim); font-size: 11px; }
.step-lane { padding: 1px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 11px; }
.step-branches { margin: 8px 0 0; padding-left: 16px; }
.step-branches li { margin-bottom: 3px; color: var(--text-dim); }
.branch-site { font: 11px var(--mono); color: var(--text-faint); margin-right: 6px; }
.branch-kind { padding: 0 6px; margin-right: 6px; border-radius: 5px; background: var(--panel-2); color: var(--text-faint); font-size: 11px; }
.branch-text { color: var(--text-dim); }
.seam-via { color: var(--text-dim); font-size: 11px; }
/* the swimlane and the sequence */
.swimlane { display: block; width: 100%; height: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--panel-2); }
.swim-lane-name { fill: var(--text-dim); font: 600 11px var(--font); }
.swim-step { fill: var(--panel); stroke: var(--border); }
.swim-step-order { fill: var(--accent); font: 600 10px var(--mono); }
.swim-step-title { fill: var(--text); font: 600 11px var(--font); }
.swim-step-path { fill: var(--text-faint); font: 10px var(--mono); }
.swim-step-lane { fill: var(--text-faint); font: 10px var(--font); }
.swim-step-branch { fill: #c2571b; font: 10px var(--font); }
.sequence { display: block; width: 100%; height: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--panel-2); }
.seq-participant { fill: var(--text-dim); font: 600 11px var(--font); }
.seq-label { fill: var(--text); font: 10px var(--font); }
.seq-note { fill: var(--text-faint); font: 10px var(--mono); }
.proposal-list { list-style: none; margin: 12px 0 0; padding: 0; }
.proposal { margin-bottom: 10px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); }
.prop-head { display: flex; align-items: baseline; gap: 8px; }
.prop-id { font: 11px var(--mono); color: var(--text-faint); }
.prop-status { padding: 1px 7px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); font-size: 11px; }
.proposal-rejected .prop-status { background: rgba(194, 87, 27, .12); color: #c2571b; }
.prop-arrow { margin: 6px 0 0; }
.prop-arrow code { font: 12px var(--mono); }
.prop-to { color: var(--text-faint); }
.prop-reason { margin: 4px 0 0; color: var(--text-dim); }
.prop-action { margin: 4px 0 0; color: var(--text-dim); }
.prop-action code { font: 11px var(--mono); }
`

const SCRIPT = String.raw`
(function () {
  'use strict'
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const KIND_ORDER = ['entry', 'capability', 'rule', 'decision', 'symbol', 'resource']
  const KIND_CN = { entry: '入口', capability: '能力', rule: '规则', decision: '判断点', symbol: '符号', resource: '资源' }
  const STATUS_CN = { confirmed: '已确认', candidate: '候选', draft: '草稿' }
  const EDGE_CN = {
    entry_invokes_symbol: '调用', symbol_contains_decision: '包含判断点',
    entry_contains_decision: '包含判断点',
    rule_evidenced_at_decision: '证据落在判断点', rule_evidenced_at_symbol: '证据落在符号',
    rule_expresses_capability: '表达能力', capability_served_by_entry: '由入口提供',
    symbol_reads_resource: '读取资源', symbol_writes_resource: '写入资源', rule_depends_on_rule: '依赖规则',
    entry_reads_resource: '读取资源', entry_writes_resource: '写入资源',
    entry_reaches_symbol: '运行时到达', decision_dispatches_to: '派发到实现'
  }
  const LABEL_SCALE = 0.75
  /* The size of a node carries the hierarchy: an entry is the thing the
     customer looks for, a symbol is the dust between them. */
  const KIND_SIZE = {
    entry: { dot: 8, ring: 13 }, capability: { dot: 7, ring: 11 },
    rule: { dot: 7, ring: 11 }, resource: { dot: 5.5, ring: 9 },
    decision: { dot: 4, ring: 7 }, symbol: { dot: 3, ring: 5.5 },
    other: { dot: 5, ring: 9 }
  }
  /* These are named on purpose: the customer should be able to read the
     entries and the rules without zooming in first. */
  const ALWAYS_LABEL = { entry: true, rule: true, capability: true }
  /* Above this many business nodes the names would lie on top of each
     other. Below it, the business level is what the reader came for. */
  const ALWAYS_LABEL_LIMIT = 40
  /* Symbols are the call-chain steps. They are the most numerous node kind
     and the least telling, so they stay out of the way until asked for. */
  const DEFAULT_OFF = { symbol: true }
  /* A large project has thousands of branches, and drawing them all turns the
     page into a grey fog nobody can read. Above this size the page opens at
     the business level — the entries and the rules — and the code level is
     one click away. */
  const BIG_GRAPH = 800
  function byId(id) { return document.getElementById(id) }
  function str(value) { return value === null || value === undefined ? '' : String(value) }
  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }
  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag)
    for (const key in attrs) { if (Object.prototype.hasOwnProperty.call(attrs, key)) node.setAttribute(key, attrs[key]) }
    return node
  }
  function readJson(id) {
    const holder = byId(id)
    if (!holder) return null
    try { return JSON.parse(holder.textContent || 'null') } catch (err) { return null }
  }
  function attrText(value) {
    if (value === null || value === undefined) return '—'
    if (typeof value === 'string') return value === '' ? '—' : value
    if (typeof value === 'number') return isFinite(value) ? String(value) : '—'
    if (typeof value === 'boolean') return value ? '是' : '否'
    try { return JSON.stringify(value) } catch (err) { return '—' }
  }
  const page = readJson('page-data') || {}
  const graph = readJson('graph-data') || {}
  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : []; const rawEdges = Array.isArray(graph.edges) ? graph.edges : []
  const nodes = [], edges = [], nodeById = {}
  for (let index = 0; index < rawNodes.length; index++) {
    const raw = rawNodes[index]
    if (!raw || typeof raw !== 'object') continue
    const id = str(raw.id)
    if (!id || nodeById[id]) continue
    const kind = str(raw.kind) || 'symbol'
    const node = {
      id: id, kind: kind, kindKey: KIND_ORDER.indexOf(kind) === -1 ? 'other' : kind,
      label: str(raw.label) || id, file: str(raw.file),
      line: typeof raw.line === 'number' && isFinite(raw.line) ? raw.line : null,
      status: str(raw.status), detail: str(raw.detail),
      attrs: raw.attrs && typeof raw.attrs === 'object' && !Array.isArray(raw.attrs) ? raw.attrs : null,
      x: 0, y: 0, dx: 0, dy: 0, pinned: false, visible: true, degree: 0, el: null, listEl: null
    }
    nodes.push(node); nodeById[id] = node
  }
  for (let index = 0; index < rawEdges.length; index++) {
    const rawEdge = rawEdges[index]
    if (!rawEdge || typeof rawEdge !== 'object') continue
    const from = nodeById[str(rawEdge.from)], to = nodeById[str(rawEdge.to)]
    if (!from || !to) continue
    const edge = {
      id: str(rawEdge.id) || (str(rawEdge.from) + '->' + str(rawEdge.to)),
      from: from, to: to, kind: str(rawEdge.kind), label: str(rawEdge.label), el: null
    }
    edges.push(edge); from.degree++; to.degree++
  }
  function hashCode(text) {
    let hash = 2166136261
    for (let k = 0; k < text.length; k++) { hash ^= text.charCodeAt(k); hash = (hash * 16777619) >>> 0 }
    return hash >>> 0
  }
  /* Deterministic force-directed layout: seeded start, repulsion, springs, mild centering. */
  function computeLayout(list, links) {
    const total = list.length
    if (!total) return
    for (let i = 0; i < total; i++) {
      const seed = hashCode(list[i].id); const angle = (seed % 6283) / 1000; const radius = 60 + ((seed >>> 9) % 1600) / 1600 * 340
      list[i].x = Math.cos(angle) * radius; list[i].y = Math.sin(angle) * radius
    }
    const iterations = total <= 200 ? 300 : (total <= 500 ? 160 : 100); const range = 400, repulsion = 16, springLength = 130, springK = 0.06, centerK = 0.012
    for (let step = 0; step < iterations; step++) {
      const alpha = 1 - step / iterations
      const grid = {}
      for (let i = 0; i < total; i++) {
        const node = list[i]; node.dx = 0; node.dy = 0; const cell = Math.floor(node.x / range) + ':' + Math.floor(node.y / range)
        if (!grid[cell]) grid[cell] = []
        grid[cell].push(node)
      }
      for (let i = 0; i < total; i++) {
        const node = list[i]; const gx = Math.floor(node.x / range), gy = Math.floor(node.y / range)
        for (let ax = gx - 1; ax <= gx + 1; ax++) for (let ay = gy - 1; ay <= gy + 1; ay++) {
          const bucket = grid[ax + ':' + ay]
          if (!bucket) continue
          for (let b = 0; b < bucket.length; b++) {
            const other = bucket[b]
            if (other === node) continue
            const ox = node.x - other.x, oy = node.y - other.y; const dist = Math.sqrt(ox * ox + oy * oy)
            if (dist > range || dist < 0.01) continue
            const push = repulsion * (1 - dist / range); const ux = (ox / dist) * push, uy = (oy / dist) * push; node.dx += ux; node.dy += uy; other.dx -= ux; other.dy -= uy
          }
        }
      }
      for (let j = 0; j < links.length; j++) {
        const a = links[j].from, c = links[j].to; let lx = c.x - a.x, ly = c.y - a.y, len = Math.sqrt(lx * lx + ly * ly)
        if (len < 0.01) { lx = 1; ly = 0; len = 1 }
        const force = (len - springLength) * springK; const fx = (lx / len) * force, fy = (ly / len) * force; a.dx += fx; a.dy += fy; c.dx -= fx; c.dy -= fy
      }
      for (let i = 0; i < total; i++) {
        const node = list[i]
        if (node.pinned) continue
        node.dx -= node.x * centerK; node.dy -= node.y * centerK; const speed = Math.sqrt(node.dx * node.dx + node.dy * node.dy)
        if (speed > 40) { node.dx = (node.dx / speed) * 40; node.dy = (node.dy / speed) * 40 }
        node.x += node.dx * alpha; node.y += node.dy * alpha
      }
    }
  }
  const state = { selected: null, hovered: null, scale: 1, tx: 0, ty: 0 }
  /* How many nodes were on the page the last time it was laid out. */
  let visibleCount = -1
  /* How many of them carry a business name. */
  let namedCount = 0
  const canvas = byId('canvas'), gRoot = byId('viewport'), gEdges = byId('edge-layer'), gNodes = byId('node-layer')
  const drawer = byId('drawer'), drawerBody = byId('drawer-body'), drawerTitle = byId('drawer-title')
  const searchInput = byId('search-input'), listEl = byId('node-list'), listEmpty = byId('list-empty')
  const filterBox = byId('filters'), statsEl = byId('stats'), countEl = byId('node-count'), emptyState = byId('empty-state')
  const kindToggles = {}
  let confirmedOnly = false, query = ''
  function kindClass(node) { return 'kind-' + node.kindKey }
  function kindName(key) { return KIND_CN[key] || '其他' }
  function kindNameOf(node) { return KIND_CN[node.kind] || node.kind }
  function statusName(node) { return STATUS_CN[node.status] || (node.status ? node.status : '未标注') }
  function edgeName(edge) {
    const base = EDGE_CN[edge.kind] || edge.kind || '关系'
    return edge.label ? base + ' · ' + edge.label : base
  }
  function edgeElement(edge) {
    const line = svgEl('line', { class: 'edge' })
    const title = svgEl('title', {})
    title.textContent = edge.kind + (edge.label ? ' · ' + edge.label : ''); line.appendChild(title)
    return line
  }
  function nodeElement(node) {
    const group = svgEl('g', { class: 'node ' + kindClass(node) + (node.status === 'confirmed' ? ' st-confirmed' : '') })
    group.setAttribute('data-id', node.id)
    const tip = svgEl('title', {})
    tip.textContent = node.label + ' · ' + kindNameOf(node)
    const size = KIND_SIZE[node.kindKey] || KIND_SIZE.other
    const label = svgEl('text', { class: 'label', x: size.dot + 6, y: 4 })
    label.textContent = node.label
    group.appendChild(tip); group.appendChild(svgEl('circle', { class: 'ring', r: size.ring }))
    group.appendChild(svgEl('circle', { class: 'dot', r: size.dot })); group.appendChild(label)
    return group
  }
  /* Only what is on the page is built. A large project holds tens of
     thousands of nodes; drawing the ones the reader cannot see makes the
     page slow for nothing. The layout still knows where every node is, so
     a kind that is turned on appears where it belongs. */
  function syncSvg() {
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]
      const want = edge.from.visible === true && edge.to.visible === true
      if (want && !edge.el) { edge.el = edgeElement(edge); gEdges.appendChild(edge.el) }
      else if (!want && edge.el) { edge.el.remove(); edge.el = null }
    }
    for (let j = 0; j < nodes.length; j++) {
      const node = nodes[j]
      if (node.visible && !node.el) { node.el = nodeElement(node); gNodes.appendChild(node.el) }
      else if (!node.visible && node.el) { node.el.remove(); node.el = null }
    }
  }
  function applyPositions() {
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]
      if (!edge.el) continue
      edge.el.setAttribute('x1', edge.from.x.toFixed(1)); edge.el.setAttribute('y1', edge.from.y.toFixed(1))
      edge.el.setAttribute('x2', edge.to.x.toFixed(1)); edge.el.setAttribute('y2', edge.to.y.toFixed(1))
    }
    for (let j = 0; j < nodes.length; j++) {
      const node = nodes[j]
      if (node.el) node.el.setAttribute('transform', 'translate(' + node.x.toFixed(1) + ',' + node.y.toFixed(1) + ')')
    }
  }
  function applyTransform() {
    gRoot.setAttribute('transform', 'translate(' + state.tx.toFixed(1) + ',' + state.ty.toFixed(1) + ') scale(' + state.scale.toFixed(3) + ')')
    /* The names are written on the canvas, so they shrink with the picture.
       Counter-scaling keeps them readable at every zoom: a name that cannot
       be read is the same as no name at all. */
    gRoot.style.setProperty('--label-size', (11 / Math.max(state.scale, 0.05)).toFixed(2) + 'px')
    const always = namedCount <= ALWAYS_LABEL_LIMIT
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (!node.el) continue
      const show = node === state.selected || node === state.hovered || state.scale >= LABEL_SCALE || (always && ALWAYS_LABEL[node.kindKey] === true); node.el.classList.toggle('show-label', show)
    }
  }
  function buildList() {
    listEl.textContent = ''
    /* The list is read from the top, so the entries and the rules — the
       things a customer names — come first, then the details. */
    const ordered = nodes.slice().sort(function (a, b) {
      const kind = KIND_ORDER.indexOf(a.kindKey) - KIND_ORDER.indexOf(b.kindKey)
      if (kind !== 0) return kind
      if (b.degree !== a.degree) return b.degree - a.degree
      return String(a.label).localeCompare(String(b.label))
    })
    for (let i = 0; i < ordered.length; i++) {
      const node = ordered[i]; const item = el('li', 'node-item'); item.setAttribute('data-id', node.id); item.appendChild(el('span', 'node-label', node.label))
      item.appendChild(el('span', 'badge ' + kindClass(node), kindNameOf(node))); item.appendChild(el('span', 'node-sub', node.file ? node.file + (node.line ? ':' + node.line : '') : node.id))
      node.listEl = item; listEl.appendChild(item)
    }
    if (listEmpty) listEl.appendChild(listEmpty)
  }
  function makeToggle(name, count, swatchClass, onToggle, checked) {
    const label = el('label', 'check'); const input = document.createElement('input'); input.type = 'checkbox'; input.checked = checked !== false; input.addEventListener('change', onToggle)
    label.appendChild(input)
    if (swatchClass) label.appendChild(el('span', 'swatch ' + swatchClass))
    label.appendChild(el('span', 'check-label', name)); label.appendChild(el('span', 'check-count', String(count)))
    return label
  }
  function buildFilters() {
    filterBox.textContent = ''
    const counts = {}, order = []
    let confirmed = 0
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (!(node.kindKey in counts)) { counts[node.kindKey] = 0; order.push(node.kindKey) }
      counts[node.kindKey]++
      if (node.status === 'confirmed') confirmed++
    }
    order.sort(function (a, b) { return KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b) })
    for (let j = 0; j < order.length; j++) {
      const key = order[j]
      const off = DEFAULT_OFF[key] === true || (key === 'decision' && nodes.length > BIG_GRAPH)
      const on = !off; kindToggles[key] = on
      filterBox.appendChild(makeToggle(kindName(key), counts[key], 'kind-' + key, function () {
        kindToggles[key] = !kindToggles[key]; applyFilters()
      }, on))
    }
    filterBox.appendChild(makeToggle('只看已确认', confirmed, null, function () {
      confirmedOnly = !confirmedOnly; applyFilters()
    }))
  }
  function matchesQuery(node) {
    if (!query) return true
    const haystack = (node.label + ' ' + node.id + ' ' + node.file + ' ' + node.detail).toLowerCase()
    return haystack.indexOf(query) !== -1
  }
  /* The layout belongs to what is on the page. Laying out the hidden nodes
     as well would push the entries the reader sees into the corners of a
     canvas that belongs to nodes nobody asked for. */
  function layoutVisible() {
    const list = [], ids = new Set()
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].visible) { list.push(nodes[i]); ids.add(nodes[i]) }
    }
    const links = []
    for (let j = 0; j < edges.length; j++) {
      if (ids.has(edges[j].from) && ids.has(edges[j].to)) links.push(edges[j])
    }
    computeLayout(list, links)
  }
  function applyFilters() {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]; const visible = kindToggles[node.kindKey] !== false && (!confirmedOnly || node.status === 'confirmed') && matchesQuery(node); node.visible = visible
      if (node.listEl) node.listEl.hidden = !visible
    }
    let shown = 0, named = 0
    for (let k = 0; k < nodes.length; k++) {
      if (!nodes[k].visible) continue
      shown++
      if (ALWAYS_LABEL[nodes[k].kindKey] === true) named++
    }
    namedCount = named
    if (shown !== visibleCount) { visibleCount = shown; layoutVisible(); fitView() }
    syncSvg(); applyPositions(); applyTransform()
    if (listEmpty) listEmpty.hidden = shown !== 0 || nodes.length === 0
    if (statsEl) statsEl.textContent = '显示 ' + shown + ' / ' + nodes.length + ' 个节点 · ' + edges.length + ' 条关系'
    if (countEl) countEl.textContent = '（' + nodes.length + '）'
    highlightNeighbours()
  }
  function highlightNeighbours() {
    const selected = state.selected; const neighbours = new Set()
    if (selected) {
      neighbours.add(selected)
      for (let i = 0; i < edges.length; i++) {
        if (edges[i].from === selected) neighbours.add(edges[i].to)
        if (edges[i].to === selected) neighbours.add(edges[i].from)
      }
    }
    for (let j = 0; j < nodes.length; j++) {
      const node = nodes[j]
      if (node.el) {
        node.el.classList.toggle('selected', node === selected); node.el.classList.toggle('dim', Boolean(selected) && !neighbours.has(node))
      }
      if (node.listEl) node.listEl.classList.toggle('selected', node === selected)
    }
  }
  function addMeta(list, key, value, mono) {
    list.appendChild(el('dt', null, key)); list.appendChild(el('dd', mono ? 'mono' : null, value))
  }
  function appendRefs(title, list, side) {
    drawerBody.appendChild(el('h3', 'sec-title', title + '（' + list.length + '）'))
    if (!list.length) { drawerBody.appendChild(el('p', 'detail', '暂无')); return }
    const ul = el('ul', 'ref-list')
    for (let i = 0; i < list.length; i++) {
      const edge = list[i]; const other = side === 'from' ? edge.to : edge.from; const button = el('button', 'ref'); button.type = 'button'
      button.appendChild(el('span', 'swatch ' + kindClass(other))); button.appendChild(el('span', 'ref-label', other.label)); button.appendChild(el('span', 'ref-kind', edgeName(edge)))
      button.addEventListener('click', function () { selectNode(other.id) })
      const li = el('li'); li.appendChild(button); ul.appendChild(li)
    }
    drawerBody.appendChild(ul)
  }
  function renderDrawer(node) {
    drawerBody.textContent = ''; drawerTitle.textContent = node.label; const meta = el('dl', 'meta'); addMeta(meta, '类型', kindNameOf(node) + '（' + node.kind + '）')
    addMeta(meta, '状态', statusName(node))
    if (node.file) addMeta(meta, '位置', node.file + (node.line ? ':' + node.line : ''), true)
    addMeta(meta, 'ID', node.id, true); drawerBody.appendChild(meta)
    if (node.detail) {
      drawerBody.appendChild(el('h3', 'sec-title', '说明')); drawerBody.appendChild(el('p', 'detail', node.detail))
    }
    if (node.attrs) {
      const keys = Object.keys(node.attrs)
      if (keys.length) {
        drawerBody.appendChild(el('h3', 'sec-title', '属性')); const list = el('dl', 'meta')
        for (let i = 0; i < keys.length; i++) addMeta(list, keys[i], attrText(node.attrs[keys[i]]))
        drawerBody.appendChild(list)
      }
    }
    const outgoing = [], incoming = []
    for (let j = 0; j < edges.length; j++) {
      if (edges[j].from === node) outgoing.push(edges[j])
      if (edges[j].to === node) incoming.push(edges[j])
    }
    appendRefs('引用', outgoing, 'from'); appendRefs('被引用', incoming, 'to')
  }
  function selectNode(id) {
    const node = nodeById[id]
    if (!node) return
    state.selected = node; renderDrawer(node); drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); highlightNeighbours(); applyTransform(); centerOn(node)
  }
  function closeDrawer() {
    state.selected = null; drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); highlightNeighbours(); applyTransform()
  }
  function centerOn(node) {
    const rect = canvas.getBoundingClientRect(); state.scale = Math.max(state.scale, 0.8); state.tx = rect.width / 2 - node.x * state.scale; state.ty = rect.height / 2 - node.y * state.scale
    applyTransform()
  }
  function fitView() {
    if (!nodes.length || !canvas) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (!node.visible) continue
      minX = Math.min(minX, node.x); minY = Math.min(minY, node.y); maxX = Math.max(maxX, node.x); maxY = Math.max(maxY, node.y)
    }
    if (minX === Infinity) return
    const rect = canvas.getBoundingClientRect(); const width = Math.max(maxX - minX, 120), height = Math.max(maxY - minY, 120)
    const scale = Math.max(0.25, Math.min(1.6, Math.min((rect.width - 90) / width, (rect.height - 90) / height))); state.scale = scale; state.tx = rect.width / 2 - ((minX + maxX) / 2) * scale
    state.ty = rect.height / 2 - ((minY + maxY) / 2) * scale; applyTransform()
  }
  function zoomBy(factor, clientX, clientY) {
    if (!canvas) return
    const rect = canvas.getBoundingClientRect(); const px = clientX === undefined ? rect.width / 2 : clientX - rect.left; const py = clientY === undefined ? rect.height / 2 : clientY - rect.top
    const next = Math.max(0.2, Math.min(4, state.scale * factor)); const ratio = next / state.scale; state.tx = px - (px - state.tx) * ratio; state.ty = py - (py - state.ty) * ratio
    state.scale = next; applyTransform()
  }
  function toLocal(event) {
    const rect = canvas.getBoundingClientRect()
    return { x: (event.clientX - rect.left - state.tx) / state.scale, y: (event.clientY - rect.top - state.ty) / state.scale }
  }
  function nodeFromEvent(event) {
    const target = event.target && event.target.closest ? event.target.closest('.node') : null
    return target ? nodeById[target.getAttribute('data-id')] : null
  }
  let dragNode = null, dragMoved = false, panning = false, panStart = null
  function onPointerDown(event) {
    if (!canvas) return
    const node = nodeFromEvent(event)
    if (node) {
      dragNode = node; dragMoved = false; node.pinned = true; canvas.setPointerCapture(event.pointerId); event.preventDefault()
      return
    }
    panning = true
    panStart = { x: event.clientX, y: event.clientY, tx: state.tx, ty: state.ty }
    canvas.classList.add('panning'); canvas.setPointerCapture(event.pointerId)
  }
  function onPointerMove(event) {
    if (dragNode) {
      const local = toLocal(event); dragNode.x = local.x; dragNode.y = local.y; dragMoved = true; applyPositions(); applyTransform()
      return
    }
    if (panning && panStart) {
      state.tx = panStart.tx + (event.clientX - panStart.x); state.ty = panStart.ty + (event.clientY - panStart.y); applyTransform()
    }
  }
  function onPointerUp(event) {
    if (dragNode) {
      const node = dragNode; dragNode = null
      if (dragMoved) centerOn(node); else selectNode(node.id)
    }
    panning = false; panStart = null
    if (canvas) {
      canvas.classList.remove('panning')
      try { canvas.releasePointerCapture(event.pointerId) } catch (err) { /* pointer already released */ }
    }
  }
  function onWheel(event) {
    if (!canvas) return
    event.preventDefault(); zoomBy(event.deltaY < 0 ? 1.12 : 0.89, event.clientX, event.clientY)
  }
  function setupViewSwitch() {
    const switchEl = byId('view-switch')
    if (!switchEl) return
    const graphView = byId('graph-view')
    const chainView = byId('chain-view')
    if (!graphView || !chainView) return
    const buttons = switchEl.querySelectorAll('button')
    function show(name) {
      for (let i = 0; i < buttons.length; i++) {
        buttons[i].classList.toggle('on', buttons[i].getAttribute('data-view') === name)
      }
      graphView.hidden = name !== 'graph'
      chainView.hidden = name !== 'chain'
    }
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () { show(this.getAttribute('data-view')) })
    }
  }
  function setupChainConnect() {
    const boxes = document.querySelectorAll('.chain-connect')
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]
      const btn = box.querySelector('.chain-connect-btn')
      const select = box.querySelector('.chain-select')
      const reason = box.querySelector('.chain-connect-reason')
      const channel = box.querySelector('.chain-connect-channel')
      const msg = box.querySelector('.chain-msg')
      if (!btn || !select) continue
      const from = box.getAttribute('data-chain') || ''
      btn.addEventListener('click', function () {
        const to = select.value
        if (!to) {
          if (msg) { msg.textContent = '先选一条要连接的链。'; msg.className = 'chain-msg err' }
          return
        }
        if (msg) { msg.textContent = '提交中…'; msg.className = 'chain-msg' }
        btn.disabled = true
        const payload = { from: from, to: to }
        const why = reason ? reason.value.trim() : ''
        if (why) payload.reason = why
        const how = channel ? channel.value.trim() : ''
        if (how) payload.channel = how
        fetch('/api/proposals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (response) {
          if (!response.ok) throw new Error(String(response.status))
          return response.json()
        }).then(function (proposal) {
          if (msg) { msg.textContent = '已提交，等待审批：' + str(proposal.id); msg.className = 'chain-msg ok' }
          btn.disabled = false
          setTimeout(function () { location.reload() }, 1200)
        }).catch(function () {
          if (msg) {
            msg.textContent = '这个页面是静态的，请到命令行提交：'
            msg.className = 'chain-msg err'
            const code = document.createElement('code')
            code.textContent = 'business-graph propose link "' + from + '" "' + to + '"'
            msg.appendChild(code)
          }
          btn.disabled = false
        })
      })
    }
  }
  function setupChainFold() {
    const buttons = document.querySelectorAll('.chain-fold-btn')
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        const open = this.getAttribute('data-chain-fold') === 'open'
        const cards = document.querySelectorAll('.chain-card')
        for (let j = 0; j < cards.length; j++) { cards[j].open = open }
      })
    }
  }
  function setupSeamWrite() {
    const boxes = document.querySelectorAll('.seam-write')
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]
      const btn = box.querySelector('.seam-write-btn')
      const reason = box.querySelector('.seam-reason')
      const via = box.querySelector('.seam-via')
      const channel = box.querySelector('.seam-channel')
      const retry = box.querySelector('.seam-retry')
      const msg = box.querySelector('.seam-msg')
      if (!btn || !reason) continue
      const chain = box.getAttribute('data-chain') || ''
      const fromEntry = {
        method: box.getAttribute('data-from-method') || '',
        path: box.getAttribute('data-from-path') || ''
      }
      const toEntry = {
        method: box.getAttribute('data-to-method') || '',
        path: box.getAttribute('data-to-path') || ''
      }
      btn.addEventListener('click', function () {
        const why = reason.value.trim()
        if (!why) {
          if (msg) { msg.textContent = '先写一句：这一步把什么交给了下一步。'; msg.className = 'seam-msg err' }
          return
        }
        if (msg) { msg.textContent = '提交中…'; msg.className = 'seam-msg' }
        btn.disabled = true
        const payload = {
          from: chain,
          to: chain,
          fromEntry: fromEntry,
          toEntry: toEntry,
          reason: why
        }
        const viaText = via ? via.value.trim() : ''
        if (viaText) payload.via = viaText
        const channelText = channel ? channel.value.trim() : ''
        if (channelText) payload.channel = channelText
        const retryText = retry ? retry.value.trim() : ''
        if (retryText) payload.retry = retryText
        fetch('/api/proposals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (response) {
          if (!response.ok) throw new Error(String(response.status))
          return response.json()
        }).then(function (proposal) {
          if (msg) { msg.textContent = '已提交，等待审批：' + str(proposal.id); msg.className = 'seam-msg ok' }
          btn.disabled = false
          setTimeout(function () { location.reload() }, 1200)
        }).catch(function () {
          if (msg) {
            msg.textContent = '这个页面是静态的，请到命令行提交：'
            msg.className = 'seam-msg err'
            const code = document.createElement('code')
            code.textContent =
              'business-graph propose link "' + chain + '"' +
              ' --from-method ' + fromEntry.method + ' --from-path ' + fromEntry.path +
              ' --to-method ' + toEntry.method + ' --to-path ' + toEntry.path +
              ' --reason "' + why + '"'
            msg.appendChild(code)
          }
          btn.disabled = false
        })
      })
    }
  }
  function init() {
    const titleEl = byId('page-title')
    if (titleEl) titleEl.textContent = str(page.title) || '业务图谱 · Business Graph'
    const subtitleEl = byId('page-subtitle')
    if (subtitleEl) { subtitleEl.textContent = str(page.subtitle); subtitleEl.hidden = !str(page.subtitle) }
    const projectEl = byId('project-label')
    if (projectEl) { projectEl.textContent = str(page.projectLabel); projectEl.hidden = !str(page.projectLabel) }
    setupViewSwitch()
    setupChainConnect()
    setupSeamWrite()
    setupChainFold()
    if (!nodes.length) {
      if (emptyState) emptyState.hidden = false
      if (statsEl) statsEl.textContent = '0 个节点 · 0 条关系'
      return
    }
    buildList(); buildFilters(); applyFilters()
    if (canvas) {
      canvas.addEventListener('pointerdown', onPointerDown); canvas.addEventListener('pointermove', onPointerMove); canvas.addEventListener('pointerup', onPointerUp)
      canvas.addEventListener('pointercancel', onPointerUp)
      canvas.addEventListener('wheel', onWheel, { passive: false })
      canvas.addEventListener('mousemove', function (event) {
        if (dragNode) return
        const node = nodeFromEvent(event)
        if (node !== state.hovered) { state.hovered = node; applyTransform() }
      })
      canvas.addEventListener('mouseleave', function () { state.hovered = null; applyTransform() })
    }
    if (listEl) {
      listEl.addEventListener('click', function (event) {
        const item = event.target && event.target.closest ? event.target.closest('.node-item') : null
        if (item) selectNode(item.getAttribute('data-id'))
      })
    }
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        query = str(searchInput.value).trim().toLowerCase(); applyFilters()
      })
    }
    const closeBtn = byId('drawer-close')
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer)
    const fitBtn = byId('fit-view')
    if (fitBtn) fitBtn.addEventListener('click', fitView)
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') closeDrawer() })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
`

/**
 * Render a graph document into a complete, standalone HTML document.
 *
 * The result opens from disk with no network access at all.
 */
export function renderGraphHtml(graph: GraphDocument, options?: HtmlOptions): string {
  const opts: HtmlOptions = options ?? {}
  const rawTitle: unknown = opts.title
  const rawSubtitle: unknown = opts.subtitle
  const rawProject: unknown = opts.projectLabel
  const title = typeof rawTitle === 'string' && rawTitle.trim() !== '' ? rawTitle : DEFAULT_TITLE
  const subtitle = typeof rawSubtitle === 'string' ? rawSubtitle : ''
  const projectLabel = typeof rawProject === 'string' ? rawProject : ''

  const graphValue: unknown = graph
  const document_: GraphDocument =
    graphValue && typeof graphValue === 'object' ? (graphValue as GraphDocument) : emptyGraph()

  const pageJson = escapeForScript(safeStringify({ title, subtitle, projectLabel }))
  const graphJson = escapeForScript(safeStringify(document_))

  const chainHtml = opts.chains ? renderChainViewHtml(opts.chains) : ''
  const switchHtml = chainHtml
    ? '<div class="view-switch" id="view-switch"><button type="button" data-view="graph" class="on">图谱</button><button type="button" data-view="chain">业务链</button></div>'
    : ''
  const wiringHtml = opts.wiringUrl
    ? `<a class="wiring-link" href="${escapeHtml(opts.wiringUrl)}">连线台</a>`
    : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${STYLE}
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <span class="logo" aria-hidden="true"></span>
      <div class="titles">
        <h1 id="page-title">${escapeHtml(title)}</h1>
        <p class="subtitle" id="page-subtitle"></p>
      </div>
    </div>
    <div class="topmeta">
      ${switchHtml}
      ${wiringHtml}
      <span class="project" id="project-label"></span>
      <span class="stats" id="stats"></span>
    </div>
  </header>
  <main class="body" id="graph-view">
    <aside class="sidebar">
      <div class="side-section">
        <label class="search"><input id="search-input" type="search" placeholder="搜索标签、ID、文件或说明" autocomplete="off"></label>
      </div>
      <div class="side-section">
        <h2 class="side-title">筛选</h2>
        <div class="filters" id="filters"></div>
      </div>
      <div class="side-section grow">
        <h2 class="side-title">节点 <span class="count" id="node-count"></span></h2>
        <ul class="node-list" id="node-list">
          <li class="empty-list" id="list-empty" hidden>没有匹配的节点</li>
        </ul>
      </div>
    </aside>
    <section class="canvas-wrap" id="canvas-wrap">
      <svg id="canvas" xmlns="http://www.w3.org/2000/svg">
        <g id="viewport"><g id="edge-layer"></g><g id="node-layer"></g></g>
      </svg>
      <div class="canvas-toolbar"><button type="button" class="tool-btn" id="fit-view">适应视图</button></div>
      <p class="canvas-hint">拖动节点可固定位置 · 滚轮缩放 · 拖动空白处平移 · Esc 关闭详情</p>
      <aside class="drawer" id="drawer" aria-hidden="true">
        <div class="drawer-head">
          <h2 id="drawer-title"></h2>
          <button type="button" class="icon-btn" id="drawer-close" aria-label="关闭">✕</button>
        </div>
        <div class="drawer-body" id="drawer-body"></div>
      </aside>
      <div class="empty-state" id="empty-state" hidden>
        <div class="empty-card">
          <h2>暂无节点</h2>
          <p>这份图谱还是空的 —— 图里只放已经写下来的东西。先分析一个入口，把它的调用链和判断点写进图里：</p>
          <p><code>business-graph analyze GET /api/alerts --project .</code></p>
        </div>
      </div>
    </section>
  </main>
  ${chainHtml ? `<section class="chain-view" id="chain-view" hidden>\n${chainHtml}\n</section>` : ''}
</div>
<script type="application/json" id="page-data">${pageJson}</script>
<script type="application/json" id="graph-data">${graphJson}</script>
<script>
${SCRIPT}
</script>
</body>
</html>
`
}
