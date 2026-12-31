/**
 * The two diagrams of a chain, and the page that folds them away.
 *
 * A chain is read three ways: the swimlane for the order, the responsibility
 * and the places the code forks; the sequence for the way the steps talk to
 * each other; the steps and rules for what is written down.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { renderChainViewHtml } from '../lib/index.js'
import { renderSequence, renderSwimlane } from '../lib/diagram.js'
import { moduleOf } from '../lib/chain.js'

/**
 * A chain of two steps in two lanes, with a branch in the first one and a
 * written relation between the two.
 */
function chain() {
  return {
    id: 'p1:chain:监控中心',
    projectId: 'p1',
    name: '监控中心',
    title: '监控中心',
    summary: '写下规则，然后读出来。',
    composed: true,
    steps: [
      {
        order: 1,
        method: 'POST',
        path: '/api/monitor-rules',
        title: '保存监控规则',
        summary: '',
        product: '监控中心',
        status: 'confirmed',
        lane: '交易台',
        laneSource: 'written',
        branches: [
          {
            id: 'd1',
            file: 'backend/app/api/monitor_rules.py',
            line: 265,
            kind: 'if',
            text: 'if not account.active:',
            condition: 'not account.active',
            importance: 0.8,
            reasons: ['if'],
          },
        ],
        chain: [],
        rules: [],
        gaps: [],
      },
      {
        order: 2,
        method: 'GET',
        path: '/api/monitor-rules',
        title: '读取监控规则',
        summary: '',
        product: '监控中心',
        status: 'confirmed',
        lane: '监控服务',
        laneSource: 'module',
        branches: [],
        chain: [],
        rules: [],
        gaps: [],
        linkIn: {
          kind: 'link',
          detail: '写进去的规则下一次被读出来',
          via: 'user_data/monitor_rules',
          channel: 'rpc',
          retry: '重试 3 次',
          status: 'confirmed',
        },
      },
    ],
    seams: [],
    links: [],
    files: [],
    gaps: [],
  }
}

describe('the swimlane', () => {
  it('puts every step in the row of its own lane', () => {
    const svg = renderSwimlane(chain(), 'test')
    assert.match(svg, /<svg class="swimlane"/)
    // Two lanes, two rows.
    assert.match(svg, /交易台/)
    assert.match(svg, /监控服务/)
    // The step of the first lane is drawn in the first row.
    assert.match(svg, /保存监控规则/)
    assert.match(svg, /读取监控规则/)
  })

  it('says where the code forks', () => {
    const svg = renderSwimlane(chain(), 'test')
    assert.match(svg, /分支 1 · if/)
  })

  it('says when a lane was only read from the code', () => {
    const svg = renderSwimlane(chain(), 'test')
    assert.match(svg, /按模块/)
  })

  it('reads the lane off the name of the file the code lives in', () => {
    // The name of the file answers "who looks after this step" better than
    // the folder does: everything under backend/app/api would share one row.
    assert.equal(moduleOf('backend/app/api/monitor_rules.py'), 'monitor_rules')
    assert.equal(moduleOf('backend/app/api/alerts.py'), 'alerts')
    // A file that only holds the folder does not name the area.
    assert.equal(moduleOf('backend/app/api/__init__.py'), 'api')
    assert.equal(moduleOf(''), '')
    assert.equal(moduleOf(undefined), '')
  })

  it('draws an arrow from every step to the next one', () => {
    const svg = renderSwimlane(chain(), 'test')
    assert.match(svg, /marker-end="url\(#test-arrow\)"/)
  })

  it('never lets the text of a customer become markup', () => {
    const one = chain()
    one.steps[0].title = '<script>alert(1)</script>'
    const svg = renderSwimlane(one, 'test')
    assert.equal(svg.includes('<script>'), false)
    assert.match(svg, /&lt;script&gt;/)
  })
})

describe('the sequence', () => {
  it('gives every lane a life line and every step a message', () => {
    const svg = renderSequence(chain(), 'test')
    assert.match(svg, /<svg class="sequence"/)
    assert.match(svg, /交易台/)
    assert.match(svg, /监控服务/)
    assert.match(svg, /读取监控规则/)
  })

  it('says how the two talk to each other, and what happens when it does not come back', () => {
    const svg = renderSequence(chain(), 'test')
    assert.match(svg, /rpc/)
    assert.match(svg, /via user_data\/monitor_rules/)
    assert.match(svg, /重试 3 次/)
  })
})

describe('the chain axis', () => {
  it('folds every chain away, so a project with many chains is not a wall', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /<details class="chain-card"/)
    assert.match(html, /<summary class="chain-head">/)
    assert.match(html, /全部展开/)
    assert.match(html, /全部收起/)
  })

  it('offers the three ways of reading a chain', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /泳道流程图/)
    assert.match(html, /交互时序图/)
    assert.match(html, /步骤与规则/)
    assert.match(html, /class="swimlane"/)
    assert.match(html, /class="sequence"/)
  })

  it('shows the lane of every step and where it came from', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /class="step-lane">交易台</)
    assert.match(html, /监控服务（按模块）/)
  })

  it('shows the branches of a step', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /class="step-branches"/)
    assert.match(html, /backend\/app\/api\/monitor_rules\.py:265/)
    assert.match(html, /not account\.active/)
  })

  it('shows how a step hands over to the next one', () => {
    const html = renderChainViewHtml({ chains: [chain()], unchained: [], candidates: [] })
    assert.match(html, /写进去的规则下一次被读出来/)
    assert.match(html, /rpc/)
    assert.match(html, /重试 3 次/)
  })

  it('never lets the text of a customer become markup', () => {
    const one = chain()
    one.title = '<script>alert(1)</script>'
    one.steps[0].summary = '<img src=x onerror=alert(2)>'
    const html = renderChainViewHtml({ chains: [one], unchained: [], candidates: [] })
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.equal(html.includes('<img src=x'), false)
  })
})
