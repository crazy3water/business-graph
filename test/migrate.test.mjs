/**
 * Bringing an old database up to date.
 *
 * A database written by an earlier version has to survive: the rules people
 * confirmed are the one thing in here that cannot be rewritten.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'

import { MIGRATIONS } from '../lib/db.js'
import { KnowledgeStore, SCHEMA_VERSION, openDatabase } from '../lib/index.js'

const temporary = mkdtempSync(join(tmpdir(), 'business-graph-migrate-'))
after(() => rmSync(temporary, { recursive: true, force: true }))

/**
 * Build a database as an earlier version would have left it.
 *
 * @param {number} version The version to stop at.
 */
function oldDatabase(version) {
  const path = join(temporary, `v${version}.db`)
  const db = new DatabaseSync(path)
  for (const migration of MIGRATIONS) {
    if (migration.version > version) break
    for (const statement of migration.statements) db.exec(statement)
  }
  // The version an earlier version would have written down.
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  )`)
  db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(version, 1)
  return { path, db }
}

describe('migrating an old database', () => {
  it('adds the branches column to a database of the second version', () => {
    const old = oldDatabase(2)
    old.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, framework, route_count, created_at, updated_at)
         VALUES ('p1', 'repo', '/tmp/repo', '', 1, 1, 1)`,
      )
      .run()
    old.db
      .prepare(
        `INSERT INTO api_profiles (id, project_id, method, path, status, rules, chain, created_at, updated_at)
         VALUES ('pr1', 'p1', 'GET', '/api/alerts', 'confirmed', '[]', '[]', 1, 1)`,
      )
      .run()
    old.db.close()

    const database = openDatabase({ path: old.path })
    try {
      assert.equal(database.version, SCHEMA_VERSION)

      const columns = database.db
        .prepare('PRAGMA table_info(api_profiles)')
        .all()
        .map((column) => column.name)
      assert.ok(columns.includes('candidates'), 'the branches column is there')

      // The profile that was there before the migration still reads, and it
      // has no branches yet.
      const store = new KnowledgeStore(database.db)
      const profile = store.getProfileByRoute('p1', 'GET', '/api/alerts')
      assert.ok(profile, 'the old profile survives')
      assert.equal(profile.status, 'confirmed')
      assert.deepEqual(profile.candidates, [])
      assert.deepEqual(profile.rules, [])
    } finally {
      database.close()
    }
  })

  it('opens a database that does not exist yet', () => {
    const database = openDatabase({ path: join(temporary, 'fresh', 'new.db') })
    try {
      assert.equal(database.version, SCHEMA_VERSION)
      const tables = database.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
      assert.ok(tables.includes('api_profiles'))
      assert.ok(tables.includes('aliases'))
    } finally {
      database.close()
    }
  })

  it('gives a database of the third version the table for the runtime relations', () => {
    const old = oldDatabase(3)
    old.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, framework, route_count, created_at, updated_at)
         VALUES ('p1', 'repo', '/tmp/repo', '', 1, 1, 1)`,
      )
      .run()
    old.db
      .prepare(
        `INSERT INTO api_profiles (id, project_id, method, path, status, rules, chain, candidates, created_at, updated_at)
         VALUES ('pr1', 'p1', 'GET', '/api/alerts', 'confirmed', '[]', '[]', '[]', 1, 1)`,
      )
      .run()
    old.db.close()

    const database = openDatabase({ path: old.path })
    try {
      assert.equal(database.version, SCHEMA_VERSION)

      const tables = database.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
      assert.ok(tables.includes('api_bindings'), 'the table for runtime relations is there')

      // The confirmed knowledge of the old database is still there.
      const store = new KnowledgeStore(database.db)
      const profile = store.getProfileByRoute('p1', 'GET', '/api/alerts')
      assert.ok(profile, 'the old profile survives')
      assert.equal(profile.status, 'confirmed')

      // And the new table starts empty. The tool does not read it any more —
      // the relations between boundaries are written down as links — but the
      // table stays, so a database of an older version still opens.
      const bindings = database.db
        .prepare('SELECT COUNT(*) AS count FROM api_bindings')
        .get()
      assert.equal(bindings.count, 0)
    } finally {
      database.close()
    }
  })
})
