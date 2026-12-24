# Chapter 4: Projects, Monorepos & CI

`tsb` is built to stay fast as codebases grow — from incremental single-package
rebuilds to multi-package monorepos and automated CI pipelines.

## Incremental builds

Enable `"incremental": true` in `tsconfig.json` (or pass `--incremental`) to
cache build metadata between runs:

```json
{
  "compilerOptions": {
    "incremental": true,
    "outDir": "dist"
  }
}
```

On the next run, `tsb` verifies content digests for your effective settings,
source files, package manifests, resolved dependencies, and previously failed
resolution probes (so adding a new file that shadows an old import invalidates
the cache automatically).

- **Unchanged builds** verify outputs via a fast stat check (`mtime`, `ctime`,
  size, inode) backed by content digests and exit without re-checking or
  rewriting files.
- **Isolated edits** reuse cached public declaration summaries for unaffected
  modules, checking and emitting only what changed.
- **Deletions and renames** prune stale emitted files after verifying their
  recorded content digest, so `tsb` never deletes files it did not produce.

## Monorepos & project references (`tsb -b`)

For multi-package repositories using TypeScript project references, mark each
referenced package as `"composite": true` and list its dependencies in
`references`:

```json
// tsconfig.json (root solution)
{
  "files": [],
  "references": [
    { "path": "./packages/core" },
    { "path": "./packages/cli" }
  ]
}
```

Build the entire dependency graph with `-b`:

```sh
tsb -b                          # build all referenced projects in parallel waves
tsb -b packages/cli             # build a specific package and its upstream deps
tsb -b --verbose                # log why each project is built or skipped
tsb -b --dry                    # preview what would be built without writing files
tsb -b --force                  # rebuild everything regardless of cached state
tsb -b --clean                  # remove verified build outputs and build info
tsb -b --stopBuildOnErrors      # halt downstream builds after the first failure
tsb -b -w                       # watch all projects in the solution
```

`tsb -b` groups independent branches of the project-reference DAG into
topological waves and builds each wave in parallel, coordinating build metadata
with atomic `.lock` files so concurrent invocations stay safe.

## Watch mode & response files

### Native watch mode

`tsb -w` (and `tsb -b -w`) subscribes directly to OS filesystem events —
FSEvents on macOS and `inotify` + `epoll` on Linux — rather than polling
directories. Rapid edits are debounced into a single incremental rebuild.

### Response files (`@file`)

When a build needs a long or generated list of flags, put them in a response
file and pass `@path`:

```sh
# args.rsp
--project tsconfig.build.json
--declaration
--pretty false
```

```sh
tsb @args.rsp
```

Blank lines and `#` comments are ignored, quoted arguments preserve spaces, and
response files can reference other response files (up to 16 levels deep, with
cycle detection).

## Running `tsb` in CI

In CI, disable colorized excerpts for clean log output and enable
`--diagnostics` to track build times over time:

```yaml
- name: Type-check & build
  run: tsb -b --pretty false --diagnostics
```

For fast pull-request feedback on large repositories:

1. **Keep `skipLibCheck: true` enabled** so `tsb` uses its pre-indexed standard
   libraries and loads only the library declarations your code actually
   references.
2. **Cache `.tsbbuildinfo` files** alongside `dist/` if your CI runner persists
   build artifacts between runs.
3. **Use `--noEmitOnError`** on publish workflows to guarantee broken builds
   never emit partial artifacts.
4. **Profile regressions with `--generateTrace <dir>`** if a change unexpectedly
   slows type-checking.

---

← Previous: [Chapter 3: Emitting JavaScript, JSX & Declarations](emitting.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Chapter 5: Migrating from `tsc` and `tsgo`](migration.md) →
