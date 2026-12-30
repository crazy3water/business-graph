/**
 * Finding the doors CodeGraph cannot see.
 *
 * A repository has more doors than routes: an RPC service, a queue consumer,
 * a scheduled job. A rule says how to recognise them by their shape, and
 * the scan walks the repository looking for that shape. These tests cover
 * what the scan finds, what it leaves alone, and how a door is put in by
 * hand when no rule can describe it.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  KnowledgeStore,
  describeCandidate,
  findSymbolAtLine,
  globToRegExp,
  openDatabase,
  saveBoundaryRules,
  scanBoundaries,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-scan-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A repository with one RPC class and one queue consumer.
 */
function repoWithDoors() {
  const root = join(temporary, `repo-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(root, 'app', 'rpc'), { recursive: true })
  mkdirSync(join(root, 'app', 'mq'), { recursive: true })
  writeFileSync(
    join(root, 'app', 'rpc', 'order_service.py'),
    [
      'package com.example.order',
      '',
      '@RPC',
      'class OrderService:',
      '    def create_order(self, item):',
      '        return self._place(item)',
      '',
      '    def _place(self, item):',
      '        return item',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'app', 'mq', 'consumer.py'),
    [
      '@Consumer("orders")',
      'def on_order(message):',
      '    return message',
      '',
    ].join('\n'),
  )
  return root
}

/**
 * A store on a fresh database.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  const project = store.upsertProject({ rootPath: '/tmp/repo-scan', name: 'repo-scan' })
  return { store, project, close: () => database.close() }
}

describe('the boundary scan', () => {
  it('finds a class the rule points at', () => {
    const root = repoWithDoors()
    const candidates = scanBoundaries(
      root,
      [
        {
          name: 'rpc-classes',
          kind: 'rpc',
          scope: 'class',
          match: { annotations: ['@RPC'], path: '**/rpc/**' },
          identity: '{class}#{method}',
        },
      ],
      {},
    )

    const rpc = candidates.find((candidate) => candidate.kind === 'rpc')
    assert.ok(rpc, 'the rpc class was found')
    assert.equal(rpc.className, 'OrderService')
    assert.equal(rpc.file, 'app/rpc/order_service.py')
    assert.ok(rpc.identity.includes('OrderService'), `identity: ${rpc.identity}`)
  })

  it('leaves the doors the rule does not name alone', () => {
    const root = repoWithDoors()
    const candidates = scanBoundaries(
      root,
      [
        {
          name: 'rpc-classes',
          kind: 'rpc',
          scope: 'class',
          match: { annotations: ['@RPC'], path: '**/rpc/**' },
          identity: '{class}#{method}',
        },
      ],
      {},
    )

    assert.equal(
      candidates.some((candidate) => candidate.file.includes('mq/consumer.py')),
      false,
      'the queue consumer is not an rpc class',
    )
  })

  it('finds a function the rule points at', () => {
    const root = repoWithDoors()
    const candidates = scanBoundaries(
      root,
      [
        {
          name: 'mq-consumers',
          kind: 'mq',
          scope: 'method',
          match: { annotations: ['@Consumer("orders")'], path: '**/mq/**' },
          identity: '{name}',
        },
      ],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'on_order')
    assert.equal(candidates[0].identity, 'on_order')
  })

  it('says one line about a door', () => {
    const root = repoWithDoors()
    const [candidate] = scanBoundaries(
      root,
      [
        {
          name: 'mq-consumers',
          kind: 'mq',
          scope: 'method',
          match: { annotations: ['@Consumer("orders")'], path: '**/mq/**' },
          identity: '{name}',
        },
      ],
      {},
    )
    const line = describeCandidate(candidate)
    assert.ok(line.includes('on_order'), line)
    assert.ok(line.includes('mq'), line)
  })

  it('finds the definition a line points at', () => {
    const text = ['@RPC', 'class OrderService:', '    def create(self):', '        pass'].join('\n')
    const found = findSymbolAtLine(text, 1)
    assert.ok(found)
    assert.equal(found.name, 'OrderService')
    assert.equal(found.line, 2)

    const method = findSymbolAtLine(text, 3)
    assert.ok(method)
    assert.equal(method.name, 'create')
    assert.equal(method.className, 'OrderService')
  })

  it('matches a glob the way a person writes it', () => {
    const pattern = globToRegExp('**/rpc/**')
    assert.equal(pattern.test('app/rpc/order.py'), true)
    assert.equal(pattern.test('app/api/order.py'), false)
  })
})

describe('the store and the doors', () => {
  it('keeps the name a person gave a door', () => {
    const { store, project, close } = freshStore()
    try {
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
        locked: true,
      })

      store.saveProfile({
        projectId: project.id,
        method: 'RPC',
        path: 'OrderService#create',
        title: 'a name the tool made',
        summary: 'what the code says',
        product: '',
        chain: [],
        entryKind: 'rpc',
        entrySource: 'rule',
      })

      const entry = store.getProfileByRoute(project.id, 'RPC', 'OrderService#create')
      assert.equal(entry.title, 'a name a person chose')
      assert.equal(entry.summary, 'what it does')
      assert.equal(entry.product, '订单')
      assert.equal(entry.entryKind, 'rpc')
      assert.equal(entry.entrySource, 'human')
      assert.equal(entry.locked, true)
    } finally {
      close()
    }
  })

  it('remembers where a door is', () => {
    const { store, project, close } = freshStore()
    try {
      store.saveProfile({
        projectId: project.id,
        method: 'JOB',
        path: 'nightly',
        title: 'nightly',
        chain: [],
        entryKind: 'job',
        entrySource: 'rule',
        entryFile: 'app/jobs/nightly.py',
        entryLine: 12,
        entrySymbol: 'run',
      })

      const entry = store.getProfileByRoute(project.id, 'JOB', 'nightly')
      assert.equal(entry.entryFile, 'app/jobs/nightly.py')
      assert.equal(entry.entryLine, 12)
      assert.equal(entry.entrySymbol, 'run')
    } finally {
      close()
    }
  })
})
