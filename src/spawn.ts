/**
 * Starting the CodeGraph CLI on every platform.
 *
 * npm installs a CLI as a shell script and, on Windows, as `codegraph.cmd`
 * plus `codegraph.ps1` next to it. Two things break when a program spawns
 * that name directly:
 *
 * - Node does not resolve a bare `codegraph` through PATHEXT, so the file on
 *   disk is `codegraph.cmd` and the bare name is not found (ENOENT).
 * - Node refuses to run a `.cmd` without a shell (EINVAL — the CVE-2024-27980
 *   hardening), so even the right name fails.
 *
 * So on Windows the command is started from the JavaScript entry npm
 * installed, with our own Node: no batch file, no shell, no quoting, and the
 * arguments arrive exactly as they were given. The `.cmd` shim does exactly
 * this by hand, and the shim's own comment names the same EINVAL.
 *
 * Everything else (Linux, macOS) spawns the binary directly.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** How a child process is started. */
export interface SpawnPlan {
  /** The program that is executed. */
  file: string
  /** The arguments, without the program name. */
  args: string[]
  /** Pass the arguments to the child verbatim, without quoting them again. */
  verbatim: boolean
  /** The command a person would type to do the same thing. */
  display: string
}

/** What the plan is built from. Every field has a default. */
export interface PlanOptions {
  platform?: string
  env?: NodeJS.ProcessEnv
  execPath?: string
}

/** The packages the CLI is published under. */
const CODEGRAPH_PACKAGES = ['@colbymchenry/codegraph', '@colbycode/codegraph']

/**
 * The name of the CLI.
 *
 * An explicit path wins, then the `CODEGRAPH_BIN` environment variable, then
 * the name npm gives the binary on this platform.
 */
export function resolveBinary(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const given = explicit?.trim()
  if (given) return given
  const fromEnv = env.CODEGRAPH_BIN?.trim()
  if (fromEnv) return fromEnv
  return 'codegraph'
}

/**
 * How long one CLI call may take.
 *
 * A large project makes the CLI slow: reading the index of a repository with
 * thousands of files takes tens of seconds. The default is a minute, and it
 * can be raised for a repository that needs more — the environment variable
 * `CODEGRAPH_TIMEOUT_MS` and the `--codegraph-timeout` flag exist for that.
 */
export function resolveTimeout(
  explicit?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return Math.floor(explicit)
  }
  const fromEnv = Number.parseInt(env.CODEGRAPH_TIMEOUT_MS?.trim() ?? '', 10)
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv
  return DEFAULT_TIMEOUT_MS
}

/** The default limit for one CLI call. */
export const DEFAULT_TIMEOUT_MS = 60_000

/**
 * Work out how to start the CLI.
 */
export function planSpawn(binary: string, args: string[], options: PlanOptions = {}): SpawnPlan {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const execPath = options.execPath ?? process.execPath

  if (platform !== 'win32') {
    return { file: binary, args, verbatim: false, display: [binary, ...args].join(' ') }
  }

  // A JavaScript entry is run by our own Node.
  if (/\.m?js$/i.test(binary)) {
    return {
      file: execPath,
      args: [binary, ...args],
      verbatim: false,
      display: [execPath, binary, ...args].join(' '),
    }
  }

  // The package npm installed: start its JavaScript entry directly.
  const entry = findCodeGraphEntry(env, execPath, platform)
  if (entry) {
    return {
      file: execPath,
      args: [entry, ...args],
      verbatim: false,
      display: [execPath, entry, ...args].join(' '),
    }
  }

  // A native executable needs no shell.
  if (/\.(exe|com)$/i.test(binary)) {
    return { file: binary, args, verbatim: false, display: [binary, ...args].join(' ') }
  }

  // A batch file needs the shell, and the shell needs the arguments escaped.
  const command = [binary, ...args].map(escapeWindowsArgument).join(' ')
  return {
    file: env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${command}"`],
    verbatim: true,
    display: [binary, ...args].join(' '),
  }
}

/**
 * The JavaScript entry of the CodeGraph package npm installed.
 *
 * Three places are tried, in this order:
 *
 * 1. The global prefix npm was told to use (`npm_config_prefix`).
 * 2. A package Node can resolve from where this module lives — which is how a
 *    globally installed tool finds the CLI installed next to it.
 * 3. A package in the working directory, for a repository that installs the
 *    CLI as a development dependency.
 */
export function findCodeGraphEntry(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: string = process.platform,
): string | null {
  for (const directory of globalModuleDirs(env, execPath, platform)) {
    for (const name of CODEGRAPH_PACKAGES) {
      const found = entryIn(join(directory, ...name.split('/')))
      if (found) return found
    }
  }
  for (const base of [import.meta.url, join(process.cwd(), 'index.js')]) {
    for (const name of CODEGRAPH_PACKAGES) {
      const manifest = resolveManifest(base, name)
      if (!manifest) continue
      const entry = binEntry(manifest)
      if (entry) return join(dirname(manifest), entry)
    }
  }
  return null
}

/**
 * The directories a global npm install writes into.
 *
 * npm puts them in `<prefix>/lib/node_modules` on POSIX and in
 * `<prefix>/node_modules` on Windows, and Node itself lives in
 * `<prefix>/bin/node` or `<prefix>/node.exe`.
 */
function globalModuleDirs(
  env: NodeJS.ProcessEnv,
  execPath: string,
  platform: string,
): string[] {
  const directories: string[] = []
  const add = (prefix: string) => {
    for (const directory of [join(prefix, 'node_modules'), join(prefix, 'lib', 'node_modules')]) {
      if (!directories.includes(directory)) directories.push(directory)
    }
  }
  const configured = env.npm_config_prefix?.trim()
  if (configured) add(configured)
  const base = platform === 'win32' ? dirname(execPath) : dirname(dirname(execPath))
  if (base && base !== '.' && base !== dirname(base)) add(base)
  return directories
}

/**
 * The entry file of a package directory, if it holds the CLI.
 */
function entryIn(directory: string): string | null {
  const manifest = join(directory, 'package.json')
  if (!existsSync(manifest)) return null
  const entry = binEntry(manifest)
  return entry ? join(directory, entry) : null
}

/**
 * The manifest of a package Node can resolve.
 */
function resolveManifest(base: string, name: string): string | null {
  try {
    return createRequire(base).resolve(`${name}/package.json`)
  } catch {
    return null
  }
}

/**
 * The file the `bin` field of a package points at.
 */
function binEntry(manifestPath: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      bin?: string | Record<string, string>
    }
    const bin = manifest.bin
    if (typeof bin === 'string') return bin
    if (bin && typeof bin === 'object') {
      const value = bin.codegraph ?? Object.values(bin)[0]
      if (typeof value === 'string') return value
    }
  } catch {
    // A manifest we cannot read is a manifest we cannot use.
  }
  return null
}

/**
 * Quote one argument for the Windows command line.
 *
 * The rules are the ones the C runtime uses, with the characters `cmd.exe`
 * treats specially escaped as well: inside a quoted string `&`, `|` and `<`
 * are literal, but `%NAME%` is still expanded and `^` is still a literal
 * character of its own.
 */
export function escapeWindowsArgument(argument: string): string {
  let value = String(argument)
  // Backslashes in front of a quote, and at the end, have to be doubled.
  value = value.replace(/(\\*)"/g, '$1$1\\"')
  value = value.replace(/(\\*)$/, '$1$1')
  value = `"${value}"`
  // A caret escapes the character behind it for cmd, so a literal caret is
  // written twice.
  value = value.replace(/\^/g, '^^')
  // A percent sign starts a variable expansion; `%%` is how a literal one is
  // written.
  value = value.replace(/%/g, '%%')
  return value
}
