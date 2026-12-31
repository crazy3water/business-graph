/**
 * The wiring desk: the page where a person joins the chains by hand.
 *
 * Everything the desk can do is also possible from the command line; the desk
 * is the same thing with a form in front of it. These tests cover the page
 * itself and the four doors it talks to.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  GraphService,
  KnowledgeStore,
  openDatabase,
  renderWiringHtml,
  startChainServer,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-wiring-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-wiring'

/** A code graph that has no index: the chains are read from the store alone. */
const noCodeGraph = {
  status: async () => ({ initialized: false }),
  routes: async () => [],
}

/** A fresh store on a fresh database, with one project registered. */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  const project = store.upsertProject({ rootPath: ROOT, name: 'repo-wiring' })
  const service = new GraphService({
    store,
    codeGraph: noCodeGraph,
    defaultProjectRoot: ROOT,
  })
  return { store, project, service, close: () => database.close() }
}

/** One entry of the project. */
function entry(store, project, overrides) {
  return store.saveProfile({
    projectId: project.id,
    method: 'GET',
    path: '/api/thing',
    title: '一个接口',
    summary: '接口的说明',
    status: 'confirmed',
    ...overrides,
  })
}

/** Two chains: one with one step, one with one step. */
function twoChains(store, project) {
  entry(store, project, {
    method: 'GET',
    path: '/api/rules',
    title: '读取规则',
    product: '规则',
  })
  entry(store, project, {
    method: 'POST',
    path: '/api/orders',
    title: '下单',
    product: '下单',
  })
}

/** A chain with two steps, as the desk would show it. */
function chain() {
  return {
    id: 'p1:chain:规则',
    projectId: 'p1',
    name: '规则',
    title: '规则',
    summary: '读规则。',
    composed: true,
    steps: [
      {
        order: 1,
        method: 'GET',
        path: '/api/rules',
        title: '读取规则',
        summary: '',
        product: '规则',
        status: 'confirmed',
        lane: '交易台',
        laneSource: 'written',
        branches: [],
        chain: [],
        rules: [],
        gaps: [],
      },
      {
        order: 2,
        method: 'POST',
        path: '/api/rules',
        title: '保存规则',
        summary: '',
        product: '规则',
        status: 'confirmed',
        lane: '交易台',
        laneSource: 'written',
        branches: [],
        chain: [],
        rules: [],
        gaps: [],
      },
    ],
    seams: [],
    links: [],
    files: [],
    gaps: [],
  }
}

describe('the wiring desk', () => {
  it('asks which two chains to join, and why', () => {
    const html = renderWiringHtml({ chains: [chain()], unchained: [], proposals: [] })
    assert.match(html, /连线台/)
    assert.match(html, /连接两条业务链/)
    assert.match(html, /name="from"/)
    assert.match(html, /name="to"/)
    assert.match(html, /name="reason"/)
    assert.match(html, /name="via"/)
    assert.match(html, /name="channel"/)
    assert.match(html, /name="retry"/)
    // The steps of every chain can be picked, so a link can name the door.
    assert.match(html, /name="fromEntry"/)
    assert.match(html, /name="toEntry"/)
  })

  it('offers to change the name, the summary and the order of a chain', () => {
    const html = renderWiringHtml({ chains: [chain()], unchained: [], proposals: [] })
    assert.match(html, /data-chain-edit="规则"/)
    assert.match(html, /name="title"/)
    assert.match(html, /name="summary"/)
    assert.match(html, /data-step-action="move"/)
    assert.match(html, /data-step-action="remove"/)
    assert.match(html, /data-lane-save/)
  })

  it('shows the requests that wait for a decision', () => {
    const html = renderWiringHtml({
      chains: [chain()],
      unchained: [],
      proposals: [
        {
          id: 'p-1',
          projectId: 'p1',
          kind: 'chain-link',
          from: { method: 'GET', path: '/api/rules', product: '规则' },
          to: { method: 'POST', path: '/api/orders', product: '下单' },
          reason: '规则命中后下单',
          via: 'user_data/rules',
          channel: 'rpc',
          retry: '重试 3 次',
          evidence: [],
          status: 'pending',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    })
    assert.match(html, /连接审批/)
    assert.match(html, /规则命中后下单/)
    assert.match(html, /rpc/)
    assert.match(html, /data-decide="p-1"/)
    assert.match(html, /data-decision="approved"/)
    assert.match(html, /data-decision="rejected"/)
  })

  it('never lets the text of a customer become markup', () => {
    const one = chain()
    one.title = '<script>alert(1)</script>'
    const html = renderWiringHtml({ chains: [one], unchained: [], proposals: [] })
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.match(html, /&lt;script&gt;/)
  })
})

describe('the doors of the wiring desk', () => {
  it('serves the desk', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const server = await startChainServer({
        port: 0,
        renderPage: async () => '<html></html>',
        renderWiring: async () => renderWiringHtml({ chains: [], unchained: [], proposals: [] }),
        listProposals: async () => [],
        propose: async () => {
          throw new Error('not used here')
        },
      })
      try {
        const response = await fetch(new URL('/wiring', server.url))
        assert.equal(response.status, 200)
        assert.match(await response.text(), /连线台/)
      } finally {
        await server.close()
      }
    } finally {
      close()
    }
  })

  it('decides a request', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const { proposal } = await service.proposeLink(ROOT, {
        from: '规则',
        to: '下单',
        reason: '规则命中后下单',
      })

      const server = await startChainServer({
        port: 0,
        renderPage: async () => '<html></html>',
        listProposals: async () => (await service.proposals(ROOT, { status: 'all' })).proposals,
        propose: async () => {
          throw new Error('not used here')
        },
        decide: async (id, decision) => {
          await service.decideProposals(ROOT, [id], decision)
        },
      })
      try {
        const response = await fetch(new URL('/api/proposals/decide', server.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: proposal.id, decision: 'approved' }),
        })
        assert.equal(response.status, 200)
        const body = await response.json()
        assert.equal(body.status, 'approved')

        const listed = await service.proposals(ROOT, { status: 'all' })
        assert.equal(listed.proposals[0].status, 'approved')
      } finally {
        await server.close()
      }
    } finally {
      close()
    }
  })

  it('changes a chain and gives a step its lane', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const server = await startChainServer({
        port: 0,
        renderPage: async () => '<html></html>',
        listProposals: async () => [],
        propose: async () => {
          throw new Error('not used here')
        },
        editChain: async (request) => {
          if (request.action === 'set') {
            await service.chainSet(ROOT, {
              name: request.chain,
              title: request.title,
              summary: request.summary,
            })
            return
          }
          const step = { name: request.chain, method: request.method ?? '', path: request.path ?? '' }
          if (request.action === 'move') {
            await service.chainMove(ROOT, { ...step, to: request.to ?? 1 })
            return
          }
          if (request.action === 'remove') {
            await service.chainRemove(ROOT, step)
            return
          }
          await service.chainAdd(ROOT, { ...step, at: request.at })
        },
        setLane: async (request) => {
          service.describe(ROOT, {
            method: request.method,
            path: request.path,
            lane: request.lane,
          })
        },
      })
      try {
        const renamed = await fetch(new URL('/api/wiring/chain', server.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'set',
            chain: '规则',
            title: '规则链',
            summary: '读规则，然后写规则。',
          }),
        })
        assert.equal(renamed.status, 200)

        const lane = await fetch(new URL('/api/wiring/lane', server.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chain: '规则',
            method: 'GET',
            path: '/api/rules',
            lane: '交易台',
          }),
        })
        assert.equal(lane.status, 200)

        const profile = await store.getProfileByRoute(project.id, 'GET', '/api/rules')
        // The lane is a fact about the door itself.
        assert.equal(profile.lane, '交易台')
        // The name of the chain is a fact about the chain, not about the door.
        const saved = store.getChain(project.id, '规则')
        assert.equal(saved.title, '规则链')
        assert.equal(saved.summary, '读规则，然后写规则。')
        assert.equal(profile.title, '读取规则')
      } finally {
        await server.close()
      }
    } finally {
      close()
    }
  })

  it('says no when the request does not make sense', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const server = await startChainServer({
        port: 0,
        renderPage: async () => '<html></html>',
        listProposals: async () => [],
        propose: async () => {
          throw new Error('not used here')
        },
      })
      try {
        const response = await fetch(new URL('/api/wiring/lane', server.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'GET' }),
        })
        assert.equal(response.status, 404)
      } finally {
        await server.close()
      }
    } finally {
      close()
    }
  })
})
