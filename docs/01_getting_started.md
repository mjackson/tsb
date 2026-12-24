# Getting Started

`tsb` compiles TypeScript projects to JavaScript, declaration files (`.d.ts`),
and source maps as a single native binary. It targets compatibility with
Microsoft TypeScript 7.1.2 (`tsgo`) and runs without Node.js or Go.

## Installing `tsb`

### npm

```sh
npm install -D @mjackson/tsb
```

### Prebuilt release

Standalone archives are available for macOS (`darwin-arm64`) and Linux
(`linux-x64`, `linux-arm64`) on
[GitHub Releases](https://github.com/mjackson/tsb/releases). Download and extract
the archive for your platform, then add its `bin/` directory to your `PATH`.

Each release archive bundles the `tsb` binary alongside pre-indexed TypeScript
7.1.2 standard libraries in `../lib/tsb` relative to the executable, so no
extra setup is needed.

### Building from source

Building from source requires [Blood 0.0.22](https://github.com/anomalyco/blood/releases/tag/v0.0.22)
with its matching `std-store`. The Makefile checks `.cache/blood` first, then
`blood` on `PATH` (override with `make BLOOD=/path/to/blood ...`):

```sh
make build          # compile ./tsb
make build-pgo      # compile PGO-optimized ./tsb (requires llvm-profdata)
make libraries      # extract and index bundled TypeScript 7.1.2 libraries
make test           # run Blood check, lint, and unit tests
```

Run `make package` to assemble and smoke-test a standalone release archive in
`.cache/dist`.

## Your first project

Initialize a `tsconfig.json` in a project directory:

```sh
tsb --init
```

This creates a modern strict configuration targeting ES2022 and NodeNext:

```json
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  }
}
```

With a `tsconfig.json` in place, run `tsb` to type-check and emit output:

```sh
tsb                              # compile using ./tsconfig.json
tsb -p path/to/tsconfig.json     # compile a specific project
```

## Everyday workflows

### Type-checking without emitting files

When a bundler (such as Vite, esbuild, or Rolldown) produces your JavaScript
and you only need type-checking:

```sh
tsb --noEmit
```

### Emitting declarations for a library

Generate `.d.ts` files and declaration source maps alongside JavaScript, or
emit declarations only:

```sh
tsb --declaration --declarationMap
tsb --emitDeclarationOnly --declarationDir dist/types
```

Add `--noEmitOnError` if you want failed builds to leave previous outputs
untouched.

### Watching for changes

```sh
tsb -w
tsb -w --noEmit
```

`tsb -w` uses native OS file notifications (FSEvents on macOS, `inotify` +
`epoll` on Linux) with debounced rebuilds. Pass `--preserveWatchOutput` to keep
previous terminal output between rebuilds.

### Overriding options on the command line

CLI flags override `tsconfig.json` for a single run. Boolean flags accept
either `=false` or a space-separated value:

```sh
tsb --strict false --target es2024 --outDir dist
tsb --pretty=false --noEmit
```

## Understanding what `tsb` is doing

When a build behaves unexpectedly — a missing file, an unexpected import
target, or a slow step — `tsb` includes built-in inspection flags:

- **`tsb --showConfig`** prints the fully resolved `tsconfig.json` after
  following `extends` chains and `${configDir}` substitutions.
- **`tsb --explainFiles`** lists every source and `.d.ts` file included in the
  program and why it was loaded.
- **`tsb --traceResolution`** logs each module-resolution step so you can see
  how `paths`, `exports`, `typesVersions`, and `@types` were resolved.
- **`tsb --diagnostics`** (or `--extendedDiagnostics`) prints file counts,
  memory usage, and per-phase timings.
- **`tsb --generateTrace <dir>`** writes Chrome Trace Event JSON you can open
  in Perfetto or Chrome DevTools to profile slow checks.

For the full list of supported CLI flags and `tsconfig.json` options, see
[CLI & `tsconfig.json` Reference](08_reference.md).

---

[Table of Contents](README.md) · Next: [Configuring Projects & Modules](02_configuration.md) →
