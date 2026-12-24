# Comparing tsb with tsgo and tsrs

Run from the repository root with the Blood, Go, Node, Git and tar
prerequisites in the [project README](../README.md). The first run can download
the pinned TypeScript checkout, Go toolchain, `tsgo`, and `tsrs` (`v7.1.0`).

```sh
make bench
make bench SAVE=before
make bench COMPARE=before
make bench COMPARE=before SAVE=after BENCH_ROUNDS=20
```

`make verify-bench` smoke-tests a scan sample, a 4-engine declaration build,
and a 4-engine type-check pass without updating saved measurements. It runs as
part of `make verify`.

Each row reports median milliseconds per pass, tsb time divided by tsgo time,
the inverse ratio (speedup), and cumulative KiB allocated per pass.
A speedup of 10 means tsb took one tenth of the tsgo time. The summary
counts each workload and phase separately, including slowdowns. With `COMPARE`, a negative delta means tsb took less time than in
the named run. Repeat on an idle machine before acting on small changes.

The latest complete run is in `.cache/bench/latest.json`. Named snapshots live
in `.cache/bench/baselines/<name>.json` and cannot be overwritten. The reports
include raw nanoseconds, allocated bytes, allocation counts, input sizes,
toolchains, CPU, Git revision, source dirty flag and benchmark binary hash.
The comparison rejects different runner sources, input sets or TypeScript
revisions, and warns about machine or toolchain changes. Keep copies outside
the ignored cache if you plan to clear it.

## Timing boundaries

[The driver](run.mjs) builds an isolated release copy of tsb. It builds the
regular CLI first, then swaps in [the timing entry point](main.blood.in) in
that copy. [The Go harness](../tests/bench.go) calls the pinned Microsoft
compiler's internal APIs directly with `GOMAXPROCS=1`. Neither timer includes
process startup, reading the file, preparing the fixture, checking parity,
formatting a trace or writing output.

| Phase | Timed work | Prepared before the timer |
| --- | --- | --- |
| Scan | Create a scanner, scan through EOF and count tokens | Source text |
| Parse | Build a fresh syntax tree, including scanning | Source text |
| Bind | Build file-local bindings | A new syntax tree for every iteration |
| Check | Initialize checker state and collect semantic diagnostics | Parsed and bound inputs, including tsgo's in-memory program and library files |
| Analyze | Create a fresh program from source and collect semantic diagnostics, including parse and bind | Source text, in-memory filesystem and compiler options |
| Linked | Link tsb symbols and check all user files, or collect tsgo semantic diagnostics for each user file | Parsed and bound files, including tsgo program construction and resolution |
| Project | Parse, bind, resolve, link and check the complete in-memory project | Input sources, in-memory filesystem and compiler options |

When the checker adapter is available, [the check pass](check.blood.in) is included.
The check and analyze workloads include 1,000 and 5,000 typed functions,
400 records with 40 deliberate assignment errors, and 600 uses of a generic
interface and function with alternating string and numeric arguments. Front-end measurements also include the upstream
`parserRealSource11.ts` recovery fixture and a single function
with 10,000 updates. The phases overlap. Use the analyze row for the combined measurement.

All project workloads use one application entry file. `shared-128` imports 128 modules
using the same generic library, with 16 deliberate type errors across 130
files. `chain-256` traverses 256 successive imports across 257 files. Every
iteration starts with fresh compiler state. The [program comparison](../tests/program-compare.mjs)
checks file discovery from the entry, diagnostic spans, and variable types
before timing. The timed runners receive all inputs in memory and exclude
JSON decoding and disk access. The tsb program API releases checker storage
before returning results. The Go program stays live through the timer.

The `es5-128`, `dom-128` and `dom-members` controls use the shared project with real
standard library calls. The first includes the ES5 declaration tree and
the other two include the ES2015 and DOM trees. Both DOM cases create an
anchor element. The member case also checks structural compatibility,
accesses nested style and collection properties and rejects assignment of
a URL string to a number. Both timers receive the same
declaration bytes from the pinned revision, including reference dependencies.
The Go timing host lists these libraries explicitly as roots and disables
automatic default libraries. Before timing, the oracle checks the application
with standard `lib` selections and tsb resolves the references independently.
Both engines use `skipLibCheck`. The report records the library file names
and includes their source bytes in the workload size.

Before timing each row the driver compares normal compiler traces on the same
input. Scanner and parser traces must match in order. Binder table entries and
checker diagnostics and variable types are compared as multisets. An unsupported
check, mismatched output or unexpected timed result count fails the run.

Each engine runs two blocks in opposite order (tsb, tsgo, tsgo, tsb). Each
process discards three warmups, then measures eight fresh passes by default.
`BENCH_ROUNDS` controls samples per block. The native monotonic clocks bracket
one pass at a time. Memory counters are sampled outside the timers. Blood counts
current-thread heap traffic and Go counts process-wide heap traffic. These
numbers measure allocation pressure, not retained memory or peak RSS. Go GC
can run inside a measured pass.

Analyze and Project time a new in-memory program on every sample. The
`es5-128`, `dom-128` and `dom-members` controls are the most useful comparisons for project
work. For every other workload, tsgo uses its bundled library and tsb uses
a smaller intrinsic environment. This difference can dominate times on
small projects. Matching the measured traces does not establish general
semantic equivalence. tsb's binder also resolves lexical references and
its checker implements a subset of tsgo's semantics.

The binder and checker drivers keep their inputs live through the stop
timestamp. Earlier runs could include destruction of the syntax tree or
bindings. The protocol hash intentionally prevents comparing those runs
with the corrected timers. For an optimization comparison, run both
compiler versions with the same drivers.

## Complete native CLI builds (`tsb` vs `tsgo`, `tsrs`, `tsrs-fast`)

On macOS or Linux with npm and a C compiler, run the native CLI
benchmark suite across all four engines: `tsb` (Blood), `tsgo` (TypeScript
7.1.2 Go), `tsrs` (Rust `tsrs@7.1.0`, built against the same pinned TypeScript
7.1.2 libraries), and `tsrs-fast` (`TSRS_FAST=1`).

```sh
make bench-all BENCH_ROUNDS=10
make bench-check BENCH_ROUNDS=20 SAVE=before
make bench-build BENCH_ROUNDS=20 COMPARE=before SAVE=after
make bench-declarations BENCH_ROUNDS=20
make bench-solution BENCH_ROUNDS=20
make bench-repeat BENCH_ROUNDS=20
```

Set `BENCH_FILTER=<substring>` (for example `BENCH_FILTER=monorepo`) to run a
subset of workloads during iteration.

[The build driver](build.mjs) builds an isolated release `tsb` binary and runs
the native `tsgo` and `tsrs` binaries with their default parallelism.
[The timer](process.c) uses a monotonic clock around `posix_spawn` through
process exit and collects combined user+system CPU time and peak RSS via
`wait4`, including startup, file I/O, resolution, checking, and output writes.
Each workload discards 3 warmups per engine, then measures `BENCH_ROUNDS`
rounds with rotated engine launch order so no engine has a systematic cache or
thermal advantage. Reports print `p50`, `mean`, sample `±sd`, nearest-rank
`p95`, median combined `CPU`, median peak `RSS`, and output size (`out KiB`),
plus `tsgo/tsb`, `tsrs/tsb`, and `tsrs-fast/tsb` ratios (ratios above 1 favor
`tsb`). A warning is emitted if host 1-minute load average exceeds half the CPU
core count.

### Methodology & equivalence guarantees

Before any timed sample is recorded, [build.mjs](build.mjs) enforces strict
4-way equivalence across `tsb`, `tsgo`, `tsrs`, and `tsrs-fast`:

- **Input parity**: Every engine runs `--listFiles` and must read the exact
  same set of source and library files (same canonical paths and SHA-256 bytes).
- **Diagnostic parity**: Every workload injects a deliberate cross-file or
  cross-package type error (or type mismatch) and verifies all four engines
  reject it with the expected TypeScript diagnostic code (`TS2322` / `TS2345`)
  and non-zero exit status, then clean-checks after restoration.
- **Runtime & source-map parity**: Emitted JavaScript (`fresh`, `unchanged`,
  `edit`, `solution`) is executed under Node.js and must compute the exact
  expected value. Every `.js.map` is verified as valid Source Map v3 with
  embedded `sourcesContent` matching the original source files.
- **Cross-compiler `.d.ts` parity**: In `declarations`, every engine's emitted
  `.d.ts` files are consumed and type-checked by all four engines (a 4×4
  cross-compiler matrix), both on a clean consumer and on an injected consumer
  type error; `upstream-ts` also verifies declaration token parity against
  `tsgo`.
- **Honesty control (`app-128-unindexed`)**: `tsb` ships pre-indexed standard
  libraries (prepared by `make libraries`) for on-demand `skipLibCheck`
  loading. `bench-check` also includes `app-128-unindexed`, which strips `tsb`'s
  library indexes (`--libDir` with raw `.d.ts` only) so the impact of library
  indexing is measured transparently alongside the default configuration.

### Phases & workloads

| Target | Phase | Workloads | Cache directory |
| --- | --- | --- | --- |
| `make bench-check` | `check` (`--noEmit`) | `app-8`, `app-128`, `app-128-unindexed`, `app-512`, `type-heavy` (130 modules: generics, conditional, mapped, template-literal, `const` type params), `tsx-app` (257 TSX modules, `react-jsx`, `nodenext`), `upstream-ts` (4 unmodified TypeScript 7.1.2 modules), `large-2048` (2,049-module DAG) | `.cache/bench/check/` |
| `make bench-build` | `fresh` (cold JS + source maps) | `app-8`, `app-128`, `app-512`, `tsx-app`, `large-2048` | `.cache/bench/builds/` |
| `make bench-declarations` | `declarations` (`--emitDeclarationOnly`) | `upstream-ts`, `type-heavy-dts` (130 modules) | `.cache/bench/declarations/` |
| `make bench-solution` | `solution` (`-b` composite monorepo) | `monorepo-cold`, `monorepo-unchanged`, `monorepo-edit` (16-package, 4-layer DAG, 272 modules) | `.cache/bench/solution/` |
| `make bench-repeat` | `unchanged` + `edit` (incremental) | `app-8`, `app-128`, `app-512` (each compiler uses its own isolated copy and build info) | `.cache/bench/unchanged/`, `.cache/bench/edit/` |

### Incremental & solution build details

In `unchanged` and `edit`, each compiler has its own copy of the project and
its own build record. Before timing, all four engines must catch a changed
argument, preserve the prior entry point under `noEmitOnError`, and recover
after the fix with matching diagnostic text. The `unchanged` phase keeps all
inputs and outputs intact between launches. The `edit` phase alternates a
numeric expression in one leaf module without changing its exported type,
verifies the edited source embedded in the generated source map after every
build, and runs the generated program after warmups and the final sample.
Edits and verification occur outside the timer.

In `solution`, `monorepo-cold` deletes all package `dist/` outputs and build
info before each timed `-b .` launch, `monorepo-unchanged` runs `-b .` on the
clean built monorepo, and `monorepo-edit` alternates a leaf module in layer 3
and verifies the updated runtime result outside the timer.
