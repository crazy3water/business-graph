/**
 * A very small git reader.
 *
 * The plugin only needs two facts from git: how often a file changed recently
 * and which branch the repository is on. Both are optional — a project that
 * is not a git checkout still works, it just carries no churn signal.
 */
import { execFile } from 'node:child_process'

/** Run a git command and return its stdout. */
function git(root: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise<string>((resolvePromise, reject) => {
    execFile(
      'git',
      args,
      { cwd: root, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error)
        else resolvePromise(stdout)
      },
    )
  })
}

/**
 * Is this directory inside a git work tree?
 */
export async function isGitRepository(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree'], 5000)
    return true
  } catch {
    return false
  }
}

/**
 * How many commits touched a file in the last `days` days.
 *
 * The answer is a hint about how alive a file is, not a measure of importance.
 */
export async function recentCommitCount(
  root: string,
  file: string,
  days = 90,
): Promise<number> {
  try {
    const output = await git(root, [
      'log',
      `--since=${days}.days`,
      '--format=%H',
      '--',
      file,
    ])
    const lines = output.split('\n').filter((line) => line.trim())
    return lines.length
  } catch {
    return 0
  }
}

/**
 * The current branch of the repository, when there is one.
 */
export async function branchName(root: string): Promise<string> {
  try {
    const output = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], 5000)
    return output.trim()
  } catch {
    return ''
  }
}
