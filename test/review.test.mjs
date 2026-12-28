/**
 * Reviewing a round of decision points.
 *
 * The handover loop: an agent reads the code, decides which places where the
 * code branches carry a business rule and which are just plumbing, and hands
 * the whole round over at once. Confirming a point writes the rule; dismissing
 * it remembers that somebody looked at the line and found nothing there — so
 * the next round does not raise the same line again.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  KnowledgeStore,
  buildCoverageMap,
  openDatabase,
  reviewCandidates,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-review-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-review'

/**
 * A fresh store on a fresh database, with one project registered.
 */
function freshStore() {
  const database = openDatabase({ path: join(temporary, `${Math.random()}.db`) })
  const store = new KnowledgeStore(database.db)
  store.upsertProject({ rootPath: ROOT, name: 'repo-review' })
  return { store, close: () => database.close() }
}

/**
 * An entry with three decision points and no rule yet.
 */
function seedEntry(store) {
  const project = store.listProjects()[0]
  store.saveProfile({
    projectId: project.id,
    method: 'POST',
    path: '/api/credit/apply',
    title: '提交授信申请',
    status: 'draft',
    chain: [
      { symbol: 'apply_credit', file: 'app/api/credit.py', line: 20, role: 'handler' },
    ],
    candidates: [
      { id: 'app/api/credit.py:34', file: 'app/api/credit.py', line: 34, kind: 'if', text: 'if score < threshold:', condition: 'score < threshold', importance: 0.9, reasons: [] },
      { id: 'app/api/credit.py:48', file: 'app/api/credit.py', line: 48, kind: 'if', text: 'if is_vip:', condition: 'is_vip', importance: 0.6, reasons: [] },
      { id: 'app/api/credit.py:62', file: 'app/api/credit.py', line: 62, kind: 'if', text: 'if retry:', condition: 'retry', importance: 0.2, reasons: [] },
    ],
  })
  return project
}

describe('reviewing a round of decision points', () => {
  it('writes a rule for a confirmed point', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      const result = reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [
          {
            decision: 'app/api/credit.py:34',
            action: 'confirm',
            title: '评分低于阈值直接拒绝',
            statement: '评分低于 600 分的申请不予授信。',
            kind: 'caliber',
          },
        ],
      })

      assert.equal(result.confirmed, 1)
      assert.equal(result.failed, 0)
      assert.equal(result.items[0].ok, true)
      assert.equal(result.items[0].ruleTitle, '评分低于阈值直接拒绝')

      const profile = store.getProfileByRoute(
        store.listProjects()[0].id,
        'POST',
        '/api/credit/apply',
      )
      assert.equal(profile.rules.length, 1)
      assert.equal(profile.rules[0].kind, 'caliber')
      assert.equal(profile.rules[0].evidence[0].file, 'app/api/credit.py')
      assert.equal(profile.rules[0].evidence[0].line, 34)
    } finally {
      close()
    }
  })

  it('remembers a dismissed point so it stops being noise', () => {
    const { store, close } = freshStore()
    try {
      const project = seedEntry(store)
      const result = reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [
          {
            decision: 'app/api/credit.py:62',
            action: 'dismiss',
            reason: '只是重试开关，不是产品规则',
          },
        ],
      })

      assert.equal(result.dismissed, 1)
      assert.equal(result.failed, 0)

      const reviews = store.listReviews({ projectId: project.id })
      assert.equal(reviews.length, 1)
      assert.equal(reviews[0].verdict, 'dismissed')
      assert.equal(reviews[0].file, 'app/api/credit.py')
      assert.equal(reviews[0].line, 62)
      assert.match(reviews[0].reason, /重试/)
    } finally {
      close()
    }
  })

  it('keeps the round going when one point is wrong', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      const result = reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [
          { decision: 'app/api/credit.py', action: 'dismiss' },
          {
            decision: 'app/api/credit.py:34',
            action: 'confirm',
            title: '评分低于阈值直接拒绝',
            statement: '评分低于 600 分的申请不予授信。',
            kind: 'caliber',
          },
          { decision: 'app/api/credit.py:48', action: 'confirm', title: '只有名字' },
        ],
      })

      assert.equal(result.failed, 2)
      assert.equal(result.confirmed, 1)
      assert.match(result.items[0].error, /not a decision point/)
      assert.match(result.items[2].error, /title, a statement and a kind/)
      assert.equal(result.items[1].ok, true)
    } finally {
      close()
    }
  })

  it('refuses to dismiss a point that already carries a rule', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [
          {
            decision: 'app/api/credit.py:34',
            action: 'confirm',
            title: '评分低于阈值直接拒绝',
            statement: '评分低于 600 分的申请不予授信。',
            kind: 'caliber',
          },
        ],
      })

      const second = reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [{ decision: 'app/api/credit.py:34', action: 'dismiss' }],
      })

      assert.equal(second.failed, 1)
      assert.match(second.items[0].error, /already points at this line/)
    } finally {
      close()
    }
  })

  it('reviews the same point twice without piling up rows', () => {
    const { store, close } = freshStore()
    try {
      const project = seedEntry(store)
      for (const reason of ['第一次看的结论', '第二次改主意了']) {
        reviewCandidates(store, {
          method: 'POST',
          path: '/api/credit/apply',
          projectRoot: ROOT,
          items: [{ decision: 'app/api/credit.py:62', action: 'dismiss', reason }],
        })
      }

      const reviews = store.listReviews({ projectId: project.id })
      assert.equal(reviews.length, 1)
      assert.match(reviews[0].reason, /改主意/)
    } finally {
      close()
    }
  })
})

describe('the knowledge coverage map', () => {
  it('counts the five dimensions', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      const map = buildCoverageMap(store, {})

      assert.equal(map.dimensions.length, 5)
      assert.deepEqual(
        map.dimensions.map((dimension) => dimension.key),
        ['entry', 'capability', 'rules', 'decisions', 'sources'],
      )

      const entry = map.dimensions.find((dimension) => dimension.key === 'entry')
      assert.equal(entry.total, 1)
      assert.equal(entry.covered, 1)

      const capability = map.dimensions.find((dimension) => dimension.key === 'capability')
      assert.equal(capability.covered, 1)

      const rules = map.dimensions.find((dimension) => dimension.key === 'rules')
      assert.equal(rules.covered, 0)
      assert.equal(rules.total, 1)
    } finally {
      close()
    }
  })

  it('shows what nobody has explained yet', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      const map = buildCoverageMap(store, {})
      const row = map.rows[0]

      assert.equal(row.state, 'draft')
      assert.equal(row.rules, 0)
      assert.equal(row.decisions.total, 3)
      assert.equal(row.decisions.unreviewed, 3)
      assert.ok(row.gaps.includes('no_rule'))
      assert.ok(row.gaps.includes('unreviewed_decisions'))
    } finally {
      close()
    }
  })

  it('counts a reviewed point as known, whether it was kept or dismissed', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [
          {
            decision: 'app/api/credit.py:34',
            action: 'confirm',
            title: '评分低于阈值直接拒绝',
            statement: '评分低于 600 分的申请不予授信。',
            kind: 'caliber',
          },
          { decision: 'app/api/credit.py:62', action: 'dismiss', reason: '不是规则' },
        ],
      })

      const map = buildCoverageMap(store, {})
      const row = map.rows[0]
      assert.equal(row.state, 'confirmed')
      assert.equal(row.rules, 1)
      assert.equal(row.decisions.total, 3)
      assert.equal(row.decisions.confirmed, 1)
      assert.equal(row.decisions.dismissed, 1)
      assert.equal(row.decisions.unreviewed, 1)

      const decisions = map.dimensions.find((dimension) => dimension.key === 'decisions')
      assert.equal(decisions.covered, 2)
      assert.equal(decisions.total, 3)
    } finally {
      close()
    }
  })

  it('shows a route nobody looked at as a blank row', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      const map = buildCoverageMap(store, {
        routes: [
          { method: 'GET', path: '/api/credit/apply' },
          { method: 'GET', path: '/api/credit/list' },
        ],
      })

      const blank = map.rows.find((row) => row.path === '/api/credit/list')
      assert.ok(blank, 'a route nobody analysed must still be on the map')
      assert.equal(blank.state, 'blank')
      assert.ok(blank.gaps.includes('not_analysed'))

      // The GET door of the same path is a different entry: the graph keys
      // an entry by method *and* path.
      const entry = map.dimensions.find((dimension) => dimension.key === 'entry')
      assert.equal(entry.total, 3)
      assert.equal(entry.covered, 1)
    } finally {
      close()
    }
  })

  it('puts the worst known entries first', () => {
    const { store, close } = freshStore()
    try {
      const project = seedEntry(store)
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/credit/list',
        title: '授信列表',
        status: 'confirmed',
        rules: [
          {
            id: 'list-rule',
            title: '列表按创建时间倒序',
            statement: '列表默认按创建时间倒序。',
            kind: 'business',
            evidence: [{ file: 'app/api/credit.py', line: 80 }],
          },
        ],
      })

      const map = buildCoverageMap(store, {})
      assert.equal(map.rows[0].path, '/api/credit/apply')
    } finally {
      close()
    }
  })

  it('says in a code and a number that the map was cut short', () => {
    const { store, close } = freshStore()
    try {
      const project = seedEntry(store)
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/credit/list',
        title: '授信列表',
        status: 'draft',
      })

      const map = buildCoverageMap(store, { limit: 1 })
      const warning = map.warnings.find((item) => item.code === 'entries-omitted')

      assert.ok(warning, 'the map must say that it left rows out')
      assert.equal(warning.values.count, 1)
      assert.equal(warning.values.limit, 1)
      assert.match(warning.text, /left out of the map/)
    } finally {
      close()
    }
  })

  it('keeps the review of one entry out of another entry', () => {
    const { store, close } = freshStore()
    try {
      const project = seedEntry(store)
      // Two doors of the same module: the same line, reached twice.
      store.saveProfile({
        projectId: project.id,
        method: 'GET',
        path: '/api/credit/detail',
        title: '授信详情',
        status: 'draft',
        candidates: [
          {
            id: 'app/api/credit.py:34',
            file: 'app/api/credit.py',
            line: 34,
            kind: 'if',
            text: 'if score < threshold:',
            condition: 'score < threshold',
            importance: 0.9,
            reasons: [],
          },
        ],
      })

      reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [{ decision: 'app/api/credit.py:34', action: 'dismiss', reason: '不是规则' }],
      })

      const map = buildCoverageMap(store, {})
      const apply = map.rows.find((row) => row.path === '/api/credit/apply')
      const detail = map.rows.find((row) => row.path === '/api/credit/detail')

      assert.equal(apply.decisions.dismissed, 1, 'the entry that was reviewed knows it')
      assert.equal(
        detail.decisions.dismissed,
        0,
        'the other entry was never looked at, and must not look judged',
      )
      assert.equal(detail.decisions.unreviewed, 1)
    } finally {
      close()
    }
  })

  it('counts a point that was judged but never analysed as known', () => {
    const { store, close } = freshStore()
    try {
      seedEntry(store)
      // A point the analysis never mentioned: somebody looked at it anyway.
      reviewCandidates(store, {
        method: 'POST',
        path: '/api/credit/apply',
        projectRoot: ROOT,
        items: [{ decision: 'app/api/credit.py:90', action: 'dismiss', reason: '只是日志' }],
      })

      const map = buildCoverageMap(store, {})
      const row = map.rows[0]
      assert.equal(row.decisions.total, 4, 'the judged point is part of the entry')
      assert.equal(row.decisions.dismissed, 1)
      assert.equal(row.decisions.unreviewed, 3)

      const decisions = map.dimensions.find((dimension) => dimension.key === 'decisions')
      assert.equal(decisions.total, 4)
      assert.equal(decisions.covered, 1)
    } finally {
      close()
    }
  })
})
