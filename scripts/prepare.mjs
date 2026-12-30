// `npm install` / `npm i -g .` runs this before the package is used.
//
// A global install from a folder is a production install: the development
// dependencies (typescript) are not installed, so `tsc` is missing and the
// build would fail — even though the compiled output `lib/` is already
// sitting in the folder. So: build only when we can, and never fail an
// install because the compiler is absent.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const built = join(root, 'lib', 'index.js')

if (existsSync(built)) {
  console.log('prepare: lib/ is already built, nothing to do.')
  process.exit(0)
}

const compiler = join(root, 'node_modules', '.bin', 'tsc')
if (!existsSync(compiler)) {
  console.error(
    'prepare: the compiler is not installed and lib/ is missing.\n' +
      '          Run `npm install` in this folder first, then try again.',
  )
  process.exit(1)
}

const result = spawnSync(compiler, ['-p', 'tsconfig.build.json'], {
  cwd: root,
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
