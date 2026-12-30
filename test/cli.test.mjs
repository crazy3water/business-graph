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
