/**
 * The chain axis: the page a person reads when they want to see one thing.
 *
 * The renderer writes plain HTML, so what matters here is that the seams,
 * the rules and the gaps are all there, and that nothing the customer wrote
 * can become markup.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { renderChainViewHtml } from '../lib/index.js'

/**
 * A chain with two steps and one seam between them.
 */
function chain() {
  return {
    id: 'p1:chain:监控规则',
    projectId: 'p1',
    name: '监控规则',
    summary: '监控规则：POST /api/monitor-rules → GET /api/monitor-rules。',
    steps: [
      {
        order: 1,
        method: 'POST',
        path: '/api/monitor-rules',
        title: '保存监控规则',
        summary: '把一条规则写进存储。',
        product: '监控规则',
        status: 'confirmed',
        chain: [
          { symbol: 'save_rule', file: 'backend/app/api/monitor_rules.py', line: 265, role: 'handler' },
          { symbol: 'save_one', file: 'backend/app/strategy/monitor_rules.py', line: 101, role: 'service' },
        ],
        rules: [
          {
            id: 'r1',
            title: '冻结账户拒单',
            statement: '账户状态不是 active 时拒绝新建订单。',
            kind: 'business',
            evidence: [{ file: 'backend/app/strategy/paper.py', line: 362 }],
          },
        ],
        gaps: [{ kind: 'no_rules', message: '这个接口还没有业务规则。', action: '写一条。' }],
      },
      {
        order: 2,
        method: 'GET',
        path: '/api/monitor-rules',
        title: '',
        summary: '',
        product: '监控规则',
        status: 'draft',
        seamIn: {
          kind: 'data',
          detail: 'POST /api/monitor-rules 写进 user_data/monitor_rules，GET /api/monitor-rules 把它读出来',
          source: { kind: 'file', name: 'user_data/monitor_rules' },
          mode: 'read',
          site: { file: 'backend/app/api/monitor_rules.py', line: 347 },
          status: 'confirmed',
        },
        chain: [],
        rules: [],
        gaps: [],
      },
    ],
    seams: [
      {
        kind: 'data',
        detail: 'POST 写，GET 读',
        source: { kind: 'file', name: 'user_data/monitor_rules' },
        mode: 'read',
        site: { file: 'backend/app/api/monitor_rules.py', line: 347 },
        status: 'confirmed',
      },
    ],
    files: ['backend/app/api/monitor_rules.py'],
    gaps: [],
  }
}

describe('the chain axis', () => {
  it('puts the steps of a chain in a lane', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /监控规则/)
    assert.match(html, /POST/)
    assert.match(html, /\/api\/monitor-rules/)
    assert.match(html, /save_rule/)
  })

  it('shows the seam that joins two steps', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /seam-data/)
    assert.match(html, /user_data\/monitor_rules/)
    assert.match(html, /backend\/app\/api\/monitor_rules\.py:347/)
  })

  it('shows the rules and what is still missing', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /冻结账户拒单/)
    assert.match(html, /这个接口还没有业务规则/)
  })

  it('lists the pairs that are not joined yet', () => {
    const html = renderChainViewHtml({
      chains: [],
      unchained: [],
      candidates: [
        {
          id: 'code:a|b',
          kind: 'code',
          reason: '两个接口都动到了 backend/app/api/paper.py。',
          action: '给它们同一个 product。',
          from: { method: 'GET', path: '/api/paper/overview', title: '', product: '' },
          to: { method: 'POST', path: '/api/paper/orders', title: '', product: '' },
          site: { file: 'backend/app/api/paper.py', line: 28 },
          status: 'candidate',
          products: { from: '', to: '' },
        },
      ],
    })
    assert.match(html, /还没接上的接口对/)
    assert.match(html, /\/api\/paper\/overview/)
    assert.match(html, /↔/)
  })

  it('says which entries belong to no chain', () => {
    const html = renderChainViewHtml({
      chains: [],
      unchained: [{ method: 'GET', path: '/analysis', title: '', product: '' }],
      candidates: [],
    })
    assert.match(html, /还没归入任何业务链/)
    assert.match(html, /\/analysis/)
  })

  it('never lets the text of a customer become markup', () => {
    const one = chain()
    one.name = '<script>alert(1)</script>'
    one.steps[0].title = '<img src=x onerror=alert(2)>'
    const html = renderChainViewHtml({ chains: [one], unchained: [], candidates: [] })
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.equal(html.includes('<img src=x'), false)
    assert.match(html, /&lt;script&gt;/)
  })
})
