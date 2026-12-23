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

When the checker adapter is available, [the check pass](check.blood.in) is included.
The check and analyze workloads include 1,000 and 5,000 typed functions,
400 records with 40 deliberate assignment errors, and 600 uses of a generic
interface and function with alternating string and numeric arguments. Front-end measurements also include the upstream
`parserRealSource11.ts` recovery fixture and a single function
with 10,000 updates. The phases overlap. Use the analyze row for the combined measurement.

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

Analyze times a new in-memory program on every sample. It includes loading
and binding the bundled TypeScript library in tsgo. tsb currently constructs
a small intrinsic library in Blood. This makes the analyze ratio particularly
sensitive to fixed setup costs on small files. Check excludes tsgo program
construction and measures the checker separately.

The two compilers do different amounts of work. tsb's binder also resolves
lexical references. tsgo's checker implements more semantics and uses a larger
standard library. Matching traces on these inputs makes a useful regression
test, but does not establish complete equivalence or predict whole-project
build times.

The binder and checker drivers keep their inputs live through the stop
timestamp. Earlier runs could include destruction of the syntax tree or
bindings. The protocol hash intentionally prevents comparing those runs
with the corrected timers. For an optimization comparison, run both
compiler versions with the same drivers.
