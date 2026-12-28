/**
 * The version of the core.
 *
 * The number is written in one place — `src/version.ts` — and the package
 * says it too. These tests hold the two together, so a release cannot ship a
 * version nobody can read from the tool.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

import { CORE_VERSION } from '../lib/index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

describe('the version of the core', () => {
  it('is the version the package declares', () => {
    assert.equal(CORE_VERSION, pkg.version)
  })

  it('looks like a version', () => {
    assert.match(CORE_VERSION, /^\d+\.\d+\.\d+$/)
  })
})
