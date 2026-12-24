# tsb

`tsb` is a native TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [Microsoft TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
It compiles TypeScript projects to JavaScript, declaration files, and source
maps as a standalone native binary with no Node.js or Go runtime dependencies.

## Table of Contents

1. [Chapter 1: Migration & CLI Reference](docs/migration.md) — Replacing `tsc` or `tsgo`, supported `tsconfig.json` and CLI options, TypeScript 7.0 changes, exit codes, and CI setup.
2. [Chapter 2: Compiler Architecture](docs/design.md) — Package layout and compilation pipeline from scanning and parsing through type checking, emission, and incremental builds.
3. [Chapter 3: API Stability & Embedding](docs/api-stability.md) — Semantic versioning guarantees and public Blood compiler and semantic query APIs.
4. [Chapter 4: Verification & Compatibility](docs/testing.md) — Differential testing against TypeScript 7.1.2 across front-end, semantic, emit, and real-world suites.
5. [Chapter 5: Benchmarks](bench/README.md) — In-memory and native CLI benchmark harnesses, equivalence guarantees, and workload catalog.
6. [Chapter 6: Roadmap & Status](roadmap.md) — Verification coverage, benchmark results, real-world repository scoreboard, and open compatibility goals.

- **Appendix:** [Third-Party Notices](THIRD-PARTY-NOTICES.md)

## Quick Start

### Install

Install a prebuilt archive on `darwin-arm64`, `linux-x64`, or `linux-arm64`:

```sh
sh packaging/install.sh
```

### Build from source

Building requires [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19)
with its matching `std-store`. The Makefile checks `.cache/blood` first, then
`blood` on `PATH` (override with `make BLOOD=/path/to/blood ...`).

```sh
make test          # check, lint, and unit/property tests
make build         # build native ./tsb binary
make libraries     # extract and index bundled TypeScript 7.1.2 libraries
make package       # build and smoke-test a reproducible archive in .cache/dist
```

### Usage

```sh
tsb --init                               # scaffold a tsconfig.json
tsb                                      # build using ./tsconfig.json
tsb -p path/to/tsconfig.json --noEmit    # type-check a project
tsb -b                                   # parallel DAG build for project references
tsb -w                                   # native OS watch mode (FSEvents / inotify)
tsb @args.rsp                            # read CLI flags from a response file
tsb --help                               # list supported options
```

### Verification & benchmarks

```sh
make verify                              # full verification suite
make bench BENCH_ROUNDS=20               # in-memory front-end & checker vs tsgo
make bench-all BENCH_ROUNDS=10           # all CLI phases vs tsgo, tsrs, tsrs-fast
```

See [Chapter 4: Verification & Compatibility](docs/testing.md) and
[Chapter 5: Benchmarks](bench/README.md) for individual suite and benchmark
targets.
