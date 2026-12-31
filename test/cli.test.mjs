/**
 * The command line: how the words are read.
 *
 * The flags may stand before the command or after it, and a switch must not
 * swallow the name of the command. These tests cover that reading, because a
 * tool that answers the wrong question is worse than one that stays silent.
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { runCli } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-cli-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

const ROOT = '/tmp/repo-cli'

/**
 * Run the command line and collect what it said.
 */
async function cli(argv) {
  const out = []
  const err = []
  const code = await runCli({
    argv,
    cwd: temporary,
    env: { ...process.env, BUSINESS_GRAPH_HOME: temporary },
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  })
  return { code, out: out.join(''), err: err.join('') }
}

describe('reading the words', () => {
  it('answers the help when nothing was asked', async () => {
    const result = await cli([])
    assert.equal(result.code, 0)
    assert.match(result.out, /business-graph/)
    assert.match(result.out, /chains/)
  })

  it('reads the command even when the flags stand in front of it', async () => {
    const front = await cli(['--home', temporary, 'version'])
    const back = await cli(['version', '--home', temporary])
    assert.equal(front.code, 0)
    assert.equal(front.out, back.out)
    assert.match(front.out, /\d+\.\d+\.\d+/)
  })

  it('does not let a switch swallow the command', async () => {
    const result = await cli(['--json', 'version'])
    assert.equal(result.code, 0)
    assert.match(result.out, /\d+\.\d+\.\d+/)
  })

  it('reads a value flag as a value', async () => {
    const result = await cli(['version', '--home', temporary])
    assert.equal(result.code, 0)
  })

  it('reads the CodeGraph flags as values', async () => {
    const slow = join(temporary, 'slow-codegraph')
    writeFileSync(slow, '#!/bin/sh\nsleep 5\n')
    chmodSync(slow, 0o755)
    const result = await cli([
      'catalog',
      '--project',
      temporary,
      '--codegraph-bin',
      slow,
      '--codegraph-timeout',
      '300',
    ])
    assert.match(result.err, /stopped after 300ms/)
    assert.match(result.err, /CODEGRAPH_TIMEOUT_MS/)
  })
})

describe('the doors of a repository', () => {
  /**
   * A CodeGraph that answers just enough for the doors to be found.
   */
  function fakeCodeGraph(name) {
    const path = join(temporary, name)
    writeFileSync(
      path,
      [
        '#!/bin/sh',
        'case "$1" in',
        '  status) echo \'{"initialized":true,"nodesByKind":{"route":0},"languages":["py"]}\' ;;',
        '  callees) echo \'{"targets":[],"callees":[]}\' ;;',
        '  *) echo \'{}\' ;;',
        'esac',
        '',
      ].join('\n'),
    )
    chmodSync(path, 0o755)
    return path
  }

  it('puts a door in by hand — that is how a chain begins', async () => {
    const repo = join(temporary, 'repo-door')
    mkdirSync(join(repo, 'app/jobs'), { recursive: true })
    writeFileSync(
      join(repo, 'app/jobs/nightly.py'),
      ['def run():', '    return 1', ''].join('\n'),
    )

    const result = await cli([
      'boundary',
      'new',
      '--kind',
      'job',
      '--identity',
      'nightly.run',
      '--file',
      'app/jobs/nightly.py',
      '--line',
      '1',
      '--chain',
      '夜班管道',
      '--project',
      repo,
      '--codegraph-bin',
      fakeCodeGraph('cg-door'),
    ])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /door added: JOB nightly\.run/)
    assert.match(result.out, /chain: 夜班管道/)
  })

  it('puts a door in by hand with the plain verb, too', async () => {
    const repo = join(temporary, 'repo-door-plain')
    mkdirSync(join(repo, 'app/jobs'), { recursive: true })
    writeFileSync(
      join(repo, 'app/jobs/nightly.py'),
      ['def run():', '    return 1', ''].join('\n'),
    )

    const result = await cli([
      'boundary',
      'add',
      '--kind',
      'job',
      '--identity',
      'nightly.run',
      '--file',
      'app/jobs/nightly.py',
      '--line',
      '1',
      '--project',
      repo,
      '--codegraph-bin',
      fakeCodeGraph('cg-door-plain'),
    ])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /door added: JOB nightly\.run/)
  })

  it('takes a door out again', async () => {
    const repo = join(temporary, 'repo-door-rm')
    mkdirSync(join(repo, 'app/jobs'), { recursive: true })
    writeFileSync(
      join(repo, 'app/jobs/nightly.py'),
      ['def run():', '    return 1', ''].join('\n'),
    )

    const added = await cli([
      'boundary',
      'add',
      '--kind',
      'job',
      '--identity',
      'nightly.run',
      '--file',
      'app/jobs/nightly.py',
      '--line',
      '1',
      '--project',
      repo,
      '--codegraph-bin',
      fakeCodeGraph('cg-door-rm'),
    ])
    assert.equal(added.code, 0, added.err)

    const removed = await cli([
      'boundary',
      'rm',
      '--method',
      'JOB',
      '--path',
      'nightly.run',
      '--project',
      repo,
      '--codegraph-bin',
      fakeCodeGraph('cg-door-rm'),
    ])
    assert.equal(removed.code, 0, removed.err)
    assert.match(removed.out, /door removed: JOB nightly\.run/)
  })

  it('writes the rules under their own verb', async () => {
    const repo = join(temporary, 'repo-rule')
    mkdirSync(repo, { recursive: true })

    const added = await cli([
      'boundary',
      'rule',
      'add',
      '--name',
      'rpc-classes',
      '--kind',
      'rpc',
      '--annotation',
      '@RPC',
      '--project',
      repo,
    ])
    assert.equal(added.code, 0, added.err)
    assert.match(added.out, /rule saved/)

    const listed = await cli(['boundary', 'rule', 'list', '--project', repo])
    assert.equal(listed.code, 0, listed.err)
    assert.match(listed.out, /rpc-classes/)

    const removed = await cli(['boundary', 'rule', 'rm', 'rpc-classes', '--project', repo])
    assert.equal(removed.code, 0, removed.err)
    assert.match(removed.out, /rule removed: rpc-classes/)
  })

  it('finds the doors the rules point at', async () => {
    const repo = join(temporary, 'repo-scan')
    mkdirSync(join(repo, 'app/rpc'), { recursive: true })
    writeFileSync(
      join(repo, 'app/rpc/order_service.py'),
      ['@RPC', 'class OrderService:', '    def create(self):', '        return 1', ''].join('\n'),
    )
    mkdirSync(join(repo, '.business-graph'), { recursive: true })
    writeFileSync(
      join(repo, '.business-graph/boundaries.yaml'),
      [
        'rules:',
        '  - name: rpc-classes',
        '    kind: rpc',
        '    scope: class',
        '    match:',
        '      annotations: ["@RPC"]',
        '      path: "**/rpc/**"',
        '    identity: "{class}"',
        '    chain: "订单"',
        '',
      ].join('\n'),
    )

    const result = await cli([
      'boundary',
      'scan',
      '--project',
      repo,
      '--codegraph-bin',
      fakeCodeGraph('cg-scan'),
    ])
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /1 door\(s\) found/)
  })
})

describe('a chain a person writes down', () => {
  /**
   * A repository with two jobs in it, and a CodeGraph that knows nothing.
   */
  function repoWithTwoJobs(name) {
    const repo = join(temporary, name)
    mkdirSync(join(repo, 'app/jobs'), { recursive: true })
    writeFileSync(
      join(repo, 'app/jobs/nightly.py'),
      ['def run():', '    return 1', ''].join('\n'),
    )
    writeFileSync(
      join(repo, 'app/jobs/morning.py'),
      ['def run():', '    return 2', ''].join('\n'),
    )
    const graph = join(temporary, `cg-${name}`)
    writeFileSync(
      graph,
      [
        '#!/bin/sh',
        'case "$1" in',
        '  status) echo \'{"initialized":true,"nodesByKind":{"route":0},"languages":["py"]}\' ;;',
        '  callees) echo \'{"targets":[],"callees":[]}\' ;;',
        '  *) echo \'{}\' ;;',
        'esac',
        '',
      ].join('\n'),
    )
    chmodSync(graph, 0o755)
    return { repo, graph }
  }

  it('writes a chain down and reads it back', async () => {
    const { repo, graph } = repoWithTwoJobs('repo-chain-write')

    const created = await cli([
      'chain',
      'create',
      '夜班管道',
      '--title',
      '夜里的那一趟',
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(created.code, 0, created.err)
    assert.match(created.out, /夜班管道/)

    const read = await cli(['chain', '夜班管道', '--project', repo, '--codegraph-bin', graph])
    assert.equal(read.code, 0, read.err)
    assert.match(read.out, /夜里的那一趟/)
  })

  it('starts a chain when a door is put in by hand', async () => {
    const { repo, graph } = repoWithTwoJobs('repo-chain-door')

    const added = await cli([
      'boundary',
      'new',
      '--kind',
      'job',
      '--identity',
      'nightly.run',
      '--file',
      'app/jobs/nightly.py',
      '--line',
      '1',
      '--chain',
      '夜班管道',
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(added.code, 0, added.err)

    const read = await cli(['chain', '夜班管道', '--project', repo, '--codegraph-bin', graph])
    assert.match(read.out, /nightly\.run/)
    // The order was written down: it is no longer worked out.
    assert.match(read.out, /顺序已写定/)
  })

  it('moves a door and takes it out again', async () => {
    const { repo, graph } = repoWithTwoJobs('repo-chain-move')
    for (const [identity, file] of [
      ['nightly.run', 'app/jobs/nightly.py'],
      ['morning.run', 'app/jobs/morning.py'],
    ]) {
      const added = await cli([
        'boundary',
        'new',
        '--kind',
        'job',
        '--identity',
        identity,
        '--file',
        file,
        '--line',
        '1',
        '--chain',
        '夜班管道',
        '--project',
        repo,
        '--codegraph-bin',
        graph,
      ])
      assert.equal(added.code, 0, added.err)
    }

    const moved = await cli([
      'chain',
      'move',
      '夜班管道',
      'JOB',
      'morning.run',
      '--to',
      '1',
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(moved.code, 0, moved.err)
    assert.match(moved.out, /1\. JOB morning\.run/)

    const removed = await cli([
      'chain',
      'rm',
      '夜班管道',
      'JOB',
      'morning.run',
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(removed.code, 0, removed.err)
    assert.doesNotMatch(removed.out, /morning\.run/)
  })

  it('writes down what two steps of one chain hand to each other', async () => {
    const { repo, graph } = repoWithTwoJobs('repo-chain-reason')
    for (const [identity, file] of [
      ['nightly.run', 'app/jobs/nightly.py'],
      ['morning.run', 'app/jobs/morning.py'],
    ]) {
      const added = await cli([
        'boundary',
        'new',
        '--kind',
        'job',
        '--identity',
        identity,
        '--file',
        file,
        '--line',
        '1',
        '--chain',
        '夜班管道',
        '--project',
        repo,
        '--codegraph-bin',
        graph,
      ])
      assert.equal(added.code, 0, added.err)
    }

    // The two steps stand next to each other, but nobody has said why.
    const asked = await cli(['seams', '--project', repo, '--codegraph-bin', graph])
    assert.equal(asked.code, 0, asked.err)
    assert.match(asked.out, /还没写为什么/)
    assert.match(asked.out, /propose link "夜班管道"/)

    // One chain name is enough when the two steps are of that same chain.
    const proposed = await cli([
      'propose',
      'link',
      '夜班管道',
      '--from-method',
      'JOB',
      '--from-path',
      'nightly.run',
      '--to-method',
      'JOB',
      '--to-path',
      'morning.run',
      '--reason',
      '夜里的盘后结果交给早班',
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(proposed.code, 0, proposed.err)
    const id = /id:\s*([0-9a-f-]{36})/.exec(proposed.out)
    assert.ok(id, proposed.out)

    const approved = await cli([
      'approve',
      id[1],
      '--project',
      repo,
      '--codegraph-bin',
      graph,
    ])
    assert.equal(approved.code, 0, approved.err)

    const read = await cli(['chain', '夜班管道', '--project', repo, '--codegraph-bin', graph])
    assert.match(read.out, /夜里的盘后结果交给早班/)
    // The question is not asked a second time.
    const askedAgain = await cli(['seams', '--project', repo, '--codegraph-bin', graph])
    assert.doesNotMatch(askedAgain.out, /还没写为什么/)
  })
})

describe('reading a whole project', () => {
  it('walks every entry of the index in one call', async () => {
    const fake = join(temporary, 'fake-codegraph')
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        'case "$1" in',
        '  status) echo \'{"initialized":true,"nodesByKind":{"route":3},"languages":["ts"]}\' ;;',
        '  query) echo \'[{"node":{"id":"r1","name":"GET /api/a","filePath":"app.ts","startLine":1,"language":"ts"}},{"node":{"id":"r2","name":"POST /api/b","filePath":"app.ts","startLine":9,"language":"ts"}},{"node":{"id":"r3","name":"/screen","filePath":"router.tsx","startLine":3,"language":"tsx"}}]\' ;;',
        '  callees) echo \'{"targets":[]}\' ;;',
        '  *) echo \'{}\' ;;',
        'esac',
        '',
      ].join('\n'),
    )
    chmodSync(fake, 0o755)

    const repo = join(temporary, 'repo-all')
    mkdirSync(repo, { recursive: true })
    writeFileSync(join(repo, 'app.ts'), 'export function a() {\n  if (x) return 1\n}\n')

    const result = await cli([
      'analyze',
      '--all',
      '--project',
      repo,
      '--codegraph-bin',
      fake,
    ])
    assert.equal(result.code, 0)
    assert.match(result.out, /analysed 2 of 2 entries/)
    // A page route has no method: it is not an entry of the product.
    assert.match(result.out, /skipped 1 page routes/)
    // The two entries are in the store now.
    const list = await cli(['list', '--project', repo])
    assert.match(list.out, /GET\s+\/api\/a/)
    assert.match(list.out, /POST\s+\/api\/b/)
  })
})
