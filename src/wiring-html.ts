/**
 * The wiring desk: the page where a person joins chains and changes them.
 *
 * The chain view is read; this page is written on. It holds three things:
 *
 * - the form that asks for two chains to be joined — with the reason, the
 *   thing they meet on, the way they talk and what happens when the call
 *   does not come back;
 * - the queue of connection requests, each with a button to approve or to
 *   refuse it;
 * - the chains themselves: what they are called, which steps they hold, in
 *   what order, and which lane each step works in.
 *
 * Nothing here decides anything by itself. A connection request waits for a
 * decision; a change is written down the moment it is made, because it is a
 * business fact and not a reading of the code.
 *
 * The page is written so that it also works as a document: when there is no
 * server behind it, every button shows the command line that does the same
 * thing.
 */

import type { BusinessChain, ChainEntry } from './chain.js'
import type { ChainLinkProposal } from './protocol.js'

/** Everything the wiring desk needs to know. */
export interface WiringView {
  /** The chains of the project. */
  chains: BusinessChain[]
  /** The entries that belong to no chain yet. */
  unchained: ChainEntry[]
  /** The connection requests, newest last. */
  proposals: ChainLinkProposal[]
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

/** How a proposal status is called. */
const PROPOSAL_LABELS: Record<string, string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已否决',
}

/** The styles of the desk. They live here so the page stands on its own. */
const STYLE = `
:root { --bg:#f6f7f9; --panel:#fff; --panel-2:#f2f4f7; --border:#e3e6ec; --text:#1b2330; --text-dim:#5b6472; --text-faint:#8b94a3; --accent:#2f6feb; --accent-soft:rgba(47,111,235,.12); --warn:#c2571b; --mono:ui-monospace,SFMono-Regular,Menlo,monospace; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
a { color:var(--accent); }
.wiring { max-width: 1180px; margin:0 auto; padding: 22px 24px 60px; }
.wiring-head { display:flex; align-items:baseline; justify-content:space-between; gap:16px; margin-bottom:18px; }
.wiring-head h1 { margin:0; font-size:17px; font-weight:600; }
.wiring-head p { margin:4px 0 0; color:var(--text-dim); }
.wiring-section { margin-bottom:22px; padding:16px 18px; background:var(--panel); border:1px solid var(--border); border-radius:12px; }
.wiring-section h2 { margin:0 0 4px; font-size:14px; font-weight:600; }
.wiring-hint { margin:0 0 12px; color:var(--text-dim); }
.wiring-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:8px; }
.wiring-field { display:flex; flex-direction:column; gap:4px; }
.wiring-field label { color:var(--text-faint); font-size:11px; }
input, select, textarea { padding:6px 9px; border:1px solid var(--border); border-radius:7px; background:var(--panel-2); color:var(--text); font:inherit; font-size:13px; }
textarea { min-height:60px; resize:vertical; }
input:focus, select:focus, textarea:focus { outline:2px solid var(--accent-soft); border-color:var(--accent); }
button { padding:6px 14px; border:1px solid var(--border); border-radius:7px; background:var(--panel-2); color:var(--text); font:inherit; font-size:13px; cursor:pointer; }
button:hover { border-color:var(--accent); color:var(--accent); }
button:disabled { opacity:.5; cursor:default; }
button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
button.primary:hover { color:#fff; opacity:.92; }
button.danger:hover { border-color:var(--warn); color:var(--warn); }
.wiring-msg { font-size:12px; color:var(--text-dim); }
.wiring-msg.ok { color:var(--accent); }
.wiring-msg.err { color:var(--warn); }
.wiring-msg code { font:11px var(--mono); }
.wiring-chain { margin-bottom:14px; padding:14px 16px; border:1px solid var(--border); border-radius:10px; background:var(--panel-2); }
.wiring-chain-head { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px; }
.wiring-chain-head h3 { margin:0; font-size:14px; font-weight:600; }
.wiring-chain-meta { color:var(--text-faint); font-size:12px; }
.wiring-step { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:7px 0; border-top:1px solid var(--border); }
.wiring-step:first-of-type { margin-top:8px; }
.wiring-step-no { width:22px; color:var(--text-faint); font:11px var(--mono); }
.wiring-step-route { font:12px var(--mono); }
.wiring-step-title { color:var(--text-dim); }
.wiring-step-lane { min-width:120px; }
.wiring-actions { display:flex; gap:6px; margin-left:auto; }
.wiring-actions button { padding:3px 9px; font-size:12px; }
table.wiring-table { width:100%; border-collapse:collapse; }
table.wiring-table th, table.wiring-table td { padding:8px 10px; border-bottom:1px solid var(--border); text-align:left; vertical-align:top; }
table.wiring-table th { color:var(--text-faint); font-size:11px; font-weight:600; }
table.wiring-table code { font:12px var(--mono); }
.prop-status { padding:1px 7px; border-radius:5px; background:var(--accent-soft); color:var(--accent); font-size:11px; }
.prop-status.rejected { background:rgba(194,87,27,.12); color:var(--warn); }
`

/** The script of the desk: it talks to the server, and falls back to the command line. */
const SCRIPT = String.raw`
(function () {
  'use strict'
  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok) throw new Error((data && data.error) || ('the server said ' + response.status))
        return data
      })
    })
  }
  function say(node, text, ok) {
    if (!node) return
    node.textContent = text
    node.className = 'wiring-msg' + (ok === undefined ? '' : ok ? ' ok' : ' err')
  }
  function fallback(node, command) {
    say(node, '这个页面是静态的，请用命令行：', false)
    var code = document.createElement('code')
    code.textContent = command
    node.appendChild(code)
  }

  // Join two chains.
  var connect = document.getElementById('wiring-connect')
  if (connect) {
    connect.addEventListener('submit', function (event) {
      event.preventDefault()
      var msg = connect.querySelector('.wiring-msg')
      var from = connect.querySelector('[name=from]').value
      var to = connect.querySelector('[name=to]').value
      var fromEntry = connect.querySelector('[name=fromEntry]').value
      var toEntry = connect.querySelector('[name=toEntry]').value
      var reason = connect.querySelector('[name=reason]').value
      var via = connect.querySelector('[name=via]').value
      var channel = connect.querySelector('[name=channel]').value
      var retry = connect.querySelector('[name=retry]').value
      if (!from || !to) { say(msg, '两边都要选一条业务链。', false); return }
      var body = { from: from, to: to, reason: reason, via: via, channel: channel, retry: retry }
      if (fromEntry) body.fromEntry = { method: fromEntry.split(' ')[0], path: fromEntry.split(' ').slice(1).join(' ') }
      if (toEntry) body.toEntry = { method: toEntry.split(' ')[0], path: toEntry.split(' ').slice(1).join(' ') }
      post('/api/proposals', body).then(function (proposal) {
        say(msg, '已提交连接申请 ' + proposal.id + '，等一个人点头。', true)
        connect.reset()
      }).catch(function () {
        fallback(msg, 'business-graph propose link "' + from + '" "' + to + '" --reason "' + reason + '"')
      })
    })
  }

  // Decide a connection request.
  var decisions = document.querySelectorAll('[data-decide]')
  decisions.forEach(function (button) {
    button.addEventListener('click', function () {
      var id = button.getAttribute('data-decide')
      var decision = button.getAttribute('data-decision')
      var msg = button.parentElement.querySelector('.wiring-msg')
      post('/api/proposals/decide', { id: id, decision: decision }).then(function () {
        say(msg, decision === 'approved' ? '已通过。' : '已否决。', true)
        button.parentElement.setAttribute('data-done', '1')
      }).catch(function () {
        fallback(msg, 'business-graph ' + (decision === 'approved' ? 'approve ' : 'reject ') + id)
      })
    })
  })

  // Change a chain.
  var editors = document.querySelectorAll('[data-chain-edit]')
  editors.forEach(function (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault()
      var chain = form.getAttribute('data-chain-edit')
      var msg = form.querySelector('.wiring-msg')
      var title = form.querySelector('[name=title]').value
      var summary = form.querySelector('[name=summary]').value
      post('/api/wiring/chain', { action: 'set', chain: chain, title: title, summary: summary })
        .then(function () { say(msg, '已记下。', true) })
        .catch(function () {
          fallback(msg, 'business-graph chain set "' + chain + '" --title "' + title + '" --summary "' + summary + '"')
        })
    })
  })

  // Move a step, take it out of the chain, or put one in.
  var stepButtons = document.querySelectorAll('[data-step-action]')
  stepButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var action = button.getAttribute('data-step-action')
      var chain = button.getAttribute('data-chain')
      var method = button.getAttribute('data-method')
      var path = button.getAttribute('data-path')
      var msg = button.parentElement.parentElement.querySelector('.wiring-msg')
      var body = { action: action, chain: chain, method: method, path: path }
      if (action === 'move') body.to = Number(button.getAttribute('data-to'))
      if (action === 'add') {
        // The door to add is chosen in the box next to the button.
        var picker = button.parentElement.querySelector('[name=add]')
        if (!picker || !picker.value) { say(msg, '先选一个要加进来的接口。', false); return }
        var parts = picker.value.split(' ')
        body.method = parts[0]
        body.path = parts.slice(1).join(' ')
      }
      post('/api/wiring/chain', body).then(function () {
        say(msg, action === 'move' ? '已挪动。' : action === 'remove' ? '已移出这条链。' : '已加入这条链。', true)
        window.setTimeout(function () { window.location.reload() }, 400)
      }).catch(function () {
        var command = 'business-graph chain ' + (action === 'move' ? 'move' : action === 'remove' ? 'rm' : 'add') +
          ' "' + chain + '" --method ' + body.method + ' --path ' + body.path
        if (action === 'move') command += ' --to ' + body.to
        fallback(msg, command)
      })
    })
  })

  // Give a step its lane.
  var lanes = document.querySelectorAll('[data-lane-save]')
  lanes.forEach(function (button) {
    button.addEventListener('click', function () {
      var chain = button.getAttribute('data-chain')
      var method = button.getAttribute('data-method')
      var path = button.getAttribute('data-path')
      var input = button.parentElement.querySelector('[name=lane]')
      var lane = input ? input.value : ''
      var msg = button.parentElement.parentElement.querySelector('.wiring-msg')
      post('/api/wiring/lane', { chain: chain, method: method, path: path, lane: lane })
        .then(function () { say(msg, '已记下泳道。', true) })
        .catch(function () {
          fallback(msg, 'business-graph describe --method ' + method + ' --path ' + path + ' --lane "' + lane + '"')
        })
    })
  })
})()
`

/** The options of the two chains, one line per step. */
function stepOptions(chains: BusinessChain[], selected: string): string {
  const options: string[] = ['<option value="">（这条链的默认一步）</option>']
  for (const chain of chains) {
    options.push(`<optgroup label="${text(chain.title || chain.name)}">`)
    for (const step of chain.steps) {
      const value = `${step.method} ${step.path}`
      options.push(
        `<option value="${text(value)}"${value === selected ? ' selected' : ''}>${step.order}. ${text(value)}</option>`,
      )
    }
    options.push('</optgroup>')
  }
  return options.join('')
}

/** The form that asks for two chains to be joined. */
function renderConnect(chains: BusinessChain[]): string {
  const options = chains
    .map((chain) => `<option value="${text(chain.name)}">${text(chain.title || chain.name)}</option>`)
    .join('')
  return (
    '<section class="wiring-section" id="wiring-connect">' +
    '<h2>连接两条业务链</h2>' +
    '<p class="wiring-hint">连接不是一步到位的：这里提交的是申请，等一个人点头才算数。' +
    '连接上以后，两条链会在图谱上连成一条，中间那一步交给对方的东西也会写下来。</p>' +
    '<form>' +
    '<div class="wiring-row">' +
    '<div class="wiring-field"><label for="w-from">从</label><select id="w-from" name="from">' + options + '</select></div>' +
    '<div class="wiring-field"><label for="w-from-entry">哪一步</label><select id="w-from-entry" name="fromEntry">' + stepOptions(chains, '') + '</select></div>' +
    '<div class="wiring-field"><label for="w-to">到</label><select id="w-to" name="to">' + options + '</select></div>' +
    '<div class="wiring-field"><label for="w-to-entry">哪一步</label><select id="w-to-entry" name="toEntry">' + stepOptions(chains, '') + '</select></div>' +
    '</div>' +
    '<div class="wiring-row">' +
    '<div class="wiring-field"><label for="w-reason">为什么是一条链</label><input id="w-reason" name="reason" type="text" placeholder="这一步的结果被那一条拿去用了"></div>' +
    '<div class="wiring-field"><label for="w-via">中间经过什么</label><input id="w-via" name="via" type="text" placeholder="表 / 文件 / 主题"></div>' +
    '</div>' +
    '<div class="wiring-row">' +
    '<div class="wiring-field"><label for="w-channel">怎么过去的</label><input id="w-channel" name="channel" type="text" placeholder="rpc / mq / http"></div>' +
    '<div class="wiring-field"><label for="w-retry">不回来看怎么办</label><input id="w-retry" name="retry" type="text" placeholder="重试 3 次 / 进重试队列"></div>' +
    '<div class="wiring-field"><label>&nbsp;</label><button class="primary" type="submit">提交连接申请</button></div>' +
    '</div>' +
    '<p class="wiring-msg" role="status"></p>' +
    '</form>' +
    '</section>'
  )
}

/** The queue of connection requests. */
function renderProposals(proposals: ChainLinkProposal[]): string {
  const pending = proposals.filter((proposal) => proposal.status === 'pending')
  const decided = proposals.filter((proposal) => proposal.status !== 'pending')
  const lines: string[] = []
  lines.push('<section class="wiring-section">')
  lines.push('<h2>连接审批</h2>')
  lines.push(
    '<p class="wiring-hint">一个人说「这两条是一回事」还不够，得有人点头。点头之后，两条链会在图谱上连起来。</p>',
  )
  if (pending.length === 0) {
    lines.push('<p class="wiring-msg">没有待审批的连接。</p>')
  } else {
    lines.push('<table class="wiring-table"><thead><tr><th>申请</th><th>为什么</th><th>怎么过去的</th><th></th></tr></thead><tbody>')
    for (const proposal of pending) {
      const from = proposal.from.product || proposal.from.method
      const to = proposal.to.product || proposal.to.method
      lines.push(
        '<tr data-proposal><td><code>' +
          text(proposal.id) +
          '</code><br>' +
          text(from) +
          ' <code>' +
          text(proposal.from.method + ' ' + proposal.from.path) +
          '</code><br>→ ' +
          text(to) +
          ' <code>' +
          text(proposal.to.method + ' ' + proposal.to.path) +
          '</code></td>' +
          '<td>' +
          text(proposal.reason) +
          (proposal.via ? `<br><span class="wiring-hint">via ${text(proposal.via)}</span>` : '') +
          '</td>' +
          '<td>' +
          text(proposal.channel || '—') +
          (proposal.retry ? `<br><span class="wiring-hint">${text(proposal.retry)}</span>` : '') +
          '</td>' +
          '<td><div class="wiring-actions">' +
          `<button type="button" data-decide="${text(proposal.id)}" data-decision="approved">通过</button>` +
          `<button type="button" class="danger" data-decide="${text(proposal.id)}" data-decision="rejected">否决</button>` +
          '</div><p class="wiring-msg" role="status"></p></td></tr>',
      )
    }
    lines.push('</tbody></table>')
  }
  if (decided.length > 0) {
    lines.push('<h2 style="margin-top:16px">已经定过的</h2>')
    lines.push('<table class="wiring-table"><thead><tr><th>申请</th><th>结果</th></tr></thead><tbody>')
    for (const proposal of decided) {
      lines.push(
        '<tr><td><code>' +
          text(proposal.id) +
          '</code><br>' +
          text(proposal.from.product || proposal.from.method) +
          ' → ' +
          text(proposal.to.product || proposal.to.method) +
          '</td><td><span class="prop-status' +
          (proposal.status === 'rejected' ? ' rejected' : '') +
          '">' +
          text(PROPOSAL_LABELS[proposal.status] ?? proposal.status) +
          '</span></td></tr>',
      )
    }
    lines.push('</tbody></table>')
  }
  lines.push('</section>')
  return lines.join('')
}

/** The chains, with the form that changes them. */
function renderChains(chains: BusinessChain[], unchained: ChainEntry[]): string {
  const lines: string[] = []
  lines.push('<section class="wiring-section">')
  lines.push('<h2>改业务链</h2>')
  lines.push(
    '<p class="wiring-hint">链的名字、说明、步骤顺序、每一步归谁负责，都是写下来的事实，不是从代码里读出来的。改了就是改了。</p>',
  )
  for (const chain of chains) {
    lines.push('<div class="wiring-chain">')
    lines.push(
      '<div class="wiring-chain-head"><h3>' +
        text(chain.title || chain.name) +
        '</h3><span class="wiring-chain-meta">' +
        text(chain.name) +
        ' · ' +
        chain.steps.length +
        ' 步</span></div>',
    )
    lines.push(
      '<form data-chain-edit="' +
        text(chain.name) +
        '" style="margin:8px 0"><div class="wiring-row">' +
        `<div class="wiring-field"><label>叫什么</label><input name="title" type="text" value="${text(chain.title)}" placeholder="业务里的叫法"></div>` +
        `<div class="wiring-field" style="flex:1 1 320px"><label>这条链是干什么的</label><input name="summary" type="text" value="${text(chain.summary)}" placeholder="一两句"></div>` +
        '<div class="wiring-field"><label>&nbsp;</label><button type="submit">记下</button></div>' +
        '</div><p class="wiring-msg" role="status"></p></form>',
    )
    for (const step of chain.steps) {
      lines.push(
        '<div class="wiring-step"><span class="wiring-step-no">' +
          step.order +
          '</span>' +
          `<code class="wiring-step-route">${text(step.method + ' ' + step.path)}</code>` +
          `<span class="wiring-step-title">${text(step.title)}</span>` +
          '<input class="wiring-step-lane" name="lane" type="text" value="' +
          text(step.lane) +
          '" placeholder="谁负责这一步">' +
          '<div class="wiring-actions">' +
          `<button type="button" data-lane-save data-chain="${text(chain.name)}" data-method="${text(step.method)}" data-path="${text(step.path)}">记下泳道</button>` +
          `<button type="button" data-step-action="move" data-to="${step.order - 1}" data-chain="${text(chain.name)}" data-method="${text(step.method)}" data-path="${text(step.path)}"${step.order <= 1 ? ' disabled' : ''}>上移</button>` +
          `<button type="button" data-step-action="move" data-to="${step.order + 1}" data-chain="${text(chain.name)}" data-method="${text(step.method)}" data-path="${text(step.path)}"${step.order >= chain.steps.length ? ' disabled' : ''}>下移</button>` +
          `<button type="button" class="danger" data-step-action="remove" data-chain="${text(chain.name)}" data-method="${text(step.method)}" data-path="${text(step.path)}">移出</button>` +
          '</div></div>',
      )
    }
    if (unchained.length > 0) {
      lines.push('<div class="wiring-step"><span class="wiring-step-no">+</span>')
      lines.push('<select name="add" class="wiring-step-lane">')
      for (const entry of unchained) {
        lines.push(
          `<option value="${text(entry.method + ' ' + entry.path)}">${text(entry.method + ' ' + entry.path)}</option>`,
        )
      }
      lines.push('</select>')
      lines.push(
        `<button type="button" data-step-action="add" data-chain="${text(chain.name)}" data-method="" data-path="">加入这条链</button>`,
      )
      lines.push('</div>')
    }
    lines.push('<p class="wiring-msg" role="status"></p>')
    lines.push('</div>')
  }
  lines.push('</section>')
  return lines.join('')
}

/**
 * Render the wiring desk.
 *
 * The page carries the chains inside the document itself, so it can be read
 * without a server; the buttons then fall back to the command line.
 */
export function renderWiringHtml(view: WiringView, options: { title?: string } = {}): string {
  const chains = view.chains ?? []
  const unchained = view.unchained ?? []
  const proposals = view.proposals ?? []
  const title = options.title ?? '连线台 · 人工连接业务链'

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
<div class="wiring">
  <div class="wiring-head">
    <div>
      <h1>${escapeHtml(title)}</h1>
      <p>连接业务链、改链的名字和顺序、给每一步定责任方 —— 这些都是人写的决定。</p>
    </div>
    <div><a href="./index.html">← 回到图谱</a></div>
  </div>
  ${renderConnect(chains)}
  ${renderProposals(proposals)}
  ${renderChains(chains, unchained)}
</div>
<script>
${SCRIPT}
</script>
</body>
</html>
`
}
