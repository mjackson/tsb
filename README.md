# tsb

A native TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [Microsoft TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
`tsb` runs natively with no Node.js or Go runtime dependencies.

See [roadmap.md](roadmap.md) for current verification coverage, benchmark
results, and active compatibility goals, and [docs/migration.md](docs/migration.md)
for CLI and `tsconfig.json` details.

## Build from source

Requires [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19)
with its matching `std-store` (`linux-x64`, `linux-arm64`, or `darwin-arm64`).
The Makefile checks `.cache/blood` first, then `blood` on `PATH` (override with
`make BLOOD=/path/to/blood ...`).

```sh
make test          # Blood check, lint (0 findings), and unit/property tests
make build         # builds native ./tsb binary
make libraries     # extracts and indexes bundled TypeScript standard libraries
make package       # builds & smoke-tests a reproducible archive in .cache/dist
```

Prebuilt release archives can also be installed on `darwin-arm64`, `linux-x64`,
and `linux-arm64` via `sh packaging/install.sh`.

## Usage

```sh
tsb --init                               # scaffold a tsconfig.json
tsb                                      # build using ./tsconfig.json
tsb -p path/to/tsconfig.json --noEmit    # type-check a project
tsb -b                                   # parallel DAG build for project references
tsb -w                                   # native OS watch mode (FSEvents / inotify)
tsb --help                               # list supported options
tsb @args.rsp                            # read CLI flags from response file
```

## Verification & benchmarks

```sh
make verify                               # full verification suite
make bench BENCH_ROUNDS=20                # in-memory front-end & checker vs tsgo
make bench-all BENCH_ROUNDS=10            # all 6 CLI phases vs tsgo, tsrs, tsrs-fast
make bench-check BENCH_ROUNDS=20          # --noEmit type-checking (8 workloads)
make bench-build BENCH_ROUNDS=20          # fresh JS + source-map builds (5 workloads)
make bench-declarations BENCH_ROUNDS=20   # --emitDeclarationOnly + 4x4 consumer parity
make bench-solution BENCH_ROUNDS=20       # -b 16-package composite monorepo
make bench-repeat BENCH_ROUNDS=20         # incremental unchanged & single-file edit
```

See [bench/README.md](bench/README.md) for benchmark methodology and equivalence
guarantees.

## Documentation

- [Roadmap & evidence](roadmap.md)
- [Migration guide (`tsc`/`tsgo` -> `tsb`)](docs/migration.md)
- [API stability & versioning policy](docs/api-stability.md)
- [Compiler design notes](docs/design.md)
- [Testing guide & corpus inventory](docs/testing.md)
- [Third-party notices](THIRD-PARTY-NOTICES.md)
