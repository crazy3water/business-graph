<!--
Title: The CodeGraph CLI is spawned by name, so nothing works on Windows
Repo:  crazy3water/business-graph
File:  gh issue create --repo crazy3water/business-graph --title "The CodeGraph CLI is spawned by name, so nothing works on Windows" --body-file docs/issues/windows-codegraph-spawn.md
Filed: https://github.com/crazy3water/business-graph/issues/1
-->

### What happens

Every command that talks to CodeGraph fails on Windows:

```console
$ business-graph catalog
codegraph routes failed: spawn codegraph ENOENT
```

### Why

npm installs a CLI with a `bin` field as three files: a shell script, `codegraph.cmd` and
`codegraph.ps1`. There is **no `codegraph.exe`** on the PATH, and Node does not resolve a bare
`codegraph` through `PATHEXT`, so the bare name simply does not exist.

The right name does not work either. Node refuses to run a `.cmd` without a shell — `EINVAL`, the
CVE-2024-27980 hardening. The CodeGraph shim says so itself, in `npm-shim.js`:

```js
// Modern Node refuses to spawn the bundle's .cmd directly (EINVAL, the
// CVE-2024-27980 hardening on Node 24), so invoke the bundled node.exe
// against the app entry point and pass --liftoff-only here.
```

So both names fail: `codegraph` → `ENOENT`, `codegraph.cmd` → `EINVAL`. The tool needs the
JavaScript entry npm installed, run with our own Node — which is exactly what the `.cmd` shim
does by hand:

```console
node <prefix>/lib/node_modules/@colbymchenry/codegraph/npm-shim.js routes -j
```

No batch file, no shell, and the arguments arrive exactly as they were given.

### What it should do

- On Windows, find the JavaScript entry of the installed package (`@colbymchenry/codegraph`, and
  `@colbycode/codegraph` for the older name) and start it with our own Node.
- Let the path be configured: `CODEGRAPH_BIN` in the environment, `--codegraph-bin` on the command
  line, `codegraphBin` in the DSH plugin configuration.
- Say what is wrong when the CLI cannot be found, instead of repeating `ENOENT`.

### Status

Fixed in `0.2.1` (commit `8a1f1b3`) — *fix(windows): start the CodeGraph CLI the way Windows
installs it*. `0.1.0` and `0.2.0` are the affected versions.

The plan lives in `src/spawn.ts`, and `test/spawn.test.mjs` covers the Windows paths: the entry
of the installed package, an explicit `.js` entry, a native `.exe`, and the shell fallback for a
`.cmd` that is nowhere to be found.
