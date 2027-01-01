<!--
Title: On Windows there is no codegraph.exe, so another program cannot spawn you by name
Repo:  colbymchenry/codegraph
File:  gh issue create --repo colbymchenry/codegraph --title "On Windows there is no codegraph.exe, so another program cannot spawn you by name" --body-file docs/issues/codegraph-windows-entry.md

Draft only — a draft is not a decision to publish. It was filed once by mistake
and closed again (colbymchenry/codegraph#4074); do not file it without asking.
-->

### What happens

A tool that shells out to CodeGraph on Windows has to guess how to start it, and the obvious
answers both fail:

- `spawn('codegraph', args)` → `ENOENT`. npm installs the `bin` entry as `codegraph` (shell
  script), `codegraph.cmd` and `codegraph.ps1`; there is **no `codegraph.exe`**, and Node does not
  resolve a bare name through `PATHEXT`.
- `spawn('codegraph.cmd', args)` → `EINVAL`. Node refuses to run a `.cmd` without a shell — the
  CVE-2024-27980 hardening. Your own `npm-shim.js` works around exactly this.

### What we do today

In [business-graph](https://github.com/crazy3water/business-graph) we resolve the JavaScript entry
of the installed package and run it with our own Node:

```js
// <prefix>/lib/node_modules/@colbymchenry/codegraph/npm-shim.js
const plan = { file: process.execPath, args: [entry, ...args] };
```

It works, but every tool that talks to CodeGraph has to write the same workaround, and it depends
on the layout of the installed package.

### Two ways to make it unnecessary

1. **Document it.** A short "Calling CodeGraph from another program" section that names the entry
   file (`npm-shim.js`, or whatever `bin` points at), says why the `.cmd` cannot be spawned, and
   shows the two lines that do work.
2. **Ship an executable.** If `codegraph.exe` sat next to the shim, `execFile('codegraph.exe',
   args)` would work on every platform without anybody reading the source of the package.

Either one is fine; the tool only needs to be told where to aim.

### Related

- The npm shim already documents the `EINVAL` in its own comment, which is what made the cause
  findable — it just is not written down for the people who call the CLI rather than run it.
