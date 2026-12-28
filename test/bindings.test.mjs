/**
 * Runtime bindings: the relations the code cannot show by itself.
 *
 * The product says "read the configuration, then run every rule it names".
 * Which rules that is lives in a table, a file or a service — a fact only
 * somebody with access to that data can supply. These tests cover the storing
 * of that fact and the shape it takes in the graph: one entry writes the
 * data, another entry reads it, and the two are connected through the
 * resource they share, although no code calls the other door.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  KnowledgeStore,
  buildGraph,
  openDatabase,
  rememberBinding,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-bindings-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore(rootPath = '/tmp/repo-bindings') {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  store.upsertProject({ rootPath, name: 'repo-bindings' })
  return { store, close: () => database.close() }
}

/**
 * The binding of the "custom factor" door: it writes the factor store.
 */
function customFactorBinding() {
  return {
    projectRoot: '/tmp/repo-bindings',
    method: 'POST',
    path: '/api/factors/custom',
    mode: 'write',
    site: { file: 'backend/app/factors/store.py', line: 48, symbol: 'save_one' },
    source: {
      kind: 'file',
      name: 'factors/custom',
      detail: '每个自定义因子的公式与参数',
    },
    targets: [
      {
        file: 'backend/app/factors/registry.py',
        line: 306,
        symbol: 'register_factor',
        label: '注册进因子表',
      },
    ],
    evidence: [
      {
        kind: 'query',
        detail: 'SELECT * FROM factors/custom LIMIT 1 返回 12 行',
        at: '2026-12-28T10:00:00.000Z',
      },
    ],
  }
}

describe('remembering a runtime binding', () => {
  it('keeps the site, the data that decides, the implementations and the evidence', () => {
    const { store, close } = freshStore()
    try {
      const binding = rememberBinding(store, customFactorBinding())

      assert.equal(binding.method, 'POST')
      assert.equal(binding.path, '/api/factors/custom')
      assert.equal(binding.mode, 'write')
      assert.equal(binding.site.file, 'backend/app/factors/store.py')
      assert.equal(binding.site.line, 48)
      assert.equal(binding.source.kind, 'file')
      assert.equal(binding.source.name, 'factors/custom')
      assert.equal(binding.targets.length, 1)
      assert.equal(binding.targets[0].symbol, 'register_factor')
      assert.equal(binding.evidence.length, 1)
      assert.equal(binding.evidence[0].kind, 'query')
      assert.equal(binding.status, 'candidate')

      const stored = store.listBindings({ projectId: store.listProjects()[0].id })
      assert.equal(stored.length, 1)
      assert.equal(stored[0].source.name, 'factors/custom')
    } finally {
      close()
    }
  })

  it('updates the same relation instead of piling up rows', () => {
    const { store, close } = freshStore()
    try {
      rememberBinding(store, customFactorBinding())
      const second = rememberBinding(store, {
        ...customFactorBinding(),
        status: 'confirmed',
        evidence: [
          { kind: 'human', detail: '张工确认这条配置', at: '2026-12-28T11:00:00.000Z' },
        ],
      })

      const stored = store.listBindings({ projectId: store.listProjects()[0].id })
      assert.equal(stored.length, 1)
      assert.equal(stored[0].id, second.id)
      assert.equal(stored[0].status, 'confirmed')
      assert.equal(stored[0].evidence[0].kind, 'human')
    } finally {
      close()
    }
  })

  it('refuses a binding without a source', () => {
    const { store, close } = freshStore()
    try {
      assert.throws(
        () =>
          rememberBinding(store, {
            ...customFactorBinding(),
            source: { kind: 'file', name: '  ' },
          }),
        /source/,
      )
    } finally {
      close()
    }
  })
})

describe('the graph of a runtime binding', () => {
  it('connects two doors through the data they share', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      store.saveProfile({
        projectId: project.id,
        method: 'POST',
        path: '/api/factors/custom',
        title: '新建自定义因子',
        status: 'confirmed',
        chain: [
          { symbol: 'create_custom', file: 'backend/app/api/factors.py', line: 120, role: 'handler' },
        ],
      })
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/factors/validate',
        title: '校验因子',
        status: 'confirmed',
        chain: [
          { symbol: 'validate_factor', file: 'backend/app/api/factors.py', line: 90, role: 'handler' },
        ],
      })

      // The door that writes the data.
      rememberBinding(store, customFactorBinding())
      // The door that reads it — the code reaches the table only through data.
      rememberBinding(store, {
        projectRoot: '/tmp/repo-bindings',
        method: 'GET',
        path: '/api/factors/validate',
        mode: 'read',
        site: { file: 'backend/app/factors/registry.py', line: 318, symbol: 'get_factor' },
        source: { kind: 'file', name: 'factors/custom', detail: '已注册的因子' },
        targets: [],
        evidence: [
          {
            kind: 'query',
            detail: '注册表里有 12 个因子，来自 factors/custom',
            at: '2026-12-28T10:05:00.000Z',
          },
        ],
      })

      const { graph } = buildGraph(store, { projectRoot: '/tmp/repo-bindings' })

      // The shared data is a node of its own.
      const resources = graph.nodes.filter((node) => node.kind === 'resource')
      assert.equal(resources.length, 1)
      assert.equal(resources[0].label, 'factors/custom')

      // The writing door reaches the resource...
      const writeEdge = graph.edges.find(
        (edge) => edge.kind === 'entry_writes_resource' && edge.from === 'entry:POST /api/factors/custom',
      )
      assert.ok(writeEdge)
      assert.equal(writeEdge.to, resources[0].id)

      // ...and the reading door reaches the same node: the two doors are
      // connected through the data, although no code calls the other door.
      const readEdge = graph.edges.find(
        (edge) => edge.kind === 'entry_reads_resource' && edge.from === 'entry:GET /api/factors/validate',
      )
      assert.ok(readEdge)
      assert.equal(readEdge.to, resources[0].id)

      // The site reaches the implementations it may hand the control to.
      const dispatch = graph.edges.find((edge) => edge.kind === 'decision_dispatches_to')
      assert.ok(dispatch)
      assert.equal(graph.nodes.find((node) => node.id === dispatch.from).kind, 'decision')
      assert.equal(graph.nodes.find((node) => node.id === dispatch.to).kind, 'symbol')

      // The evidence travels with the binding.
      const resource = resources[0]
      assert.match(resource.attrs.evidence, /SELECT/)
    } finally {
      close()
    }
  })

  it('keeps every mode the same data was seen in', () => {
    const { store, close } = freshStore()
    try {
      // The data is written by one door...
      rememberBinding(store, customFactorBinding())
      // ...and handed out to several implementations by another.
      rememberBinding(store, {
        projectRoot: '/tmp/repo-bindings',
        method: 'GET',
        path: '/api/factors/validate',
        mode: 'dispatch',
        site: { file: 'backend/app/factors/registry.py', line: 318, symbol: 'get_factor' },
        source: { kind: 'file', name: 'factors/custom', detail: '已注册的因子' },
        targets: [{ file: 'backend/app/factors/registry.py', line: 90, symbol: 'run_factor' }],
        evidence: [
          {
            kind: 'query',
            detail: '注册表里有 12 个因子，来自 factors/custom',
            at: '2026-12-28T10:05:00.000Z',
          },
        ],
      })

      const { graph } = buildGraph(store, { projectRoot: '/tmp/repo-bindings' })
      const resource = graph.nodes.find((node) => node.kind === 'resource')
      assert.ok(resource)
      assert.match(String(resource.attrs.mode), /write/)
      assert.match(String(resource.attrs.mode), /dispatch/)

      // The writing site writes the data; the dispatching site reads it.
      const writes = graph.edges.find(
        (edge) => edge.kind === 'symbol_writes_resource' && edge.from.includes('save_one'),
      )
      assert.ok(writes, 'the site that stores the data must be shown as writing it')
      const reads = graph.edges.find(
        (edge) => edge.kind === 'symbol_reads_resource' && edge.from.includes('get_factor'),
      )
      assert.ok(reads, 'the site that hands the data out must be shown as reading it')
    } finally {
      close()
    }
  })

  it('warns when the entry of a binding was never analysed', () => {
    const { store, close } = freshStore()
    try {
      rememberBinding(store, customFactorBinding())
      const { graph, warnings } = buildGraph(store, { projectRoot: '/tmp/repo-bindings' })

      // The entry still gets a place in the graph, so the relation is visible.
      const entry = graph.nodes.find((node) => node.id === 'entry:POST /api/factors/custom')
      assert.ok(entry)
      assert.equal(entry.status, 'candidate')
      assert.ok(
        warnings.some((warning) => warning.includes('/api/factors/custom')),
        'the graph should say that the entry has not been analysed',
      )
    } finally {
      close()
    }
  })
})
