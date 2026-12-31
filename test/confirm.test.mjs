/**
 * Confirming a rule on a door a person has named.
 *
 * A locked entry keeps what a person wrote about the business — the tool
 * will not overwrite it on its own. But a confirmation *is* a person
 * writing: when somebody says "this line means this", the rule has to land
 * on the entry, and the door keeps the name and the place it was given.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { KnowledgeStore, confirmTerm, openDatabase } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-confirm-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-confirm'

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  store.upsertProject({ rootPath: ROOT, name: 'repo-confirm' })
  return { store, close: () => database.close() }
}

describe('confirming a rule', () => {
  it('writes the rule on a door a person locked', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      store.saveProfile({
        projectId: project.id,
        method: 'RPC',
        path: 'OrderService#create',
        title: 'a name a person chose',
        summary: 'what it does',
        product: '订单',
        chain: [],
        entryKind: 'rpc',
        entrySource: 'human',
        entryFile: 'app/rpc/order.py',
        entryLine: 12,
        entrySymbol: 'create',
        locked: true,
      })

      confirmTerm(store, {
        projectRoot: ROOT,
        method: 'RPC',
        path: 'OrderService#create',
        decision: 'app/rpc/order.py:12',
        title: '下单先看额度',
        statement: '额度不够就不下单。',
        kind: 'business',
      })

      const entry = store.getProfileByRoute(project.id, 'RPC', 'OrderService#create')
      assert.equal(entry.rules.length, 1, 'the rule landed')
      assert.equal(entry.rules[0].title, '下单先看额度')
      assert.equal(entry.rules[0].evidence[0].file, 'app/rpc/order.py')
      assert.equal(entry.rules[0].evidence[0].line, 12)
      assert.equal(entry.status, 'confirmed')

      // The door a person named is still that door.
      assert.equal(entry.title, 'a name a person chose')
      assert.equal(entry.summary, 'what it does')
      assert.equal(entry.product, '订单')
      assert.equal(entry.entryKind, 'rpc')
      assert.equal(entry.entrySource, 'human')
      assert.equal(entry.entryFile, 'app/rpc/order.py')
      assert.equal(entry.entryLine, 12)
      assert.equal(entry.entrySymbol, 'create')
      assert.equal(entry.locked, true, 'it stays locked')
    } finally {
      close()
    }
  })

  it('writes the rule on a door the tool found', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '读告警',
        status: 'draft',
        chain: [],
        entryKind: 'http',
        entrySource: 'rule',
        entryFile: 'app/api/alerts.py',
        entryLine: 20,
      })

      confirmTerm(store, {
        projectRoot: ROOT,
        method: 'GET',
        path: '/api/alerts',
        decision: 'app/api/alerts.py:24',
        title: '只读未处理的',
        statement: '已处理的告警不再返回。',
        kind: 'caliber',
      })

      const entry = store.getProfileByRoute(project.id, 'GET', '/api/alerts')
      assert.equal(entry.rules.length, 1)
      assert.equal(entry.status, 'confirmed')
      assert.equal(entry.entryFile, 'app/api/alerts.py')
      assert.equal(entry.entryLine, 20)
      assert.equal(entry.entrySource, 'rule')
    } finally {
      close()
    }
  })
})
