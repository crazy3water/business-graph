/**
 * The business chain: the entries of one product, in the order the seams give.
 *
 * A chain is not stored. It is what the profiles look like when they are read
 * together: two entries that carry the same product name belong to one
 * chain, and a relation between them — one reaching the other in the code,
 * or one a person decided on — decides which comes first. These tests cover
 * that reading — the order, the seam, the gaps that say what is still
 * unknown — and the pairs the tool reports as "these look like one chain but
 * nothing joins them yet".
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  KnowledgeStore,
  buildChains,
  buildSeamCandidates,
  openDatabase,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-chain-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-chain'

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  const project = store.upsertProject({ rootPath: ROOT, name: 'repo-chain' })
  return { store, project, close: () => database.close() }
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

describe('reading the business chains of a project', () => {
  it('puts the entries of one product into one chain', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, {
        method: 'GET',
        path: '/api/monitor-rules',
        title: '读取监控规则',
        product: '监控规则',
      })
      entry(store, project, {
        method: 'POST',
        path: '/api/monitor-rules',
        title: '写入监控规则',
        product: '监控规则',
      })

      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      assert.equal(chains.length, 1)
      const chain = chains[0]
      assert.equal(chain.name, '监控规则')
      assert.equal(chain.steps.length, 2)
      // Nothing joins the two steps yet, so the order falls back to the order
      // the business happens in: it writes, then it reads.
      assert.equal(chain.steps[0].method, 'POST')
      assert.equal(chain.steps[1].method, 'GET')
      assert.equal(chain.steps[0].seamIn, undefined)
      assert.equal(chain.steps[1].seamIn, undefined)
    } finally {
      close()
    }
  })

  it('reads a chain whose seams do not decide the order in the order the business happens', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, { method: 'DELETE', path: '/api/thing', title: '删除', product: '一件事' })
      entry(store, project, { method: 'GET', path: '/api/thing', title: '读取', product: '一件事' })
      entry(store, project, { method: 'POST', path: '/api/thing', title: '保存', product: '一件事' })

      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      // It writes, then it reads, and it deletes last: a chain reads like a
      // piece of business instead of like an index of paths.
      assert.deepEqual(
        chains[0].steps.map((step) => step.method),
        ['POST', 'GET', 'DELETE'],
      )
    } finally {
      close()
    }
  })

  it('leaves an entry without a product outside every chain', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, { path: '/api/loose', title: '没有归类的接口' })
      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(chains.length, 0)
    } finally {
      close()
    }
  })

  it('says what it does not know: a chain without a seam says so', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, {
        path: '/api/a',
        title: '第一步',
        product: '一件事',
      })
      entry(store, project, {
        path: '/api/b',
        title: '第二步',
        product: '一件事',
      })

      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      assert.equal(chains.length, 1)
      const chain = chains[0]
      assert.equal(chain.steps.length, 2)
      assert.equal(chain.steps[1].seamIn, undefined)
      const gap = chain.steps[1].gaps.find((entry) => entry.kind === 'no_seam')
      assert.ok(gap, 'the step without a seam must say so')
      assert.match(gap.message, /没有找到缝/)
      assert.ok(gap.action.length > 0, 'a gap must say what would close it')
    } finally {
      close()
    }
  })

  it('keeps the code chain of a step as the raw material of the chain', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, {
        path: '/api/a',
        title: '第一步',
        product: '一件事',
        chain: [
          { symbol: 'handler', file: 'backend/app/a.py', line: 10, role: 'handler' },
          { symbol: 'service', file: 'backend/app/service.py', line: 20, role: 'service' },
        ],
      })

      const chains = await buildChains({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      assert.equal(chains[0].steps[0].chain.length, 2)
      assert.equal(chains[0].steps[0].chain[1].symbol, 'service')
      assert.ok(chains[0].files.includes('backend/app/service.py'))
    } finally {
      close()
    }
  })
})

describe('the pairs that look like one chain but are not joined yet', () => {
  it('reports two entries of one chain that stand next to each other in the code', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, {
        method: 'POST',
        path: '/api/a',
        title: '第一步',
        product: '一件事',
        chain: [{ symbol: 'save', file: 'backend/app/one_thing.py', line: 10, role: 'handler' }],
      })
      entry(store, project, {
        method: 'GET',
        path: '/api/b',
        title: '第二步',
        product: '一件事',
        chain: [{ symbol: 'load', file: 'backend/app/one_thing.py', line: 30, role: 'handler' }],
      })

      const candidates = await buildSeamCandidates({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      // One business, one file, and nobody has said what happens between the
      // two: that is a seam that is waiting to be recorded.
      assert.equal(candidates.length, 1)
      assert.equal(candidates[0].kind, 'missing')
      // A pair without a direction: the tool does not know yet which one comes
      // first, that is what the binding is for.
      assert.deepEqual(
        [candidates[0].from.path, candidates[0].to.path].sort(),
        ['/api/a', '/api/b'],
      )
      assert.match(candidates[0].reason, /一件事/)
      assert.match(candidates[0].action, /link/)
    } finally {
      close()
    }
  })

  it('forgets a pair somebody joined', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, {
        method: 'POST',
        path: '/api/a',
        title: '第一步',
        product: '一件事',
        chain: [{ symbol: 'save', file: 'backend/app/one_thing.py', line: 10, role: 'handler' }],
      })
      entry(store, project, {
        method: 'GET',
        path: '/api/b',
        title: '第二步',
        product: '一件事',
        chain: [{ symbol: 'load', file: 'backend/app/one_thing.py', line: 30, role: 'handler' }],
      })

      const before = await buildSeamCandidates({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(before.length, 1, 'the pair is waiting to be joined')

      const proposal = store.saveProposal({
        projectId: project.id,
        kind: 'chain_link',
        from: { method: 'POST', path: '/api/a', product: '一件事' },
        to: { method: 'GET', path: '/api/b', product: '一件事' },
        reason: '第一步写完，第二步读它',
      })
      store.decideProposal(proposal.id, 'approved')

      const after = await buildSeamCandidates({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(after.length, 0, 'a joined pair is not a candidate any more')
    } finally {
      close()
    }
  })

  it('does not report the neighbours of a chain just because they are neighbours', async () => {
    const { store, project, close } = freshStore()
    try {
      entry(store, project, { path: '/api/a', title: '第一步', product: '一件事' })
      entry(store, project, { path: '/api/b', title: '第二步', product: '一件事' })

      const candidates = await buildSeamCandidates({
        store,
        codeGraph: null,
        projectRoot: ROOT,
        projectId: project.id,
      })

      // Nothing says these two belong together: they only share a name. The
      // chain says where it has holes; the seam list stays about the places
      // where there is something to look at.
      assert.equal(candidates.length, 0)
    } finally {
      close()
    }
  })

})
