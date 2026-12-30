/**
 * A chain that somebody wrote down.
 *
 * Until now the order of the doors in a chain was worked out: the approved
 * links and a guess about the order a business usually happens in. When a
 * person writes the chain down, that order becomes theirs — it can be read
 * back, changed, and taken apart again. These tests cover that: the chain
 * keeps what it had when it is written down, a door can be put in, moved and
 * taken out, and the order a person wrote is the order the chain shows.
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
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-compose-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-compose'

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
  const project = store.upsertProject({ rootPath: ROOT, name: 'repo-compose' })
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
 * The doors of a chain, in the order they stand.
 */
async function orderOf(service, store, project, name) {
  const chains = await buildChains({
    store,
    codeGraph: noCodeGraph,
    projectRoot: ROOT,
    projectId: project.id,
  })
  const chain = chains.find((entry) => entry.name === name)
  return chain ? chain.steps.map((step) => step.path) : []
}

describe('a chain that somebody wrote down', () => {
  it('keeps the doors it had when it is written down', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      door(store, project, { method: 'GET', path: '/api/orders' })

      const result = await service.chainCreate(ROOT, { name: '订单' })

      assert.deepEqual(
        result.steps.map((step) => step.path),
        ['/api/orders', '/api/orders'],
      )
      assert.deepEqual(await orderOf(service, store, project, '订单'), [
        '/api/orders',
        '/api/orders',
      ])
    } finally {
      close()
    }
  })

  it('puts a door into a chain and takes it out again', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      door(store, project, { method: 'GET', path: '/api/orders' })
      door(store, project, { method: 'DELETE', path: '/api/orders' })
      await service.chainCreate(ROOT, { name: '订单' })

      const added = await service.chainAdd(ROOT, {
        name: '订单',
        method: 'DELETE',
        path: '/api/orders',
      })
      assert.equal(added.steps.length, 3)

      const removed = await service.chainRemove(ROOT, {
        name: '订单',
        method: 'GET',
        path: '/api/orders',
      })
      assert.deepEqual(
        removed.steps.map((step) => step.path),
        ['/api/orders', '/api/orders'],
      )
      assert.equal(removed.steps.length, 2)
    } finally {
      close()
    }
  })

  it('moves a door to the place a person says', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      door(store, project, { method: 'GET', path: '/api/orders' })
      door(store, project, { method: 'DELETE', path: '/api/orders' })
      await service.chainCreate(ROOT, { name: '订单' })

      const moved = await service.chainMove(ROOT, {
        name: '订单',
        method: 'DELETE',
        path: '/api/orders',
        to: 1,
      })

      assert.equal(moved.steps[0].method, 'DELETE')
      assert.deepEqual(
        moved.steps.map((step) => step.order),
        [1, 2, 3],
      )
    } finally {
      close()
    }
  })

  it('says the chain was written down', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      door(store, project, { method: 'GET', path: '/api/orders' })

      const chains = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(chains.find((chain) => chain.name === '订单').composed, false)

      await service.chainCreate(ROOT, { name: '订单' })

      const written = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })
      assert.equal(written.find((chain) => chain.name === '订单').composed, true)
    } finally {
      close()
    }
  })

  it('names a chain and says what it is about', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })

      const result = await service.chainSet(ROOT, {
        name: '订单',
        title: '下单',
        summary: '把一条规则变成一张订单',
      })

      assert.equal(result.title, '下单')
      assert.equal(result.summary, '把一条规则变成一张订单')
    } finally {
      close()
    }
  })

  it('lets the doors go when the chain is deleted', async () => {
    const { store, project, service, close } = freshStore()
    try {
      door(store, project, { method: 'POST', path: '/api/orders' })
      await service.chainCreate(ROOT, { name: '订单' })

      await service.chainDelete(ROOT, '订单')

      const chains = await buildChains({
        store,
        codeGraph: noCodeGraph,
        projectRoot: ROOT,
        projectId: project.id,
      })
      // The chain is gone, and the door that stood in it belongs to no chain.
      assert.equal(chains.find((chain) => chain.name === '订单'), undefined)
      const entries = store.listProfiles(project.id)
      assert.equal(entries[0].product, '')
    } finally {
      close()
    }
  })
})
