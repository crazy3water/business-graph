/**
 * Remembering an analysis, and what the graph makes of it.
 *
 * The chain and the branches of an entry are only useful once they are
 * remembered: the graph reads what was stored, so an analysis that stays in
 * the chat leaves the picture empty.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { KnowledgeStore, buildGraph, openDatabase, rememberAnalysis } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-remember-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore(rootPath = '/tmp/repo-remember') {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  store.upsertProject({ rootPath, name: 'repo-remember' })
  return { store, close: () => database.close() }
}

/**
 * One branch of an entry, the way the scanner reports it.
 */
function candidate(file, line, condition, importance = 0.8) {
  return {
    id: `${file}:${line}`,
    file,
    line,
    kind: 'if',
    text: `if ${condition}:`,
    condition,
    importance,
    reasons: ['the condition carries a name the product might use'],
  }
}

describe('remembering an analysis', () => {
  it('keeps the chain and the branches of the entry', () => {
    const { store, close } = freshStore()
    try {
      const result = rememberAnalysis(store, {
        projectRoot: '/tmp/repo-remember',
        method: 'get',
        path: '/api/alerts',
        chain: [
          { symbol: 'list_alerts', file: 'backend/app/api/alerts.py', line: 20, role: 'handler' },
          { symbol: 'load_alerts', file: 'backend/app/service/alert_store.py', line: 81, role: 'service' },
        ],
        candidates: [candidate('backend/app/api/alerts.py', 38, 'status == "active"')],
      })

      assert.equal(result.created, true)
      assert.equal(result.rules, 0)
      assert.equal(result.candidates, 1)

      const profile = store.getProfileByRoute(
        store.listProjects()[0].id,
        'GET',
        '/api/alerts',
      )
      assert.equal(profile.chain.length, 2)
      assert.equal(profile.chain[0].symbol, 'list_alerts')
      assert.equal(profile.candidates.length, 1)
      assert.equal(profile.candidates[0].file, 'backend/app/api/alerts.py')
      assert.equal(profile.candidates[0].line, 38)
      assert.equal(profile.status, 'draft')
    } finally {
      close()
    }
  })

  it('never touches the rules a human accepted', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表',
        status: 'confirmed',
        rules: [
          {
            id: 'rule-1',
            title: '只返回生效中的预警',
            statement: '只返回 status=active 的预警记录',
            kind: 'caliber',
            evidence: [{ file: 'backend/app/api/alerts.py', line: 38 }],
          },
        ],
      })

      rememberAnalysis(store, {
        projectRoot: '/tmp/repo-remember',
        method: 'GET',
        path: '/api/alerts',
        chain: [{ symbol: 'list_alerts', file: 'backend/app/api/alerts.py', line: 20, role: 'handler' }],
        candidates: [candidate('backend/app/api/alerts.py', 38, 'status == "active"')],
      })

      const profile = store.getProfileByRoute(project.id, 'GET', '/api/alerts')
      assert.equal(profile.rules.length, 1)
      assert.equal(profile.rules[0].title, '只返回生效中的预警')
      assert.equal(profile.status, 'confirmed')
      assert.equal(profile.candidates.length, 1)
      assert.equal(profile.chain.length, 1)
    } finally {
      close()
    }
  })
})

describe('the graph of a remembered entry', () => {
  it('draws the branches of the entry and marks the ones a rule carries', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表',
        status: 'confirmed',
        rules: [
          {
            id: 'rule-1',
            title: '只返回生效中的预警',
            statement: '只返回 status=active 的预警记录',
            kind: 'caliber',
            evidence: [{ file: 'backend/app/api/alerts.py', line: 38 }],
          },
        ],
        chain: [
          { symbol: 'list_alerts', file: 'backend/app/api/alerts.py', line: 20, role: 'handler' },
        ],
        candidates: [
          candidate('backend/app/api/alerts.py', 38, 'status == "active"', 0.9),
          candidate('backend/app/api/alerts.py', 52, 'user_id is None', 0.4),
        ],
      })

      const { graph } = buildGraph(store, { projectRoot: '/tmp/repo-remember' })

      const decisions = graph.nodes.filter((node) => node.kind === 'decision')
      assert.equal(decisions.length, 2)

      const carried = decisions.find((node) => node.line === 38)
      const unknown = decisions.find((node) => node.line === 52)
      assert.equal(carried.status, 'confirmed')
      assert.equal(unknown.status, 'candidate')

      // The branch that carries the rule hangs under the rule, and the
      // branch nobody has written about hangs under the symbol that owns it.
      const ruleEdge = graph.edges.find((edge) => edge.kind === 'rule_evidenced_at_decision')
      assert.ok(ruleEdge)
      assert.equal(ruleEdge.to, carried.id)

      const symbolEdge = graph.edges.find(
        (edge) => edge.kind === 'symbol_contains_decision' && edge.to === unknown.id,
      )
      assert.ok(symbolEdge)
      assert.equal(graph.stats.nodes, graph.nodes.length)
    } finally {
      close()
    }
  })

  it('keeps the graph readable when an entry has many branches', () => {
    const { store, close } = freshStore()
    try {
      const project = store.listProjects()[0]
      const candidates = []
      for (let index = 0; index < 40; index += 1) {
        candidates.push(candidate('backend/app/api/alerts.py', 100 + index, `value == ${index}`, index / 100))
      }
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        chain: [{ symbol: 'list_alerts', file: 'backend/app/api/alerts.py', line: 20, role: 'handler' }],
        candidates,
      })

      const { graph } = buildGraph(store, {
        projectRoot: '/tmp/repo-remember',
        maxCandidatesPerEntry: 10,
      })
      const decisions = graph.nodes.filter((node) => node.kind === 'decision')
      assert.equal(decisions.length, 10)
      // The branches that are kept are the ones that score highest.
      assert.deepEqual(
        decisions.map((node) => node.line).sort((a, b) => a - b),
        [130, 131, 132, 133, 134, 135, 136, 137, 138, 139],
      )
    } finally {
      close()
    }
  })
})
