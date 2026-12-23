# Comparing tsb with tsgo

Run from the repository root with the Blood, Go, Node, Git and tar prerequisites
in the [project README](../README.md). The first run can download the pinned
TypeScript checkout, Go toolchain and modules.

```sh
make bench
make bench SAVE=before
make bench COMPARE=before
make bench COMPARE=before SAVE=after BENCH_ROUNDS=20
```

`make verify-bench` checks a scan sample and a declaration build without
updating saved measurements. It runs as part of `make verify`.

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

## Complete native builds

On macOS or Linux with npm and a C compiler, run the separate build benchmark.

```sh
make bench-build BENCH_ROUNDS=20 SAVE=before
make bench-build BENCH_ROUNDS=20 COMPARE=before SAVE=after
```

[The build driver](build.mjs) uses the release Blood CLI and the native
binary from the pinned TypeScript npm package. Both run with their default
parallelism. Each application contains an entry point, an installed package
and 8, 128 or 512 local modules. Both compilers check the same ES2015 and DOM
libraries with `skipLibCheck` and emit ES modules with maps and embedded source.
As in a regular installation, tsb can read the dependency indexes prepared by
`make libraries`. Both compilers start each build without project caches.
Before timing, the driver compares file lists and hashes, checks every map's
sources, runs both outputs against a known answer and checks an intentional
cross-file error. Whitespace and exact map segments can differ.

[The timer](process.c) uses a monotonic clock around process creation through
exit and collects CPU time and peak RSS with `wait4`. This includes startup,
file reads, resolution, checking and output writes. The driver deletes output
before each launch, discards two warmups per engine and alternates launch
order. OS caches stay warm. No incremental compiler state carries over.

Each row shows median and nearest-rank p95 wall time, median combined CPU time,
median peak RSS and output size. Ratios above one favor tsb. The latest JSON
and named runs live in `.cache/bench/builds/`, including raw resource samples,
input hashes and binary fingerprints. Compare on the same idle host. Block
counts describe OS-reported operations and can be zero on cached filesystems.

## Declaration builds

`make bench-declarations BENCH_ROUNDS=20 SAVE=before` runs fresh declaration
builds on four unmodified source modules from the pinned TypeScript tree.
These are the WTF-8 codec, API timing collector, generated user preferences and
generated VS Code protocol. They share one strict ES2022 project with DOM,
`skipLibCheck`, `noEmitOnError` and `emitDeclarationOnly`. This measures a
subset of a real codebase. It does not build the whole TypeScript package.

Before timing, both compilers must read the same source and library bytes and
produce the same output paths. The driver compares the source bytes of each
declaration token, ignoring comments and whitespace. In particular, tsb omits
some documentation comments, so output sizes differ. Both compilers then
check a separate consumer against each set of declarations and must agree
on a deliberately invalid method call. Each measured build starts with no
output and must reproduce that compiler's preflight file hashes. These checks
run outside the timed interval. Reports live in `.cache/bench/declarations/`.
Use `COMPARE=before` with the same benchmark revision for a paired comparison.

## Repeat builds

`make bench-repeat BENCH_ROUNDS=20 SAVE=before` measures unchanged incremental
builds and builds after editing a dependency. It accepts the same sampling
and comparison flags as `bench-build`. Reports and snapshots for the two
phases live separately under `.cache/bench/unchanged` and `.cache/bench/edit`.

Each compiler has its own copy of the project and its own build record.
Before timing, both must catch a changed argument, preserve the prior entry
point under `noEmitOnError` and recover after the fix. The runner requires
identical diagnostic text and checks each compiler's exit code. tsgo uses
1 for skipped emission in this case. tsb reports code 2 for type errors.

The unchanged phase keeps all inputs and outputs intact between launches.
The edit phase alternates a numeric expression in one leaf module without
changing its exported type. It checks the edited source embedded in the
generated map after every build, and runs the generated program after both
warmups and the last sample. Edits and verification occur outside the
timer. Each measurement starts a fresh native process and includes reading
and updating build information. Isolated edits use selective incremental
checking (`tsb-build-3`) with cached public declaration summaries, reuse
verified JavaScript and maps from unchanged sources, and skip writes for
identical outputs.
