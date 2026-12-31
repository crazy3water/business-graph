/**
 * The handover between two steps of a chain that was written down.
 *
 * Writing a chain down says which door comes first. It does not say what the
 * first door hands to the second one — that only somebody who read the code
 * knows. These tests cover the asking: the pair is reported, the command that
 * writes the reason down is printed next to it, and once the reason is
 * written the chain shows it and stops asking.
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
  renderChainViewHtml,
  startChainServer,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-reason-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-reason'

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
  const project = store.upsertProject({ rootPath: ROOT, name: 'repo-reason' })
  const service = new GraphService({
    store,
    codeGraph: noCodeGraph,
    defaultProjectRoot: ROOT,
  })
  return { store, project, service, close: () => database.close() }
}

/**
 * One door of the project, carrying the name of a chain.
 */
function door(store, project, overrides) {
  return store.saveProfile({
    projectId: project.id,
    method: 'GET',
    path: '/api/thing',
    title: '一个接口',
    summary: '接口的说明',
    status: 'confirmed',
    product: '订单',
    ...overrides,
  })
}

/**
 * A chain of two doors, written down by a person.
 */
async function writtenChain(store, project, service) {
  door(store, project, { method: 'POST', path: '/api/orders' })
  door(store, project, { method: 'GET', path: '/api/orders' })
  await service.chainCreate(ROOT, { name: '订单' })
}

describe('the handover between two steps of a written chain', () => {
  it('reports the pair of steps that stand next to each other without a reason', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)

      const result = await service.seams(ROOT)

      const asked = result.candidates.filter((candidate) => candidate.kind === 'no_reason')
      assert.equal(asked.length, 1)
      assert.equal(asked[0].from.path, '/api/orders')
      assert.equal(asked[0].to.path, '/api/orders')
      assert.equal(asked[0].from.method, 'POST')
      assert.equal(asked[0].to.method, 'GET')
      assert.match(asked[0].reason, /顺序是写定的/)
      // The answer is written next to the question.
      assert.match(asked[0].action, /propose link "订单"/)
      // And the request itself is carried along, ready to be sent.
      assert.deepEqual(asked[0].proposal, {
        from: '订单',
        to: '订单',
        from_entry: { method: 'POST', path: '/api/orders' },
        to_entry: { method: 'GET', path: '/api/orders' },
      })
      assert.match(asked[0].action, /--from-method POST/)
      assert.match(asked[0].action, /--to-method GET/)
    } finally {
      close()
    }
  })

  it('stops asking once the reason is written down', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)

      const proposal = await service.proposeLink(ROOT, {
        from: '订单',
        to: '订单',
        fromEntry: { method: 'POST', path: '/api/orders' },
        toEntry: { method: 'GET', path: '/api/orders' },
        reason: '写进去的那条订单，被读出来给人看',
        actor: 'test',
      })
      await service.decideProposals(ROOT, [proposal.proposal.id], 'approved')

      const seams = await service.seams(ROOT)
      assert.equal(seams.candidates.filter((candidate) => candidate.kind === 'no_reason').length, 0)

      const chains = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })
      const chain = chains.find((entry) => entry.name === '订单')
      assert.equal(chain.steps[1].linkIn.detail, '写进去的那条订单，被读出来给人看')
      assert.equal(chain.steps[1].linkIn.kind, 'link')
    } finally {
      close()
    }
  })

  it('does not ask about a pair that was refused', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)

      const proposal = await service.proposeLink(ROOT, {
        from: '订单',
        to: '订单',
        fromEntry: { method: 'POST', path: '/api/orders' },
        toEntry: { method: 'GET', path: '/api/orders' },
        reason: '它们是两件事',
        actor: 'test',
      })
      await service.decideProposals(ROOT, [proposal.proposal.id], 'rejected')

      const seams = await service.seams(ROOT)
      assert.equal(seams.candidates.filter((candidate) => candidate.kind === 'no_reason').length, 0)
    } finally {
      close()
    }
  })

  it('says nothing about a chain whose order was worked out', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      door(store, project, { method: 'GET', path: '/api/orders' })

      const seams = await service.seams(ROOT)

      assert.equal(seams.candidates.filter((candidate) => candidate.kind === 'no_reason').length, 0)
    } finally {
      close()
    }
  })
})

describe('the page that asks for the reason', () => {
  it('offers a place to write it between two steps', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)
      const chains = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })
      const seams = await service.seams(ROOT)

      const html = renderChainViewHtml({
        chains,
        unchained: [],
        candidates: seams.candidates,
      })

      assert.match(html, /seam-write/)
      assert.match(html, /还没写为什么/)
      assert.match(html, /data-from-method="POST"/)
      assert.match(html, /data-to-method="GET"/)
      assert.match(html, /data-chain="订单"/)
    } finally {
      close()
    }
  })

  it('shows the reason once it is written down', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)
      const proposal = await service.proposeLink(ROOT, {
        from: '订单',
        to: '订单',
        fromEntry: { method: 'POST', path: '/api/orders' },
        toEntry: { method: 'GET', path: '/api/orders' },
        reason: '写进去的那条订单，被读出来给人看',
        actor: 'test',
      })
      await service.decideProposals(ROOT, [proposal.proposal.id], 'approved')
      const chains = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })

      const html = renderChainViewHtml({ chains, unchained: [], candidates: [] })

      assert.doesNotMatch(html, /seam-write/)
      assert.match(html, /写进去的那条订单，被读出来给人看/)
    } finally {
      close()
    }
  })
})

describe('the door the page posts to', () => {
  it('takes the two steps and the reason', async () => {
    const { store, project, service, close } = freshStore()
    try {
      await writtenChain(store, project, service)

      const server = await startChainServer({
        port: 0,
        renderPage: async () => '<html></html>',
        listProposals: async () => [],
        propose: async (request) =>
          service.proposeLink(ROOT, {
            from: request.from,
            to: request.to,
            fromEntry: request.fromEntry,
            toEntry: request.toEntry,
            reason: request.reason,
            via: request.via,
            evidence: request.evidence ?? [],
            actor: 'page',
          }).then((result) => result.proposal),
      })

      try {
        const response = await fetch(new URL('/api/proposals', server.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: '订单',
            to: '订单',
            fromEntry: { method: 'POST', path: '/api/orders' },
            toEntry: { method: 'GET', path: '/api/orders' },
            reason: '写进去的那条订单，被读出来给人看',
            via: 'user_data/orders',
          }),
        })
        assert.equal(response.status, 201)
        const proposal = await response.json()
        assert.equal(proposal.from.method, 'POST')
        assert.equal(proposal.to.method, 'GET')
        assert.equal(proposal.reason, '写进去的那条订单，被读出来给人看')
        assert.equal(proposal.via, 'user_data/orders')
        assert.equal(proposal.status, 'pending')
      } finally {
        await server.close()
      }
    } finally {
      close()
    }
  })
})
