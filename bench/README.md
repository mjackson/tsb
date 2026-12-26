# Benchmarks

`tsb` ships with two benchmark harnesses:

- **In-memory harness (`make bench`)** — Times individual compiler phases
  (`scan`, `parse`, `bind`, `check`, `analyze`, `linked`, `project`) and
  persistent `Session` incremental edits (`edit-body`, `edit-api`) against
  TypeScript 7.1.2 (`tsgo`) without process startup or disk I/O.
- **Native CLI harness (`make bench-all`)** — Times full process execution
  across `tsb`, `tsgo` (TypeScript 7.1.2 Go), `tsrs` (`tsrs@7.1.0`), and
  `tsrs-fast` (`TSRS_FAST=1`).

## Running benchmarks

```sh
make bench BENCH_ROUNDS=20                       # in-memory phases vs tsgo
make bench SAVE=before                           # save a named baseline
make bench COMPARE=before SAVE=after             # compare against a baseline
make bench-all BENCH_ROUNDS=10                   # all 5 CLI benchmark targets
make bench-check BENCH_FILTER=monorepo           # filter CLI workloads by substring
make verify-bench                                # fast smoke check (part of make verify)
```

Results are written to `.cache/bench/latest.json`, with immutable named
snapshots in `.cache/bench/baselines/<name>.json`. Comparisons verify matching
runner sources, input sets, and pinned TypeScript revisions, and warn on high
host load or toolchain changes.

## In-memory harness (`make bench`)

[`bench/run.mjs`](run.mjs) compiles an isolated release binary with the
in-memory timing entry point ([`main.blood.in`](main.blood.in)) and compares it
against a single-threaded Go harness ([`tests/bench.go`](../tests/bench.go),
`GOMAXPROCS=1`) calling TypeScript 7.1.2's internal APIs directly.

Each head-to-head phase row runs two alternating blocks (`tsb`, `tsgo`, `tsgo`,
`tsb`) with 3 discarded warmups and `BENCH_ROUNDS` measured passes (default
`8`), reporting median wall time, `tsb`/`tsgo` ratio, speedup (`> 1` favors
`tsb`), and heap allocation traffic sampled outside the timer. Incremental
`Session` edit rows (`edit-body` and `edit-api`) run two independent `tsb`
blocks and compare against both `tsb` and `tsgo` cold `project` medians.

| Phase | Timed work | Prepared before timer |
| --- | --- | --- |
| `scan` | Scan source through EOF and count tokens | Source text |
| `parse` | Scan and build a fresh syntax tree | Source text |
| `bind` | Build file-local symbol and scope tables | Fresh syntax tree per pass |
| `check` | Initialize checker and collect semantic diagnostics | Parsed and bound inputs + libraries |
| `analyze` | Parse, bind, and type-check a fresh single-file program | Source text, virtual FS, options |
| `linked` | Link symbols and check all user files | Parsed and bound multi-file inputs |
| `project` | Parse, bind, resolve, link, and check a full in-memory project | Input sources, virtual FS, options |
| `edit-body` | Update one file with a body-only change and run `session_check` (selective fast path) | Warmed persistent `Session` with pre-parsed `.d.ts` stubs |
| `edit-api` | Update one file's exported API and run `session_check` (cached-AST full re-check fallback) | Warmed persistent `Session` with cached parsed/bound ASTs |

Workloads cover front-end stress inputs (`parserRealSource11.ts`, 10,000-update
function), single-file checking (`1k-functions`, `5k-functions`, `records`,
`generic-boxes`), multi-file projects (`shared-128`, `shared-512`, `chain-256`,
plus the real-library controls `es5-128`, `dom-128`, and `dom-members` under
`skipLibCheck`), and in-memory incremental `Session` edits (`edit-body` and
`edit-api` on `shared-128` and `shared-512` compared against both `tsb` and
`tsgo` cold `project` checks). Before timing any row, the runner checks that
scanner, parser, binder, and checker traces match across both engines; for
`edit-body` and `edit-api`, every timed edit alternates between two distinct
mutated states (introducing and resolving diagnostics), asserts the expected
`session_used_selective` path, and verifies exact full-program diagnostic
equivalence against a fresh `check_program` pass (and against `tsgo` before
timing).

## Native CLI suite (`make bench-all`)

[`bench/build.mjs`](build.mjs) measures end-to-end process execution across
`tsb`, `tsgo`, `tsrs`, and `tsrs-fast` using [`bench/process.c`](process.c)
(`posix_spawn` + `wait4`), capturing wall time (`p50`, `mean`, `±sd`, `p95`),
combined user+system CPU time, peak RSS, and emitted byte size with each
engine's default parallelism. Each workload discards 3 warmups and rotates
launch order across `BENCH_ROUNDS` rounds.

### Four-way equivalence guarantees

Before recording timed samples, [`bench/build.mjs`](build.mjs) checks that all
four engines perform equivalent work:

- **Input parity:** `--listFiles` must return identical canonical paths and
  SHA-256 digests across every source and library file.
- **Diagnostic parity:** Each workload injects a cross-file or cross-package
  type error, confirms all four engines fail with the expected code
  (`TS2322` / `TS2345`), and confirms a clean pass after restoration.
- **Runtime & source-map parity:** Emitted JS runs under Node.js and must
  compute the exact expected result; every `.js.map` is validated as Source
  Map v3 with matching `sourcesContent`.
- **4×4 `.d.ts` consumer parity:** In `declarations`, every engine's emitted
  `.d.ts` output is type-checked by all four engines against both clean and
  intentionally invalid consumers.
- **Library-index control (`app-128-unindexed`):** Runs `tsb` against raw
  unindexed `.d.ts` files (`--libDir`) alongside the default pre-indexed build
  so the impact of `.tsb-index` is measured transparently.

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
