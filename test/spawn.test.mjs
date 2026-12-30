/**
 * Starting the CodeGraph CLI on every platform.
 *
 * The interesting case is Windows, where npm installs the CLI as
 * `codegraph.cmd`: Node finds neither the bare name nor the batch file, so
 * the plan has to find the JavaScript entry and run it with our own Node.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  escapeWindowsArgument,
  findCodeGraphEntry,
  planSpawn,
  resolveBinary,
  resolveTimeout,
  DEFAULT_TIMEOUT_MS,
  describeFailure,
} from '../lib/index.js'

/**
 * A fake global npm prefix with the CodeGraph package in it.
 */
function fakeInstall() {
  const prefix = mkdtempSync(join(tmpdir(), 'bg-spawn-'))
  const directory = join(prefix, 'node_modules', '@colbymchenry', 'codegraph')
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({ name: '@colbymchenry/codegraph', bin: { codegraph: 'npm-shim.js' } }),
  )
  writeFileSync(join(directory, 'npm-shim.js'), '// shim\n')
  return prefix
}

describe('resolveBinary', () => {
  it('prefers the explicit path', () => {
    assert.equal(resolveBinary('/opt/cg/codegraph', { CODEGRAPH_BIN: '/other' }), '/opt/cg/codegraph')
  })

  it('falls back to the environment', () => {
    assert.equal(resolveBinary(undefined, { CODEGRAPH_BIN: '/opt/cg/codegraph' }), '/opt/cg/codegraph')
  })

  it('falls back to the plain name', () => {
    assert.equal(resolveBinary(undefined, {}), 'codegraph')
  })
})

describe('resolveTimeout', () => {
  it('gives a large project a minute by default', () => {
    assert.equal(resolveTimeout(undefined, {}), 60_000)
    assert.equal(DEFAULT_TIMEOUT_MS, 60_000)
  })

  it('prefers the explicit value', () => {
    assert.equal(resolveTimeout(120_000, { CODEGRAPH_TIMEOUT_MS: '90000' }), 120_000)
  })

  it('reads the environment', () => {
    assert.equal(resolveTimeout(undefined, { CODEGRAPH_TIMEOUT_MS: '90000' }), 90_000)
  })

  it('ignores a value that makes no sense', () => {
    assert.equal(resolveTimeout(undefined, { CODEGRAPH_TIMEOUT_MS: 'soon' }), 60_000)
    assert.equal(resolveTimeout(undefined, { CODEGRAPH_TIMEOUT_MS: '0' }), 60_000)
    assert.equal(resolveTimeout(-1, {}), 60_000)
  })
})

describe('describeFailure', () => {
  it('says what to do when the CLI is missing', () => {
    const detail = describeFailure({ code: 'ENOENT' }, 'codegraph')
    assert.match(detail, /npm i -g @colbymchenry\/codegraph/)
    assert.match(detail, /CODEGRAPH_BIN/)
  })

  it('says what to do when the CLI was stopped for time', () => {
    const detail = describeFailure({ killed: true, signal: 'SIGTERM' }, 'codegraph', 60_000)
    assert.match(detail, /60s/)
    assert.match(detail, /CODEGRAPH_TIMEOUT_MS/)
  })

  it('has nothing to say about an ordinary failure', () => {
    assert.equal(describeFailure({ code: 1, message: 'boom' }, 'codegraph'), undefined)
  })
})

describe('planSpawn', () => {
  it('runs the binary directly off Windows', () => {
    const plan = planSpawn('codegraph', ['routes', '-j'], { platform: 'linux' })
    assert.equal(plan.file, 'codegraph')
    assert.deepEqual(plan.args, ['routes', '-j'])
    assert.equal(plan.verbatim, false)
  })

  it('runs a JavaScript entry with our own Node on Windows', () => {
    const plan = planSpawn('C:\\cg\\npm-shim.js', ['routes'], {
      platform: 'win32',
      env: {},
      execPath: 'C:\\nodejs\\node.exe',
    })
    assert.equal(plan.file, 'C:\\nodejs\\node.exe')
    assert.deepEqual(plan.args, ['C:\\cg\\npm-shim.js', 'routes'])
  })

  it('finds the installed package on Windows', () => {
    const prefix = fakeInstall()
    const plan = planSpawn('codegraph', ['routes', '-j'], {
      platform: 'win32',
      env: { npm_config_prefix: prefix },
      execPath: 'C:\\nodejs\\node.exe',
    })
    assert.equal(plan.file, 'C:\\nodejs\\node.exe')
    assert.equal(
      plan.args[0],
      join(prefix, 'node_modules', '@colbymchenry', 'codegraph', 'npm-shim.js'),
    )
    assert.deepEqual(plan.args.slice(1), ['routes', '-j'])
  })

  it('uses the shell when the package is nowhere to be found', () => {
    const plan = planSpawn('codegraph.cmd', ['routes'], {
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      execPath: 'C:\\nodejs\\node.exe',
    })
    assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe')
    assert.equal(plan.args[0], '/d')
    assert.equal(plan.args[1], '/s')
    assert.equal(plan.args[2], '/c')
    assert.match(plan.args[3], /codegraph\.cmd/)
    assert.equal(plan.verbatim, true)
  })
})

describe('findCodeGraphEntry', () => {
  it('reads the bin field of the installed package', () => {
    const prefix = fakeInstall()
    const entry = findCodeGraphEntry(
      { npm_config_prefix: prefix },
      join(prefix, 'bin', 'node'),
    )
    assert.equal(
      entry,
      join(prefix, 'node_modules', '@colbymchenry', 'codegraph', 'npm-shim.js'),
    )
  })

  it('finds nothing when the package is not installed', () => {
    const prefix = mkdtempSync(join(tmpdir(), 'bg-empty-'))
    assert.equal(findCodeGraphEntry({ npm_config_prefix: prefix }, 'C:\\nodejs\\node.exe'), null)
  })
})

describe('escapeWindowsArgument', () => {
  it('quotes the argument', () => {
    assert.equal(escapeWindowsArgument('routes'), '"routes"')
  })

  it('keeps a space inside one argument', () => {
    assert.equal(escapeWindowsArgument('a b'), '"a b"')
  })

  it('doubles the backslashes in front of a quote', () => {
    assert.equal(escapeWindowsArgument('a"b'), '"a\\"b"')
  })

  it('doubles a trailing backslash', () => {
    assert.equal(escapeWindowsArgument('a\\'), '"a\\\\"')
  })

  it('neutralises a percent sign', () => {
    assert.equal(escapeWindowsArgument('%PATH%'), '"%%PATH%%"')
  })
})
