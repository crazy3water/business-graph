/**
 * Finding the doors that carry no annotation.
 *
 * A lot of doors are not marked at all: they are the methods of a class that
 * implements a known interface — an RPC port, a job contract, a handler SPI.
 * A rule says "the classes that implement this interface are the doors", and
 * the scan finds them. These tests also cover the limits of the scan and the
 * directories it refuses to read.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { scanBoundaries } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-implements-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * A repository with one file, written by the test.
 */
function repoWith(files) {
  const root = join(temporary, `repo-${Math.random().toString(36).slice(2)}`)
  for (const [name, lines] of Object.entries(files)) {
    const path = join(root, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, lines.join('\n'))
  }
  return root
}

const JAVA_SERVICE = [
  'package com.example.order;',
  '',
  'public class OrderService implements OrderPort {',
  '    public void createOrder(String item) {',
  '        System.out.println(item);',
  '    }',
  '',
  '    private void helper() {',
  '    }',
  '}',
  '',
]

describe('a rule that names an interface', () => {
  it('finds the methods of a java class that implements it', () => {
    const root = repoWith({ 'OrderService.java': JAVA_SERVICE })
    const candidates = scanBoundaries(
      root,
      [
        {
          name: 'order-port',
          kind: 'rpc',
          match: { implements: 'OrderPort' },
          identity: '{package}.{class}#{method}',
        },
      ],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'createOrder')
    assert.equal(candidates[0].className, 'OrderService')
    assert.equal(candidates[0].identity, 'com.example.order.OrderService#createOrder')
    assert.equal(candidates[0].kind, 'rpc')
  })

  it('leaves the private methods alone', () => {
    const root = repoWith({ 'OrderService.java': JAVA_SERVICE })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(
      candidates.some((candidate) => candidate.symbol === 'helper'),
      false,
      'a private method is not a door',
    )
  })

  it('finds a class itself when the rule says so', () => {
    const root = repoWith({ 'OrderService.java': JAVA_SERVICE })
    const candidates = scanBoundaries(
      root,
      [
        {
          name: 'order-port',
          kind: 'rpc',
          scope: 'class',
          match: { implements: 'OrderPort' },
          identity: '{package}.{class}',
        },
      ],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'OrderService')
    assert.equal(candidates[0].identity, 'com.example.order.OrderService')
  })

  it('matches the name as it is written and by its last part', () => {
    const root = repoWith({ 'OrderService.java': JAVA_SERVICE })

    const bySimpleName = scanBoundaries(
      root,
      [{ name: 'p', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )
    const byFullName = scanBoundaries(
      root,
      [{ name: 'p', kind: 'rpc', match: { implements: 'com.example.order.OrderPort' } }],
      {},
    )

    assert.equal(bySimpleName.length, 1)
    assert.equal(byFullName.length, 1)
  })

  it('finds a typescript class that implements it', () => {
    const root = repoWith({
      'order.ts': [
        'export class OrderService implements OrderPort {',
        '  async createOrder(req: Request): Promise<Response> {',
        '    return null',
        '  }',
        '}',
        '',
      ],
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'createOrder')
  })

  it('finds a python class that takes the interface as its base', () => {
    const root = repoWith({
      'order_service.py': [
        'class OrderService(OrderPort):',
        '    def create_order(self, item):',
        '        return item',
        '',
        '    def _helper(self):',
        '        return None',
        '',
      ],
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'create_order')
  })

  it('finds a kotlin class that implements it', () => {
    const root = repoWith({
      'OrderService.kt': [
        'class OrderService(val id: String) : IOrderPort {',
        '    fun createOrder(item: String) {',
        '        println(item)',
        '    }',
        '}',
        '',
      ],
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'IOrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].symbol, 'createOrder')
  })

  it('leaves the classes that do not implement it alone', () => {
    const root = repoWith({
      'OrderService.java': JAVA_SERVICE,
      'OtherService.java': [
        'public class OtherService {',
        '    public void createOrder(String item) {',
        '    }',
        '}',
        '',
      ],
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].className, 'OrderService')
  })
})

describe('the limits of the scan', () => {
  it('stops at the number of doors one rule may find', () => {
    const root = repoWith({ 'OrderService.java': JAVA_SERVICE })
    const hits = []
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      { maxPerRule: 1, onLimit: (hit) => hits.push(hit) },
    )

    assert.equal(candidates.length, 1)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].kind, 'per-rule')
    assert.equal(hits[0].rule, 'order-port')
    assert.equal(hits[0].limit, 1)
  })

  it('stops at the number of files it may read', () => {
    const root = repoWith({
      'a/One.java': JAVA_SERVICE,
      'b/Two.java': JAVA_SERVICE,
      'c/Three.java': JAVA_SERVICE,
    })
    const hits = []
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      { maxFiles: 1, onLimit: (hit) => hits.push(hit) },
    )

    assert.equal(candidates.length, 1)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].kind, 'files')
    assert.equal(hits[0].limit, 1)
  })

  it('reads more files when nobody says otherwise', () => {
    const root = repoWith({
      'a/One.java': JAVA_SERVICE,
      'b/Two.java': JAVA_SERVICE,
      'c/Three.java': JAVA_SERVICE,
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 3)
  })
})

describe('the directories the scan does not read', () => {
  it('does not read the copy of the source under .coverage', () => {
    const root = repoWith({
      'OrderService.java': JAVA_SERVICE,
      '.coverage/bootstrap/OrderService.java': JAVA_SERVICE,
    })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].file, 'OrderService.java')
  })

  it('reads a directory called out', () => {
    const root = repoWith({ 'out/OrderService.java': JAVA_SERVICE })
    const candidates = scanBoundaries(
      root,
      [{ name: 'order-port', kind: 'rpc', match: { implements: 'OrderPort' } }],
      {},
    )

    assert.equal(candidates.length, 1)
    assert.equal(candidates[0].file, 'out/OrderService.java')
  })
})
