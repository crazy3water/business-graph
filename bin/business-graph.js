#!/usr/bin/env node
/**
 * The launcher of the business graph command line.
 *
 * The tool is written in TypeScript and compiled into `lib/`. The launcher
 * only exists so that `npx business-graph` and the DSH plugin can share one
 * entry point.
 */
import { runCli } from '../lib/cli.js'

const code = await runCli({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env,
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
})

process.exitCode = code
