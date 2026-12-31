/**
 * SQLite storage for the business graph.
 *
 * The database lives in the tool's own home directory
 * (`~/.business-graph/business-graph.db` by default) and is opened in WAL mode
 * so that the host half can keep writing while the client half reads through
 * the IPC bridge.
 *
 * `node:sqlite` ships with Node itself, so there is no native module to
 * compile and no ABI to keep in sync with the DSH runtime.
 *
 * The table names still carry the `api_` prefix of the first version: a
 * product entry is stored in `api_profiles`. Renaming them would buy a nicer
 * word and cost a data migration, so they stayed.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/** Current schema version. Bump this and append a migration below. */
export const SCHEMA_VERSION = 11

/** A single forward migration step. */
export interface Migration {
  readonly version: number
  readonly name: string
  readonly statements: readonly string[]
}

/**
 * Ordered migration list. Never edit an applied migration — append a new one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS projects (
         id           TEXT PRIMARY KEY,
         name         TEXT NOT NULL,
         root_path    TEXT NOT NULL UNIQUE,
         framework    TEXT NOT NULL DEFAULT '',
         route_count  INTEGER NOT NULL DEFAULT 0,
         created_at   INTEGER NOT NULL,
         updated_at   INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS api_profiles (
         id             TEXT PRIMARY KEY,
         project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         method         TEXT NOT NULL,
         path           TEXT NOT NULL,
         operation_id   TEXT NOT NULL DEFAULT '',
         title          TEXT NOT NULL DEFAULT '',
         summary        TEXT NOT NULL DEFAULT '',
         product        TEXT NOT NULL DEFAULT '',
         tags           TEXT NOT NULL DEFAULT '[]',
         status         TEXT NOT NULL DEFAULT 'draft',
         rules          TEXT NOT NULL DEFAULT '[]',
         chain          TEXT NOT NULL DEFAULT '[]',
         dependencies   TEXT NOT NULL DEFAULT '[]',
         data_contract  TEXT NOT NULL DEFAULT '{}',
         coverage       TEXT NOT NULL DEFAULT '{}',
         source_refs    TEXT NOT NULL DEFAULT '[]',
         created_at     INTEGER NOT NULL,
         updated_at     INTEGER NOT NULL,
         confirmed_at   INTEGER,
         UNIQUE(project_id, method, path)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_profiles_project ON api_profiles(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_profiles_status ON api_profiles(status)`,
      `CREATE INDEX IF NOT EXISTS idx_profiles_operation ON api_profiles(operation_id)`,
      `CREATE TABLE IF NOT EXISTS api_evidence (
         id          INTEGER PRIMARY KEY AUTOINCREMENT,
         profile_id  TEXT NOT NULL REFERENCES api_profiles(id) ON DELETE CASCADE,
         rule_id     TEXT NOT NULL DEFAULT '',
         kind        TEXT NOT NULL,
         file        TEXT NOT NULL,
         line        INTEGER NOT NULL DEFAULT 0,
         quote       TEXT NOT NULL DEFAULT '',
         created_at  INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_evidence_profile ON api_evidence(profile_id)`,
      `CREATE TABLE IF NOT EXISTS audit (
         id          INTEGER PRIMARY KEY AUTOINCREMENT,
         profile_id  TEXT,
         action      TEXT NOT NULL,
         actor       TEXT NOT NULL DEFAULT 'user',
         reason      TEXT,
         detail      TEXT,
         created_at  INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_audit_profile ON audit(profile_id, id DESC)`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS api_profiles_fts USING fts5(
         profile_id UNINDEXED,
         method,
         path,
         operation_id,
         title,
         summary,
         product,
         tags,
         rules_text,
         tokenize = 'trigram'
       )`,
    ],
  },
  {
    version: 2,
    name: 'aliases-and-graph-meta',
    statements: [
      // The glossary: the words the business uses, pointed at a node of the
      // graph. It is the only way to ask "what does 授信 mean here" without
      // first knowing which route implements it.
      `CREATE TABLE IF NOT EXISTS aliases (
         id          INTEGER PRIMARY KEY AUTOINCREMENT,
         project_id  TEXT NOT NULL DEFAULT '',
         term        TEXT NOT NULL,
         normalized  TEXT NOT NULL,
         target_kind TEXT NOT NULL,
         target_id   TEXT NOT NULL,
         label       TEXT NOT NULL DEFAULT '',
         note        TEXT NOT NULL DEFAULT '',
         created_at  INTEGER NOT NULL,
         UNIQUE(project_id, normalized, target_id)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_aliases_lookup ON aliases(project_id, normalized)`,
      // Small key/value store for what the graph has to remember between runs:
      // export timestamps, project notes, the state of the glossary.
      `CREATE TABLE IF NOT EXISTS graph_meta (
         key        TEXT PRIMARY KEY,
         value      TEXT NOT NULL,
         updated_at INTEGER NOT NULL
       )`,
    ],
  },
  {
    version: 3,
    name: 'decision-candidates',
    statements: [
      // The branches an entry has: the places where the code decides
      // something, whether or not a rule has been written about them yet.
      // Without this column the graph could only show the decisions that
      // already carry a rule, which is the part the product already knows.
      `ALTER TABLE api_profiles ADD COLUMN candidates TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 4,
    name: 'runtime-bindings',
    statements: [
      // The places where the product is assembled by data instead of by code:
      // the site in code, the data that decides, the implementations that may
      // be chosen and the evidence behind the claim. A static analyser cannot
      // produce these rows — an agent that can reach the data does.
      `CREATE TABLE IF NOT EXISTS api_bindings (
         id           TEXT PRIMARY KEY,
         project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         method       TEXT NOT NULL DEFAULT '',
         path         TEXT NOT NULL DEFAULT '',
         mode         TEXT NOT NULL DEFAULT 'dispatch',
         site_file    TEXT NOT NULL,
         site_line    INTEGER NOT NULL DEFAULT 0,
         site_symbol  TEXT NOT NULL DEFAULT '',
         source_kind  TEXT NOT NULL DEFAULT 'table',
         source_name  TEXT NOT NULL,
         source_detail TEXT NOT NULL DEFAULT '',
         targets      TEXT NOT NULL DEFAULT '[]',
         evidence     TEXT NOT NULL DEFAULT '[]',
         status       TEXT NOT NULL DEFAULT 'candidate',
         created_at   INTEGER NOT NULL,
         updated_at   INTEGER NOT NULL,
         UNIQUE(project_id, method, path, mode, site_file, site_line, source_name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_bindings_project ON api_bindings(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_bindings_entry ON api_bindings(project_id, method, path)`,
      `CREATE INDEX IF NOT EXISTS idx_bindings_source ON api_bindings(project_id, source_kind, source_name)`,
    ],
  },
  {
    version: 5,
    name: 'decision-reviews',
    statements: [
      // What a reviewer decided about one decision point: it carries a rule
      // (the rule itself lives in the entry) or it was read and found not to
      // be product knowledge. The second kind is the one the tool could not
      // know on its own, and it is what keeps the next handover round from
      // repeating the same review.
      `CREATE TABLE IF NOT EXISTS api_reviews (
         id          TEXT PRIMARY KEY,
         project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         method      TEXT NOT NULL DEFAULT '',
         path        TEXT NOT NULL DEFAULT '',
         file        TEXT NOT NULL,
         line        INTEGER NOT NULL DEFAULT 0,
         verdict     TEXT NOT NULL DEFAULT 'dismissed',
         title       TEXT NOT NULL DEFAULT '',
         reason      TEXT NOT NULL DEFAULT '',
         actor       TEXT NOT NULL DEFAULT 'user',
         created_at  INTEGER NOT NULL,
         updated_at  INTEGER NOT NULL,
         UNIQUE(project_id, method, path, file, line)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_reviews_project ON api_reviews(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_reviews_entry ON api_reviews(project_id, method, path)`,
      `CREATE INDEX IF NOT EXISTS idx_reviews_point ON api_reviews(project_id, file, line)`,
    ],
  },
  {
    version: 6,
    name: 'chain-link-proposals',
    statements: [
      // A request to join two chains, and what was decided about it.
      //
      // The tool reports what looks joined; it does not join anything on its
      // own. A proposal is the request, the decision is the truth: an approved
      // proposal is one of the seams the chains are built from, a rejected one
      // is remembered so that the same pair is not proposed again.
      `CREATE TABLE IF NOT EXISTS api_proposals (
         id           TEXT PRIMARY KEY,
         project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         kind         TEXT NOT NULL DEFAULT 'chain_link',
         from_method  TEXT NOT NULL DEFAULT '',
         from_path    TEXT NOT NULL DEFAULT '',
         from_product TEXT NOT NULL DEFAULT '',
         to_method    TEXT NOT NULL DEFAULT '',
         to_path      TEXT NOT NULL DEFAULT '',
         to_product   TEXT NOT NULL DEFAULT '',
         reason       TEXT NOT NULL DEFAULT '',
         evidence     TEXT NOT NULL DEFAULT '[]',
         status       TEXT NOT NULL DEFAULT 'pending',
         actor        TEXT NOT NULL DEFAULT '',
         created_at   INTEGER NOT NULL,
         decided_at   INTEGER,
         UNIQUE(project_id, from_method, from_path, to_method, to_path)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_proposals_project ON api_proposals(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_proposals_status ON api_proposals(project_id, status)`,
    ],
  },
  {
    version: 7,
    name: 'entry-kind-source-lock',
    statements: [
      // An entry is not always a route. A repository also has RPC methods,
      // queue consumers and scheduled jobs; each of them starts a chain, and
      // each of them has to be pointed at by a boundary rule because the
      // route index cannot see them.
      //
      // The three columns answer three questions about an entry: what kind
      // of boundary it is, where the tool learned about it, and whether a
      // person has taken it over. A locked entry is never overwritten.
      `ALTER TABLE api_profiles ADD COLUMN entry_kind TEXT NOT NULL DEFAULT 'http'`,
      `ALTER TABLE api_profiles ADD COLUMN entry_source TEXT NOT NULL DEFAULT 'codegraph'`,
      `ALTER TABLE api_profiles ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 11,
    name: 'lane-and-handover',
    statements: [
      // The lane a door works in — the team, the service or the component
      // that is answerable for it. It is a business fact: it is written
      // down, never worked out. When it is empty the chain view falls back
      // to the module the code lives in, and says that it did.
      `ALTER TABLE api_profiles ADD COLUMN lane TEXT NOT NULL DEFAULT ''`,
      // How one door hands its result to the next one: rpc, mq, http, a
      // table. And what happens when the call does not come back. Neither
      // can be read from the code — only somebody who read it knows — so
      // they are written down with the link, like the reason.
      `ALTER TABLE api_proposals ADD COLUMN channel TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE api_proposals ADD COLUMN retry TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 10,
    name: 'chain-composition',
    statements: [
      // A business chain is a chain of doors, and somebody has to say which
      // door comes first. Until now that order was worked out from the
      // approved links and a guess; these two tables keep the order somebody
      // wrote down, so it can be read, changed and taken apart again.
      `CREATE TABLE IF NOT EXISTS api_chains (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(project_id, name)
      )`,
      `CREATE TABLE IF NOT EXISTS api_chain_steps (
        id TEXT PRIMARY KEY,
        chain_id TEXT NOT NULL REFERENCES api_chains(id) ON DELETE CASCADE,
        entry_id TEXT NOT NULL REFERENCES api_profiles(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(chain_id, entry_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chain_steps_chain
        ON api_chain_steps(chain_id, position)`,
    ],
  },
  {
    version: 9,
    name: 'link-via',
    statements: [
      // What two boundaries stand on the way to each other: a table, a file,
      // a queue topic. It cannot be worked out from the code — only a person
      // or an agent that read it knows — so it is written down with the
      // reason.
      `ALTER TABLE api_proposals ADD COLUMN via TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 8,
    name: 'entry-location',
    statements: [
      // A door has a place in the code. For an HTTP route the route index
      // knows it; for an RPC method, a queue consumer or a scheduled job the
      // tool had to be told, or had to find it by a rule. These three
      // columns keep that place, so the door can be read, re-read and
      // analysed like any other entry.
      `ALTER TABLE api_profiles ADD COLUMN entry_file TEXT`,
      `ALTER TABLE api_profiles ADD COLUMN entry_line INTEGER`,
      `ALTER TABLE api_profiles ADD COLUMN entry_symbol TEXT`,
    ],
  },
]

/** Options accepted by {@link openDatabase}. */
export interface OpenDatabaseOptions {
  /** Absolute path of the SQLite file. */
  readonly path: string
  /** Optional logger for migration/IO warnings. */
  readonly logger?: { warn?: (message: string) => void }
}

/** A migrated, ready-to-use database handle. */
export interface Database {
  readonly db: DatabaseSync
  readonly path: string
  readonly version: number
  close(): void
}

/**
 * Open (creating if needed) the business graph database and bring it up to
 * {@link SCHEMA_VERSION}.
 */
export function openDatabase(options: OpenDatabaseOptions): Database {
  const { path, logger } = options
  mkdirSync(dirname(path), { recursive: true })

  const db = new DatabaseSync(path)
  // WAL keeps readers (the IPC bridge) from blocking the writer (the tools).
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  // Wait instead of throwing SQLITE_BUSY when another writer holds the lock.
  // The wait is short on purpose: node:sqlite is fully synchronous, so a lock
  // wait blocks the host's event loop — and with it the Web GUI's connection.
  db.exec('PRAGMA busy_timeout = 1000')

  const version = migrate(db, logger)

  return {
    db,
    path,
    version,
    close(): void {
      try {
        db.close()
      } catch {
        // Closing an already-closed handle is not an error worth surfacing.
      }
    },
  }
}

/**
 * Apply pending migrations, returning the resulting schema version.
 */
export function migrate(
  db: DatabaseSync,
  logger?: { warn?: (message: string) => void },
): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  )`)

  const current = readSchemaVersion(db)
  if (current >= SCHEMA_VERSION) return current

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    try {
      db.exec('BEGIN')
      for (const statement of migration.statements) db.exec(statement)
      db.prepare(
        'INSERT INTO schema_version (version, applied_at) VALUES (?, ?)',
      ).run(migration.version, Date.now())
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // The transaction may already be gone.
      }
      logger?.warn?.(
        `[business-graph] migration ${migration.version} (${migration.name}) failed: ${String(error)}`,
      )
      throw error
    }
  }

  return readSchemaVersion(db)
}

/**
 * Read the highest applied schema version (0 when the table is still empty).
 */
export function readSchemaVersion(db: DatabaseSync): number {
  const row = db
    .prepare('SELECT MAX(version) AS version FROM schema_version')
    .get() as { version?: number | null } | undefined
  return row?.version ?? 0
}
