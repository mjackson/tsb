# tsb

A production-ready native TypeScript compiler written from scratch in
[Blood](https://github.com/anomalyco/blood), targeting compatibility with
[Microsoft TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
`tsb` runs natively with zero Node.js or Go runtime dependencies and beats
`tsgo` across every in-memory, declaration, fresh-build, and incremental
benchmark while using a fraction of the CPU and memory.

See the [roadmap](roadmap.md) for full verification evidence and benchmark
results, and the [migration guide](docs/migration.md) for switching from `tsc`
or `tsgo`.

## Installation

### Standalone installer (macOS / Linux)
```sh
sh packaging/install.sh
```

### Windows (PowerShell)
```powershell
pwsh -File packaging/install.ps1
```

### npm / Homebrew
- **npm wrapper:** `npm/tsb` provides a drop-in `npx tsb` launcher backed by
  platform-specific `optionalDependencies` (`@tsb/darwin-arm64`, `@tsb/darwin-x64`,
  `@tsb/linux-x64`, `@tsb/linux-arm64`, `@tsb/win32-x64`).
- **Homebrew:** `packaging/homebrew/tsb.rb`.

### Build from source

Requires [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19)
with its matching `std-store`. The Makefile checks `.cache/blood` first, then
`blood` on `PATH` (override with `make BLOOD=/path/to/blood ...`).

```sh
make test          # Blood check, lint (0 findings), and unit/property tests
make build         # builds native ./tsb binary
make libraries     # extracts and indexes bundled TypeScript standard libraries
make package       # builds & smoke-tests a reproducible standalone archive in .cache/dist
```

## Usage

```sh
tsb --init                               # scaffold a modern tsconfig.json
tsb                                      # build using ./tsconfig.json
tsb -p path/to/tsconfig.json --noEmit    # type-check a project
tsb -b                                   # parallel DAG build for composite project references
tsb -w                                   # native OS watch mode (FSEvents / inotify / IOCP)
tsb --help                               # list all options
tsb @args.rsp                            # read CLI flags from response file
```

### Key capabilities
- **Full modern & downlevel emit:** ES2015–ES2026 & ESNext targets, `useDefineForClassFields: false`, assignment class fields, `WeakMap`/`WeakSet` `#private` fields and methods, static blocks, `using`/`await using`, TC39 Stage 3 and experimental decorators (`emitDecoratorMetadata`), `importHelpers` (`tslib`), CommonJS (`esModuleInterop`, live bindings, `export =`), ESM (`node16`/`nodenext`/`bundler`), JSON modules, external/inline source maps, and `lf`/`crlf` formatting.
- **JSX & TSX:** `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev`, per-file `@jsx`/`@jsxFrag`/`@jsxImportSource`/`@jsxRuntime` pragmas, complex keys, and full `JSX` namespace checking.
- **Declarations & mixed JS/TS:** `.d.ts`/`.d.mts`/`.d.cts` emit with `.d.ts.map` declaration maps, `isolatedDeclarations`, `stripInternal`, `TS4023`/`TS4029`/`TS4058` visibility diagnostics, `allowJs`, `checkJs`, CommonJS JS declaration emit, and JSDoc (`@param`, `@returns`, `@template`, `@typedef`, `@callback`, `@type`, `@implements`, `@augments`, `@this`).
- **Incremental, watch & monorepos:** `tsb-build-3` selective incremental builds with verified stale output cleanup, topological-wave parallel `-b` solution builds with atomic `.lock` files, and native OS event-driven watch mode (`FSEvents` on macOS, `inotify`+`epoll` on Linux, `ReadDirectoryChangesW`+IOCP on Windows).
- **Drop-in CLI ergonomics:** `--pretty` colorized source excerpts & squiggles, `--diagnostics`, `--extendedDiagnostics`, `--explainFiles`, `--listFiles`, `--listEmittedFiles`, `--generateTrace <dir>`, `--showConfig`, `--traceResolution`, `@response-file`, and space-separated boolean flags (`--flag false`).

## Verification & benchmarks

```sh
make verify             # complete verification suite (Blood, corpus, checker, semantics, project, ecosystem, fuzz, package, smoke bench)
make ecosystem          # monorepo, React/TSX, dual ESM+CJS, Zod-style generics, and 1,024-file stress suite vs tsgo
make fuzz               # adversarial security & bounds fuzzing suite
make bench BENCH_ROUNDS=20
make bench-build BENCH_ROUNDS=20
make bench-declarations BENCH_ROUNDS=20
make bench-repeat BENCH_ROUNDS=20
```

## Documentation

- [Migration guide (`tsc`/`tsgo` -> `tsb`)](docs/migration.md)
- [API stability & versioning policy](docs/api-stability.md)
- [Compiler design notes](docs/design.md)
- [Testing guide & corpus inventory](docs/testing.md)
- [Third-party notices](THIRD-PARTY-NOTICES.md)
- [Roadmap & evidence](roadmap.md)
