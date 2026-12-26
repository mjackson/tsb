# Verification & Compatibility

`tsb` is verified differentially against [Microsoft TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7)
(`tsgo`, commit `715a8bf8d11b6ffac48be74167ea8caefa09e7a7`). Go and Node.js are
used only in the development test harnesses to drive the reference compiler;
the shipped `tsb` binary does not depend on either runtime.

Upstream fixtures (5,948 conformance and 7,265 compiler regression files under
`tsc/testdata/tests/cases`, Apache-2.0) are cached in `.cache/typescript.git`
and read directly as Git blobs.

## Running verification

```sh
make test          # Blood check, lint (0 findings), and unit tests
make verify-blood  # Tape property tests (1,024 seeds) + guarded release native tests
make verify        # Full CI suite: unit, property, differential, emit, fuzz, package, smoke bench
make realworld     # All 17 pinned open-source TypeScript packages
make realworld-ci  # Tier 1 open-source CI gate (p-queue, ky, immer, marked)
```

`VERIFY_SEEDS=<n>` overrides the property-test seed count used by
[`tools/verify.mjs`](../tools/verify.mjs).

## Verification suites

| Make target | Scope | What is compared |
| --- | --- | --- |
| `make test`, `make verify-blood` | Blood unit & property suites (Tape properties × 1,024 seeds + guarded `--release --guard` native tests) | Compiler invariants, parser/binder recovery under fuzzing, static lint (`0` findings). |
| `make scanner` | 51 scanner/literal fixtures + keyword & Unicode checks | Token classes, punctuators, byte spans, line breaks, IEEE-754 numeric bits, UTF-16 string units, lexical diagnostics. |
| `make corpus` | All 13,213 pinned upstream fixtures (17,469 virtual scripts) | Batched parse + bind trace parity against the pinned Go oracle. |
| `make corpus-semantics` | All 13,213 upstream `conformance/` and `compiler/` fixtures | Full-corpus differential semantic diagnostics and inferred variable types against `tsgo`. |
| `make diagnostics` | 20 exact diagnostic parity fixtures + `relatedInformation` chains and CLI `--format` checks | Exact error codes, spans, ordering, message wording, `relatedInformation` chains, and structured CLI output vs. `tsgo`. |
| `make emit` | 1,587 upstream JS emit fixtures + 11 runtime programs | Emitted file sets, normalized/exact JS parity (including `--minify`), and Node.js execution equivalence. |
| `make declarations` | 1,573 upstream `@declaration` fixtures | `.d.ts` output parity, `.d.ts.map` validity, and `tsgo` consumer type-checking. |
| `make sourcemaps` | 7 multi-file project builds (ESM, CJS/enum/namespace, JSX, ES2015 downlevel, ES2022 class fields/private methods, generators/destructuring, Stage 3 decorators) | `.js.map` and `.d.ts.map` round-trip mappings and Node `--enable-source-maps` stack traces. |
| `make libraries` | All 116 bundled `lib.*.d.ts` files | Parser/binder parity, `.tsb-index` generation, indexed vs. unindexed `skipLibCheck`, and full-library checks across 13 targets. |
| `make program`, `make project`, `make conformance`, `make oracle` | Multi-file virtual programs, CLI projects, and single-file conformance cases | Cross-file linking, config discovery, emit containment, `noEmitOnError`, and `tsc` oracle checks. |
| `make ecosystem`, `make fuzz` | 5 synthetic multi-package projects + 6 adversarial fuzz suites | End-to-end packaging/monorepo behavior and parser/checker hardening. |
| `make realworld`, `make realworld-ci` | 17 packages across 16 pinned open-source GitHub repos (plus 4-repo Tier 1 CI gate) | Unmodified `tsconfig` checking, injected `TS2322` fault detection, JS/`.d.ts` emit, `tsgo` `.d.ts` consumer checks, and upstream test execution. |

## Differential harness & regression manifests

Active Go reference adapters (`tests/scanner.go`, `tests/parser.go`,
`tests/binder.go`, `tests/checker.go`, `tests/corpus.go`, and
`tests/corpus-semantics.go`, sharing helpers in `tests/traces.go` and
`tests/projects.go`) compile against the pinned TypeScript 7.1.2 internal
packages to back the differential runners and in-memory benchmarks
(`libraries.mjs`, `program.mjs`, `bench/run.mjs`, `corpus.mjs`,
`corpus-semantics.mjs`). Both engines receive identical normalized virtual
files and options and emit structured traces. Reference outputs are cached
under `.cache/` keyed by upstream revision, adapter hash, input content, and
options.

Checked-in regression manifests enforce monotonic progress across large suites:

- `tests/corpus-pending.json` — front-end parse (`P`), bind (`B`), both (`X`), or controlled limit (`L`)
- `tests/corpus-semantics-pending.json` — diagnostic (`D`), type (`T`), both (`X`), or incomplete (`I`)
- `tests/emit-pending.json` & `tests/declarations-pending.json` — pending JS and `.d.ts` emit cases
- `tests/realworld-pending.json` — per-repository diagnostic counts (`tsbErrs` vs. `tsgoErrs`) across the 17 pinned open-source packages

Any crash, timeout, inventory change, or regression of a previously passing
case fails the run. Runners accept `--details` to inspect mismatches and
`--record` to record new passes (recording refuses to drop existing passes).

The pinned TypeScript tag and SHA live in
[`tests/upstream.mjs`](../tests/upstream.mjs), and the matching `typescript`
npm oracle version lives in [`Makefile`](../Makefile).

---

← Previous: [Blood API & Versioning](09_api_stability.md) · [Table of Contents](README.md)
