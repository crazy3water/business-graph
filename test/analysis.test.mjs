/**
 * The analysis: route resolution, decision extraction and the digest.
 *
 * These are the parts that turn code into the raw material of a business
 * rule, so they are tested on inputs taken from a real backend.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  buildAnalysisDigest,
  buildProfileDigest,
  classifyLine,
  collectDecisionCandidates,
  isTrivialCondition,
  pathShape,
  resolveRoute,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-analysis-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A route as CodeGraph reports it.
 */
function route(method, path, file, line) {
  return { method, path, file, line, symbol: `${method} ${path}` }
}

describe('path shapes', () => {
  it('hides path parameters', () => {
    assert.equal(pathShape('/api/alerts/12'), '/api/alerts/*')
    assert.equal(pathShape('/api/alerts/{ts}'), '/api/alerts/*')
    assert.equal(pathShape('/api/alerts/:ts'), '/api/alerts/*')
    assert.equal(pathShape('/API/Alerts/'), '/api/alerts')
    assert.equal(pathShape('/'), '/')
  })
})

describe('route resolution', () => {
  const routes = [
    route('GET', '/api/alerts', 'backend/app/api/alerts.py', 19),
    route('POST', '/api/alerts', 'backend/app/api/alerts.py', 97),
    route('DELETE', '/api/alerts/{ts}', 'backend/app/api/alerts.py', 58),
    route('GET', '/api/strategies', 'backend/app/api/strategies.py', 12),
  ]

  it('prefers an exact match', () => {
    const resolved = resolveRoute(routes, 'GET', '/api/alerts')
    assert.equal(resolved?.match, 'exact')
    assert.equal(resolved?.route.file, 'backend/app/api/alerts.py')
    assert.equal(resolved?.route.line, 19)
  })

  it('matches a path parameter', () => {
    const resolved = resolveRoute(routes, 'DELETE', '/api/alerts/20240101')
    assert.equal(resolved?.match, 'path-parameters')
    assert.equal(resolved?.route.path, '/api/alerts/{ts}')
  })

  it('keeps the alternatives of a near miss', () => {
    const resolved = resolveRoute(routes, 'GET', '/api/alert')
    assert.ok(resolved)
    assert.ok(resolved.alternatives.length >= 1)
  })

  it('returns nothing when nothing resembles the entry', () => {
    assert.equal(resolveRoute(routes, 'GET', '/completely/different'), null)
  })
})

describe('decision classification', () => {
  it('recognises an if statement that guards a rule', () => {
    const candidate = classifyLine(
      'if ext_columns and events:',
      'backend/app/api/alerts.py',
      38,
    )
    assert.ok(candidate)
    assert.equal(candidate.kind, 'if')
    assert.equal(candidate.line, 38)
    assert.ok(candidate.condition.includes('ext_columns'))
    assert.ok(candidate.importance > 0.5)
    assert.ok(candidate.reasons.length >= 2)
  })

  it('recognises a switch case', () => {
    const candidate = classifyLine('case "strategy":', 'a.py', 112)
    assert.ok(candidate)
    assert.equal(candidate.kind, 'case')
  })

  it('recognises a ternary', () => {
    const candidate = classifyLine(
      'limit = 100 if user.is_admin else 10',
      'a.py',
      7,
    )
    assert.ok(candidate)
    assert.equal(candidate.kind, 'ternary')
  })

  it('ignores technical conditions', () => {
    assert.equal(classifyLine('if len(rows) == 0:', 'a.py', 3), null)
    assert.equal(classifyLine('if value is None:', 'a.py', 4), null)
    assert.ok(isTrivialCondition('len(rows) == 0'))
    assert.ok(!isTrivialCondition('status == "active"'))
  })

  it('ignores comments and blank lines', () => {
    assert.equal(classifyLine('# if status == "active":', 'a.py', 5), null)
    assert.equal(classifyLine('', 'a.py', 6), null)
  })
})

describe('decision candidates in a repository', () => {
  it('finds the decisions in a file and skips the tests', () => {
    const root = join(temporary, 'repo')
    mkdirSync(join(root, 'backend/app/api'), { recursive: true })
    writeFileSync(
      join(root, 'backend/app/api/alerts.py'),
      [
        'from fastapi import APIRouter',
        '',
        'router = APIRouter()',
        '',
        '',
        'def list_alerts(source: str = "all"):',
        '    if source == "strategy":',
        '        return strategy_alerts()',
        '    if source == "manual":',
        '        return manual_alerts()',
        '    return all_alerts()',
        '',
      ].join('\n'),
      'utf8',
    )
    writeFileSync(
      join(root, 'backend/app/api/test_alerts.py'),
      ['def test_x():', '    if True:', '        pass'].join('\n'),
      'utf8',
    )

    const candidates = collectDecisionCandidates(root, [
      'backend/app/api/alerts.py',
      'backend/app/api/test_alerts.py',
    ])
    assert.ok(candidates.length >= 2)
    assert.ok(candidates.every((candidate) => candidate.file.endsWith('alerts.py')))
    assert.ok(candidates.some((candidate) => candidate.condition.includes('strategy')))
    assert.ok(candidates.some((candidate) => candidate.condition.includes('manual')))
  })
})

describe('the digest', () => {
  const analysis = {
    project: { id: 'p1', name: 'repo', rootPath: '/tmp/repo', framework: 'python', routeCount: 1 },
    route: { method: 'GET', path: '/api/alerts', file: 'backend/app/api/alerts.py', line: 19 },
    match: 'exact',
    entry: {
      file: 'backend/app/api/alerts.py',
      line: 20,
      signature: 'def list_alerts(source: str = "all") -> list[Alert]',
      parameters: ['source'],
    },
    chain: [
      {
        symbol: 'list_alerts',
        file: 'backend/app/api/alerts.py',
        line: 20,
        kind: 'function',
        role: 'handler',
        depth: 0,
      },
    ],
    dependencies: ['sqlalchemy'],
    candidates: [
      {
        file: 'backend/app/api/alerts.py',
        line: 38,
        kind: 'if',
        text: 'if ext_columns and events:',
        condition: 'ext_columns and events',
        importance: 0.65,
        reasons: [],
      },
    ],
    alternatives: [],
    files: ['backend/app/api/alerts.py'],
    warnings: [],
  }

  it('names the entry, the chain and every decision with a line', () => {
    const digest = buildAnalysisDigest(analysis)
    assert.ok(digest.includes('GET /api/alerts'))
    assert.ok(digest.includes('backend/app/api/alerts.py:19'))
    assert.ok(digest.includes('backend/app/api/alerts.py:38'))
    assert.ok(digest.includes('if ext_columns and events:'))
    assert.ok(digest.includes('sqlalchemy'))
    assert.ok(digest.includes('def list_alerts'))
  })

  it('writes the rules and their evidence of a profile', () => {
    const digest = buildProfileDigest({
      id: 'x1',
      projectId: 'p1',
      projectName: 'repo',
      method: 'GET',
      path: '/api/alerts',
      title: '预警列表',
      summary: '返回预警',
      product: '预警中心',
      tags: [],
      status: 'confirmed',
      rules: [
        {
          id: 'r1',
          title: '仅展示生效中的预警',
          statement: '只返回 status=active 的预警记录',
          kind: 'caliber',
          evidence: [{ file: 'backend/app/api/alerts.py', line: 38 }],
        },
      ],
      chain: [],
      dependencies: [],
      dataContract: {},
      coverage: { state: 'untested', rules: {} },
      sourceRefs: [],
      createdAt: 0,
      updatedAt: 0,
      confirmedAt: 1,
    })
    assert.ok(digest.includes('仅展示生效中的预警'))
    assert.ok(digest.includes('backend/app/api/alerts.py:38'))
  })
})
