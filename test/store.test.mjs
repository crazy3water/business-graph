/**
 * The knowledge store.
 *
 * These tests run against a real SQLite file in a temporary directory: the
 * store is the one thing that must never lose a rule, so it is tested with
 * the engine it actually uses.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { KnowledgeStore, openDatabase, projectId } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-store-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A fresh store on a fresh database.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  return { store: new KnowledgeStore(database.db), close: () => database.close() }
}

describe('the knowledge store', () => {
  it('round-trips a project', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({
        rootPath: '/tmp/example-repo',
        name: 'example',
        framework: 'python',
        routeCount: 12,
      })
      assert.equal(project.routeCount, 12)
      assert.equal(project.rootPath, '/tmp/example-repo')

      const found = store.getProjectByPath('/tmp/example-repo')
      assert.equal(found?.id, project.id)

      // Re-registering the same path updates the row instead of adding one.
      store.upsertProject({ rootPath: '/tmp/example-repo', routeCount: 20 })
      assert.equal(store.listProjects().length, 1)
      assert.equal(store.getProject(project.id)?.routeCount, 20)
    } finally {
      close()
    }
  })

  it('stores a profile with rules and evidence', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-a', name: 'repo-a' })
      const profile = store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表',
        summary: '返回当前用户的预警列表',
        product: '预警中心',
        status: 'draft',
        rules: [
          {
            id: 'rule-1',
            title: '仅展示生效中的预警',
            statement: '只返回 status=active 的预警记录',
            kind: 'caliber',
            evidence: [{ file: 'backend/app/api/alerts.py', line: 38 }],
          },
        ],
        chain: [
          {
            symbol: 'list_alerts',
            file: 'backend/app/api/alerts.py',
            line: 20,
            role: 'handler',
          },
        ],
        dependencies: ['sqlalchemy'],
      })

      assert.equal(profile.status, 'draft')
      assert.equal(profile.rules.length, 1)
      assert.equal(profile.rules[0]?.evidence[0]?.line, 38)
      assert.equal(profile.chain.length, 1)

      const loaded = store.getProfile(profile.id)
      assert.equal(loaded?.title, '预警列表')
      assert.equal(loaded?.rules[0]?.statement, '只返回 status=active 的预警记录')
      assert.equal(loaded?.chain[0]?.symbol, 'list_alerts')
      assert.equal(loaded?.dependencies[0], 'sqlalchemy')
    } finally {
      close()
    }
  })

  it('updates the profile of the same route instead of duplicating it', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-b', name: 'repo-b' })
      const first = store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表',
        rules: [],
      })
      const second = store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表（改）',
        rules: [],
      })
      assert.equal(first.id, second.id)
      assert.equal(store.queryProfiles({}).total, 1)
    } finally {
      close()
    }
  })

  it('finds a profile by route', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-c', name: 'repo-c' })
      store.saveProfile({
        projectId: project.id,
        method: 'POST',
        path: '/api/alerts',
        title: '创建预警',
        rules: [],
      })
      const found = store.getProfileByRoute(project.id, 'POST', '/api/alerts')
      assert.equal(found?.title, '创建预警')
      assert.equal(store.getProfileByRoute(project.id, 'GET', '/api/alerts'), null)
    } finally {
      close()
    }
  })

  it('searches the stored knowledge', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-d', name: 'repo-d' })
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '预警列表',
        summary: '返回预警',
        product: '预警中心',
        tags: ['alerts'],
        rules: [
          {
            id: 'rule-1',
            title: '仅展示生效中的预警',
            statement: '只返回 status=active 的预警记录',
            kind: 'caliber',
            evidence: [{ file: 'a.py', line: 38 }],
          },
        ],
      })
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/strategies',
        title: '策略列表',
        rules: [],
      })

      const byTitle = store.queryProfiles({ query: '预警' })
      assert.ok(byTitle.total >= 1)
      assert.equal(byTitle.profiles[0]?.path, '/api/alerts')

      const byRuleText = store.queryProfiles({ query: 'active' })
      assert.ok(byRuleText.total >= 1)

      const byPath = store.queryProfiles({ query: '/api/strategies' })
      assert.equal(byPath.profiles[0]?.path, '/api/strategies')

      const byProduct = store.queryProfiles({ product: '预警中心' })
      assert.equal(byProduct.total, 1)

      const byTag = store.queryProfiles({ tag: 'alerts' })
      assert.equal(byTag.total, 1)
    } finally {
      close()
    }
  })

  it('marks a confirmed profile with a timestamp', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-e', name: 'repo-e' })
      const draft = store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/x',
        title: 'x',
        rules: [],
      })
      assert.equal(draft.confirmedAt, null)

      const confirmed = store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/x',
        title: 'x',
        status: 'confirmed',
        rules: [],
      })
      assert.equal(confirmed.status, 'confirmed')
      assert.ok(typeof confirmed.confirmedAt === 'number')
    } finally {
      close()
    }
  })

  it('clears what the code said but keeps what a person said', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-h', name: 'repo-h' })
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '读取预警',
        summary: '预警列表',
        product: '预警中心',
        status: 'confirmed',
        rules: [{ id: 'r1', title: '只读', statement: '预警接口只读不写', kind: 'business', evidence: [] }],
        chain: [{ symbol: 'list_alerts', file: 'backend/app/api/alerts.py', line: 20, role: 'handler' }],
        candidates: [{ file: 'backend/app/api/alerts.py', line: 22, kind: 'branch', reason: '分支' }],
      })

      const cleared = store.clearAnalysis(project.id)
      assert.equal(cleared, 1)

      const profile = store.getProfileByRoute(project.id, 'GET', '/api/alerts')
      assert.ok(profile, 'the entry survives')
      assert.deepEqual(profile.chain, [], 'the call chain is gone')
      assert.deepEqual(profile.candidates, [], 'the decision points are gone')
      assert.equal(profile.rules.length, 1, 'the rules stay')
      assert.equal(profile.title, '读取预警', 'the name stays')
      assert.equal(profile.product, '预警中心', 'the chain it belongs to stays')
      assert.equal(profile.status, 'confirmed', 'the confirmation stays')
    } finally {
      close()
    }
  })

  it('lets the code correct the kind of a door it found itself', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-lock', name: 'repo-lock' })
      // The first door was written before the tool knew what kind of door it
      // was: it fell back to the HTTP default.
      store.saveProfile({
        projectId: project.id,
        method: 'RPC',
        path: 'srv#run',
        title: 'srv#run',
        entryKind: 'http',
        entrySource: 'rule',
        locked: true,
      })
      // A later scan knows the rule, and the rule says it is an RPC door.
      store.saveProfile({
        projectId: project.id,
        method: 'RPC',
        path: 'srv#run',
        title: 'srv#run',
        entryKind: 'rpc',
        entrySource: 'rule',
        chain: [{ symbol: '_call', file: 'srv.py', line: 39, role: 'util' }],
      })
      const profile = store.getProfileByRoute(project.id, 'RPC', 'srv#run')
      assert.equal(profile.entryKind, 'rpc', 'the code facts may correct the kind')
      assert.equal(profile.chain.length, 1, 'the code behind it is refreshed')

      // A door a person put in by hand keeps the kind that person gave it.
      store.saveProfile({
        projectId: project.id,
        method: 'JOB',
        path: 'nightly.run',
        title: 'nightly.run',
        entryKind: 'job',
        entrySource: 'human',
        locked: true,
      })
      store.saveProfile({
        projectId: project.id,
        method: 'JOB',
        path: 'nightly.run',
        title: 'nightly.run',
        entryKind: 'mq',
        entrySource: 'rule',
      })
      const hand = store.getProfileByRoute(project.id, 'JOB', 'nightly.run')
      assert.equal(hand.entryKind, 'job', "a person's word about the door stands")
      assert.equal(hand.entrySource, 'human')
    } finally {
      close()
    }
  })

  it('forgets a project and everything written about it', () => {
    const { store, close } = freshStore()
    try {
      const project = store.upsertProject({ rootPath: '/tmp/repo-i', name: 'repo-i' })
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/alerts',
        title: '读取预警',
        rules: [],
      })
      store.saveAlias({
        projectId: project.id,
        term: '预警',
        targetId: 'GET /api/alerts',
        targetKind: 'entry',
      })

      assert.equal(store.deleteProject(project.id), true)
      assert.equal(store.getProject(project.id), null)
      assert.equal(store.getProfileByRoute(project.id, 'GET', '/api/alerts'), null)
      assert.deepEqual(store.listAliases(project.id), [])
      assert.equal(store.deleteProject(project.id), false, 'it is gone already')
    } finally {
      close()
    }
  })

  it('gives the same project id for the same path', () => {
    assert.equal(projectId('/tmp/repo-f'), projectId('/tmp/repo-f'))
    assert.notEqual(projectId('/tmp/repo-f'), projectId('/tmp/repo-g'))
  })
})
