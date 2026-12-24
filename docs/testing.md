# Chapter 4: Verification & Compatibility

`tsb` is verified differentially against [Microsoft TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7)
(`tsgo`, commit `715a8bf8d11b6ffac48be74167ea8caefa09e7a7`). Go and Node.js are
used only inside the test harnesses to drive the upstream reference compiler;
the shipped `tsb` binary has no dependency on either runtime.

Upstream fixtures (5,948 conformance and 7,265 compiler regression files under
`tsc/testdata/tests/cases`, Apache-2.0) are cached in `.cache/typescript.git`
and read directly as Git blobs without writing upstream test trees to disk.

## Running verification

```sh
make test          # Blood type-check, lint (0 findings), and unit tests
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
| `make test`, `make verify-blood` | 393 Blood tests (14 Tape properties × 1,024 seeds, 379 guarded `--release --guard` tests) | Compiler invariants, parser/binder recovery under fuzzing, static lint (`0` findings). |
| `make scanner` | 51 scanner/literal fixtures + keyword & Unicode checks | Token classes, punctuator spellings, byte spans, line breaks, IEEE-754 numeric bits, UTF-16 string units, lexical diagnostics. |
| `make parser` | 819 parser, 44 async-arrow, 31 template-type, and 209 JSX/TSX fixtures | Preorder AST node kinds, depths, spans, operators, heritage keywords, and syntax diagnostic codes and spans. |
| `make binder` | 1,292 fixtures (1,625 virtual files) | File-local symbol tables, declaration sites, symbol flags, internal/private names, and binding diagnostics. |
| `make corpus` | All 13,213 pinned upstream fixtures (17,469 virtual scripts) | Batched parse + bind trace parity against the pinned Go oracle. |
| `make checker` | 845 configurations across `conformance/types` | Diagnostic codes/spans and displayed types for named variable declarations. |
| `make semantics` | 1,156 configurations across `classes`, `controlFlow`, `interfaces`, `enums`, `internalModules`, `async`, and `generators` | Diagnostics, named-variable types, and equivalence between lazy and eager library interface loading under `skipLibCheck`. |
| `make corpus-semantics` | All 13,213 upstream `conformance/` and `compiler/` fixtures | Full-corpus differential semantic diagnostics and inferred variable types against `tsgo`. |
| `make diagnostics` | 21 diagnostic parity fixtures | Exact error codes, spans, ordering, message wording, and `relatedInformation` chains vs. `tsgo`. |
| `make emit` | 395 upstream JS emit fixtures + 8 runtime programs | Emitted file sets, normalized/exact JS parity, and Node.js execution equivalence. |
| `make declarations` | 227 upstream `@declaration` fixtures | `.d.ts` output parity, `.d.ts.map` validity, and `tsgo` consumer type-checking. |
| `make sourcemaps` | 4 multi-file project builds (ESM, CJS, JSX, ES2015 downlevel) | `.js.map` and `.d.ts.map` round-trip mappings and Node `--enable-source-maps` stack traces. |
| `make libraries` | All 116 bundled `lib.*.d.ts` files | Parser/binder parity, `.tsb-index` generation, indexed vs. unindexed `skipLibCheck`, and full-library checks across 13 targets. |
| `make program`, `make project`, `make conformance` | Multi-file virtual programs, CLI projects, and single-file conformance cases | Cross-file linking, config discovery, emit containment, `noEmitOnError`, and `tsc` oracle checks (`make oracle`). |
| `make ecosystem`, `make fuzz` | 5 synthetic multi-package projects + 6 adversarial fuzz suites | End-to-end packaging/monorepo behavior and parser/checker hardening. |
| `make realworld` | 17 packages across 16 pinned open-source GitHub repos | Unmodified `tsconfig` checking, injected `TS2322` fault detection, JS/`.d.ts` emit, `tsgo` `.d.ts` consumer checks, and upstream test execution. |

## How differential testing works

Focused front-end and checker runners (`tests/scanner.go`, `tests/parser.go`,
`tests/binder.go`, `tests/checker.go`, `tests/corpus.go`) compile thin Go
adapters against the pinned TypeScript 7.1.2 internal packages. Both `tsb` and
the Go oracle receive identical normalized virtual files and compiler options,
and emit structured trace records for deterministic comparison. Reference
outputs are cached under `.cache/` keyed by upstream revision, adapter hash,
input content, and options.

For large suites with known open gaps, checked-in regression manifests track
exact per-fixture status:

- `tests/corpus-pending.json` — front-end parse (`P`), bind (`B`), both (`X`), or controlled limit (`L`)
- `tests/semantics-pending.json` & `tests/corpus-semantics-pending.json` — diagnostic (`D`), type (`T`), both (`X`), or incomplete (`I`)
- `tests/checker-passing.txt` — passing `conformance/types` configurations
- `tests/emit-pending.json` & `tests/declarations-pending.json` — pending emit cases

Any crash, timeout, inventory change, or regression of a previously passing
case fails the run. Individual runners accept `--details` to inspect mismatches
and `--record` to lock in newly passing cases (recording refuses to drop
existing passes).

## Updating the upstream pin

The pinned TypeScript tag and commit SHA live in
[`tests/upstream.mjs`](../tests/upstream.mjs), and the matching `typescript`
npm oracle version lives in [`Makefile`](../Makefile).

---

← Previous: [Chapter 3: API Stability & Embedding](api-stability.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Chapter 5: Benchmarks](../bench/README.md) →
