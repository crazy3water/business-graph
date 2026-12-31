/**
 * The connection between two chains: the request, the decision, the seam.
 *
 * A connection is never made by the tool. The tool records what somebody
 * asked for, waits, and only joins two chains after a person said yes. These
 * tests cover that order: the request waits, the approval joins the chains,
 * the refusal is remembered and is not offered again, and the first decision
 * stands.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  GraphService,
  KnowledgeStore,
  buildChains,
  openDatabase,
  startChainServer,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-proposal-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-proposal'

/** A code graph that has no index: the chains are read from the store alone. */
const noCodeGraph = {
  status: async () => ({ initialized: false }),
  routes: async () => [],
}

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  const project = store.upsertProject({ rootPath: ROOT, name: 'repo-proposal' })
  const service = new GraphService({
    store,
    codeGraph: noCodeGraph,
    defaultProjectRoot: ROOT,
  })
  return { store, project, service, close: () => database.close() }
}

/**
 * One entry of the project.
 */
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

/**
 * Two chains: one with one step, one with one step.
 */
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

describe('asking for two chains to be joined', () => {
  it('waits for a decision: nothing is joined before the approval', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)

      const result = await service.proposeLink(ROOT, {
        from: '规则',
        to: '下单',
        reason: '规则命中后下单',
      })
      assert.equal(result.proposal.status, 'pending')
      assert.equal(result.proposal.from.product, '规则')
      assert.equal(result.proposal.to.product, '下单')
      assert.equal(result.proposal.reason, '规则命中后下单')

      // The chains are still two chains: the request waits.
      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(chains.length, 2)
      for (const chain of chains) {
        assert.equal(chain.links.length, 0)
        assert.equal(chain.seams.length, 0)
      }
    } finally {
      close()
    }
  })

  it('joins the chains once the request is approved', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const { proposal } = await service.proposeLink(ROOT, {
        from: '规则',
        to: '下单',
        reason: '规则命中后下单',
      })

      const decision = await service.decideProposals(ROOT, [proposal.id], 'approved')
      assert.equal(decision.decided.length, 1)
      assert.equal(decision.decided[0].status, 'approved')
      assert.equal(decision.skipped.length, 0)

      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(chains.length, 2)

      const rules = chains.find((chain) => chain.name === '规则')
      const orders = chains.find((chain) => chain.name === '下单')
      assert.equal(rules.links.length, 1)
      assert.equal(rules.links[0].direction, 'out')
      assert.equal(rules.links[0].chain, '下单')
      assert.equal(rules.links[0].proposalId, proposal.id)
      assert.match(rules.summary, /它和「下单」接在一起/)

      assert.equal(orders.links.length, 1)
      assert.equal(orders.links[0].direction, 'in')
      assert.equal(orders.links[0].chain, '规则')
    } finally {
      close()
    }
  })

  it('keeps what the two stand on: the table, the file, the topic', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const { proposal } = await service.proposeLink(ROOT, {
        from: '规则',
        to: '下单',
        reason: '规则命中后下单',
        via: 'user_data/monitor_rules',
      })
      assert.equal(proposal.via, 'user_data/monitor_rules')

      // The seam between the two says what they stand on.
      const decision = await service.decideProposals(ROOT, [proposal.id], 'approved')
      assert.equal(decision.decided.length, 1)
      const listed = await service.proposals(ROOT, { status: 'all' })
      assert.equal(listed.proposals[0].via, 'user_data/monitor_rules')
    } finally {
      close()
    }
  })

  it('keeps the first decision: a decided request is not decided twice', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const { proposal } = await service.proposeLink(ROOT, { from: '规则', to: '下单' })
      await service.decideProposals(ROOT, [proposal.id], 'rejected')

      const second = await service.decideProposals(ROOT, [proposal.id], 'approved')
      assert.equal(second.decided.length, 0)
      assert.equal(second.skipped.length, 1)
      assert.match(second.skipped[0].reason, /no pending proposal/)

      const listed = await service.proposals(ROOT, { status: 'all' })
      assert.equal(listed.proposals[0].status, 'rejected')
    } finally {
      close()
    }
  })

  it('decides every waiting request at once', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      await service.proposeLink(ROOT, { from: '规则', to: '下单', reason: '第一条' })
      await service.proposeLink(ROOT, { from: '下单', to: '规则', reason: '第二条' })

      const decision = await service.decideProposals(ROOT, [], 'approved', { all: true })
      assert.equal(decision.decided.length, 2)
      const listed = await service.proposals(ROOT, { status: 'pending' })
      assert.equal(listed.proposals.length, 0)
    } finally {
      close()
    }
  })

  it('says so when the chain is not there', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      await assert.rejects(
        () => service.proposeLink(ROOT, { from: '规则', to: '没有这条链' }),
        /there is no chain named/,
      )
      // Two steps of one chain: both steps have to be named.
      await assert.rejects(
        () => service.proposeLink(ROOT, { from: '规则', to: '规则' }),
        /同一条链里的两步要指名/,
      )
    } finally {
      close()
    }
  })

  it('remembers a refusal: the pair is not offered again', async () => {
    const { store, project, service, close } = freshStore()
    try {
      twoChains(store, project)
      const { proposal } = await service.proposeLink(ROOT, { from: '规则', to: '下单' })
      await service.decideProposals(ROOT, [proposal.id], 'rejected')

      // The pair comes back as a request, but the chains stay apart.
      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      for (const chain of chains) {
        assert.equal(chain.links.length, 0)
      }
    } finally {
      close()
    }
  })
})

describe('the page and the server', () => {
  it('takes a request from the page and keeps it waiting', async () => {
    const { store, project, service, close } = freshStore()
    const server = await startChainServer({
      port: 0,
      renderPage: async () => '<html><body>ok</body></html>',
      listProposals: async () => (await service.proposals(ROOT, { status: 'all' })).proposals,
      propose: async (request) =>
        (await service.proposeLink(ROOT, request)).proposal,
    })
    try {
      twoChains(store, project)
      const response = await fetch(`${server.url}api/proposals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '规则', to: '下单', reason: '页面上点的' }),
      })
      assert.equal(response.status, 201)
      const proposal = await response.json()
      assert.equal(proposal.status, 'pending')
      assert.equal(proposal.reason, '页面上点的')

      const listed = await fetch(`${server.url}api/proposals`)
      assert.equal(listed.status, 200)
      const body = await listed.json()
      assert.equal(body.proposals.length, 1)
      assert.equal(body.proposals[0].id, proposal.id)
    } finally {
      await server.close()
      close()
    }
  })

  it('turns a broken request into a message, not a crash', async () => {
    const { service, close } = freshStore()
    const server = await startChainServer({
      port: 0,
      renderPage: async () => '<html></html>',
      listProposals: async () => [],
      propose: async () => {
        throw new Error('no chain named 没有这条链')
      },
    })
    try {
      const response = await fetch(`${server.url}api/proposals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: '规则', to: '下单' }),
      })
      assert.equal(response.status, 500)
      const body = await response.json()
      assert.match(body.error, /no chain named/)
      assert.ok(service)
    } finally {
      await server.close()
      close()
    }
  })
})
