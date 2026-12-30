/**
 * The version of the core.
 *
 * One source of truth: the command line, the library and every plugin that
 * embeds the core read this number. The test `test/version.test.mjs` holds it
 * to the version in `package.json`, so the two cannot drift apart quietly.
 *
 * The number follows [semantic versioning](https://semver.org/): the patch
 * level fixes a bug, the minor level adds something, the major level changes
 * a promise. The knowledge store's schema version and the graph format's
 * version are separate numbers — they say how the *data* is shaped, not how
 * the *tool* behaves.
 */
export const CORE_VERSION = '0.3.0'
