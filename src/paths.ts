/**
 * Where the business-graph tool keeps its data.
 *
 * The tool owns its storage, not the DSH plugin: `business-graph` is meant to
 * work on its own, from the command line, and the DeepSeek Harness binding is
 * only one of its consumers. So the data lives in the tool's own home
 * directory instead of a harness storage domain, and every consumer resolves
 * the same path.
 *
 * Precedence for the home directory:
 *
 *   1. an explicit override (the `--home` flag, or the DSH plugin's config),
 *   2. `$BUSINESS_GRAPH_HOME`,
 *   3. `~/.business-graph`.
 *
 * A blank value counts as unset so it never resolves to the working
 * directory.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Directory name used under the user's home directory. */
export const HOME_DIR_NAME = '.business-graph'

/** File name of the SQLite database inside the storage directory. */
export const DATABASE_FILE_NAME = 'business-graph.db'

/**
 * Resolve the tool's home directory.
 */
export function resolveHome(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.BUSINESS_GRAPH_HOME
  const home =
    configured && configured.trim() !== ''
      ? configured
      : typeof fromEnv === 'string' && fromEnv.trim() !== ''
        ? fromEnv
        : join(homedir(), HOME_DIR_NAME)
  return resolve(expandHome(home))
}

/**
 * Absolute path of the tool's storage directory.
 */
export function storageDir(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return resolveHome(configured, env)
}

/**
 * Absolute path of the tool's SQLite database.
 */
export function databasePath(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(storageDir(configured, env), DATABASE_FILE_NAME)
}

/**
 * Expand a leading `~` to the user's home directory.
 */
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}
