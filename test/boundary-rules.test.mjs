/**
 * The boundary rules of a repository.
 *
 * CodeGraph knows the doors of a program: the routes it can see. It does not
 * know the doors a human knows: the RPC service, the queue consumer, the
 * scheduled job. A rule says how to recognise them, and the rules live in
 * the repository — next to the code they talk about, not in a database
 * somewhere else. These tests cover the reading and the writing of that file.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  boundaryRulesPath,
  describeBoundaryRule,
  loadBoundaryRules,
  renderRules,
  saveBoundaryRules,
} from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-boundary-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A fresh repository directory.
 */
function freshRepo() {
  const root = join(temporary, `repo-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  return root
}

describe('the boundary rules of a repository', () => {
  it('has no rules when the repository says nothing', () => {
    const root = freshRepo()
    assert.deepEqual(loadBoundaryRules(root), [])
    assert.equal(existsSync(boundaryRulesPath(root)), false)
  })

  it('writes the rules where the repository can see them', () => {
    const root = freshRepo()
    const path = saveBoundaryRules(root, [
      {
        name: 'rpc-classes',
        kind: 'rpc',
        scope: 'class',
        match: { annotations: ['@RPC', '@DubboService'], path: '**/rpc/**' },
        identity: '{package}.{class}#{method}',
        chain: '订单',
      },
    ])

    assert.equal(path, boundaryRulesPath(root))
    assert.ok(existsSync(path), 'the file is there')
    assert.ok(path.endsWith(join('.business-graph', 'boundaries.yaml')))
  })

  it('reads back what it wrote', () => {
    const root = freshRepo()
    const rules = [
      {
        name: 'rpc-classes',
        kind: 'rpc',
        scope: 'class',
        match: { annotations: ['@RPC', '@DubboService'], path: '**/rpc/**' },
        identity: '{package}.{class}#{method}',
        chain: '订单',
      },
      {
        name: 'jobs',
        kind: 'job',
        match: { symbol: 'run_*' },
        chain: '巡检',
      },
    ]
    saveBoundaryRules(root, rules)

    const loaded = loadBoundaryRules(root)
    assert.equal(loaded.length, 2)
    assert.deepEqual(loaded[0], rules[0])
    assert.deepEqual(loaded[1], rules[1])
  })

  it('keeps a name with a space and a chain with a Chinese name', () => {
    const root = freshRepo()
    const rules = [
      { name: 'the rules of the market', kind: 'job', chain: '行情采集' },
      { name: 'rules-with-dash', kind: 'other' },
    ]
    saveBoundaryRules(root, rules)

    const loaded = loadBoundaryRules(root)
    assert.equal(loaded[0].name, 'the rules of the market')
    assert.equal(loaded[0].chain, '行情采集')
    assert.equal(loaded[1].name, 'rules-with-dash')
  })

  it('says no when the file is not there', () => {
    const root = freshRepo()
    saveBoundaryRules(root, [])
    // An empty list is written as a list with no items; it must read back as
    // no rules, not as a broken file.
    assert.deepEqual(loadBoundaryRules(root), [])
  })

  it('refuses a rule that says nothing about itself', () => {
    const root = freshRepo()
    const path = boundaryRulesPath(root)
    mkdirSync(join(root, '.business-graph'), { recursive: true })
    writeFileSync(path, 'version: 1\nrules:\n  - kind: rpc\n')

    assert.throws(() => loadBoundaryRules(root), /has no name/)
  })

  it('refuses a kind it does not know', () => {
    const root = freshRepo()
    const path = boundaryRulesPath(root)
    mkdirSync(join(root, '.business-graph'), { recursive: true })
    writeFileSync(path, 'version: 1\nrules:\n  - name: what\n    kind: spaceship\n')

    assert.throws(() => loadBoundaryRules(root), /known kinds are/)
  })

  it('tells one line about a rule', () => {
    const line = describeBoundaryRule({
      name: 'rpc-classes',
      kind: 'rpc',
      match: { annotations: ['@RPC'] },
      chain: '订单',
    })
    assert.match(line, /rpc-classes/)
    assert.match(line, /\[rpc\]/)
    assert.match(line, /annotations: @RPC/)
    assert.match(line, /chain: 订单/)
  })

  it('renders rules that can be read back', () => {
    const rules = [{ name: 'jobs', kind: 'job', match: { path: '**/jobs/**' } }]
    const text = renderRules(rules)
    assert.match(text, /^version: 1$/m)
    assert.match(text, /^rules:$/m)
    assert.match(text, /^ {2}- name: jobs$/m)
    assert.match(text, /^ {4}kind: job$/m)
  })
})
