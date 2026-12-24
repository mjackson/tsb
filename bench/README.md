# Chapter 5: Benchmarks

`tsb` includes two benchmark harnesses: an **in-memory harness** (`make bench`)
measuring individual compiler phases against `tsgo`, and a **native CLI
harness** (`make bench-all`) measuring end-to-end process execution across
`tsb`, `tsgo` (TypeScript 7.1.2 Go), `tsrs` (Rust `tsrs@7.1.0`), and
`tsrs-fast` (`TSRS_FAST=1`).

## Running benchmarks

```sh
make bench BENCH_ROUNDS=20                       # in-memory phases vs tsgo
make bench SAVE=before                           # save a named baseline
make bench COMPARE=before SAVE=after             # compare against baseline
make bench-all BENCH_ROUNDS=10                   # all 5 CLI benchmark targets
make bench-check BENCH_FILTER=monorepo           # filter CLI workloads by substring
make verify-bench                                # fast smoke check (part of make verify)
```

Reports are written to `.cache/bench/latest.json`, with immutable named
snapshots under `.cache/bench/baselines/<name>.json`. Comparisons verify
matching runner sources, input sets, and pinned TypeScript revisions, and warn
on host load or toolchain changes.

## In-memory benchmark harness (`make bench`)

[`bench/run.mjs`](run.mjs) compiles an isolated release binary with the
in-memory timing entry point ([`main.blood.in`](main.blood.in)) and compares it
against a single-threaded Go harness ([`tests/bench.go`](../tests/bench.go),
`GOMAXPROCS=1`) calling TypeScript 7.1.2's internal APIs directly. Timers
exclude process startup, disk I/O, parity checks, and output formatting.

Each row runs two alternating blocks (`tsb`, `tsgo`, `tsgo`, `tsb`) with 3
discarded warmups and `BENCH_ROUNDS` measured passes (default `8`), reporting
median wall time, `tsb`/`tsgo` ratio, speedup (`> 1` favors `tsb`), and
heap allocation traffic sampled outside the timer.

| Phase | Timed work | Prepared before timer |
| --- | --- | --- |
| `scan` | Scan source through EOF and count tokens | Source text |
| `parse` | Scan and build a fresh syntax tree | Source text |
| `bind` | Build file-local symbol and scope tables | Fresh syntax tree per pass |
| `check` | Initialize checker and collect semantic diagnostics | Parsed and bound inputs + libraries |
| `analyze` | Parse, bind, and type-check a fresh single-file program | Source text, virtual FS, options |
| `linked` | Link symbols and check all user files | Parsed and bound multi-file inputs |
| `project` | Parse, bind, resolve, link, and check a full in-memory project | Input sources, virtual FS, options |

Workloads cover front-end stress inputs (`parserRealSource11.ts`, 10,000-update
function), single-file checking (`1k-functions`, `5k-functions`, `records`,
`generic-boxes`), and multi-file projects (`shared-128`, `chain-256`, plus the
real-library controls `es5-128`, `dom-128`, and `dom-members` under
`skipLibCheck`). Before timing any row, the runner verifies identical scanner,
parser, binder, and checker traces across both engines.

## Native CLI benchmark suite (`make bench-all`)

[`bench/build.mjs`](build.mjs) measures full process execution across `tsb`,
`tsgo`, `tsrs`, and `tsrs-fast` using [`bench/process.c`](process.c)
(`posix_spawn` + `wait4`), capturing wall time (`p50`, `mean`, `±sd`, `p95`),
combined user+system CPU time, peak RSS, and emitted byte size across default
engine parallelism. Each workload discards 3 warmups and rotates engine order
across `BENCH_ROUNDS` rounds.

### Four-way equivalence guarantees

Before recording timed samples, [`bench/build.mjs`](build.mjs) verifies all
four engines perform equivalent work:

- **Input parity:** `--listFiles` must return identical canonical paths and
  SHA-256 digests across every source and library file.
- **Diagnostic parity:** Each workload injects a cross-file or cross-package
  type error and confirms all four engines fail with the expected diagnostic
  code (`TS2322` / `TS2345`), then pass cleanly once restored.
- **Runtime & source-map parity:** Emitted JS runs under Node.js and must
  produce the exact expected result; every `.js.map` is validated as Source
  Map v3 with matching `sourcesContent`.
- **4×4 `.d.ts` consumer parity:** In `declarations`, every engine's emitted
  `.d.ts` output is type-checked by all four engines against both clean and
  intentionally invalid consumers.
- **Library-index control (`app-128-unindexed`):** Runs `tsb` against raw
  unindexed `.d.ts` files (`--libDir`) alongside the default pre-indexed build
  so the effect of `.tsb-index` is measured transparently.

### CLI targets & workloads

| Make target | Phase | Workloads |
| --- | --- | --- |
| `make bench-check` | `check` (`--noEmit`) | `app-8`, `app-128`, `app-128-unindexed`, `app-512`, `type-heavy` (130 generic/conditional/mapped modules), `tsx-app` (257 TSX modules), `upstream-ts` (4 TypeScript 7.1.2 modules), `large-2048` (2,049-module DAG) |
| `make bench-build` | `fresh` (cold JS + maps) | `app-8`, `app-128`, `app-512`, `tsx-app`, `large-2048` |
| `make bench-declarations` | `declarations` (`--emitDeclarationOnly`) | `upstream-ts`, `type-heavy-dts` (130 modules) |
| `make bench-solution` | `solution` (`-b` monorepo) | `monorepo-cold`, `monorepo-unchanged`, `monorepo-edit` (16 packages, 4-layer DAG, 272 modules) |
| `make bench-repeat` | `unchanged` & `edit` (incremental) | `app-8`, `app-128`, `app-512` (isolated project copy and build info per engine) |

Incremental `edit` and `monorepo-edit` workloads mutate a leaf module outside
the timer, verify updated source maps and runtime output, and confirm
`noEmitOnError` preservation before timing begins.

---

← Previous: [Chapter 4: Verification & Compatibility](../docs/testing.md) · [Table of Contents](../README.md#table-of-contents) · Appendix: [Third-Party Notices](../THIRD-PARTY-NOTICES.md)
