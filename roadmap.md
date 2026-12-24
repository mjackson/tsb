# tsb compiler roadmap

tsb compiles TypeScript projects from source to JavaScript, declaration files,
and source maps entirely in Blood. The compatibility target is [Microsoft
TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7)
(`tsgo`). Go and Node.js are used only for reference comparison and test
tooling; the shipped `tsb` binary runs independently of both.

**Current focus** — the core compiler, CLI, emit pipeline, native watch mode,
parallel builds, packaging, and cross-platform CI (`linux-x64`, `linux-arm64`,
`darwin-arm64`) are in place, and `tsb` beats `tsgo` on all 46 current
benchmarks. What separates `tsb` from real production trust is **much broader
upstream test pass rates** and **end-to-end proof against real open-source
TypeScript repositories**.

## Delivered foundation

Already shipped and gated by `make verify` in CI:

- **Front end & libraries**: SIMD scanner, full TS/TSX/JSDoc parser, binder,
  all 116 bundled TypeScript 7.1.2 standard libraries with on-demand indexed
  loading (`skipLibCheck`), and full-library checking across 13 declaration
  graphs.
- **Type checker**: Control-flow graph, generics, conditional/mapped/template
  literal types, classes, namespaces, enums, async/generators, JSDoc/JS
  checking, JSX namespace checking, strict/lint flags, `@ts-ignore` /
  `@ts-expect-error`, `using` / `await using`, Stage 3 decorators, and
  `TS2589`/`TS2590` guards.
- **Emit & projects**: ESM/CommonJS/JSX/ES2015–ES2021 downlevel emit, source
  maps, `.d.ts` + declaration maps (`isolatedDeclarations`, `stripInternal`),
  `tsconfig.json` & `package.json` `exports`/`imports`/`typesVersions`
  resolution, selective incremental builds, parallel topological-wave solution
  builds (`tsb -b`), native OS watch (`FSEvents` / `inotify`+`epoll`),
  drop-in CLI flags, adversarial fuzzing, and standalone reproducible packages.

## Current evidence

| Area | Passing | Remaining gap | What is measured |
| --- | ---: | ---: | --- |
| Blood unit, property & guarded native | 392/392 | 0 | 13 Tape properties × 1,024 seeds, 379 guarded release tests, 0 lint / 0 bandage findings |
| Scanner, parser, JSX parser, binder | 2,450/2,450 | 0 | Focused lexical, syntax, TSX, and local symbol suites |
| Full corpus front end (`make corpus`) | 12,484/13,213 | 716 fixtures | Parse + bind across 17,469 virtual files (`16,670` matched both; 0 failures) |
| Type checker (`make checker`) | 688/845 | 157 configs | `conformance/types` diagnostics + named-variable types (0 incomplete) |
| Semantic suites (`make semantics`) | 1,023/1,156 | 133 configs | `classes`, `controlFlow`, `interfaces` (69/69), `enums` (14/14), `internalModules` (77/77), `async` (185/185), `generators` (18/18) |
| Remaining upstream conformance (semantic) | 0/~4,200 | ~4,200 fixtures | `es6`, `expressions`, `jsdoc`, `externalModules`, `jsx`, `statements`, `salsa`, `esDecorators`, `decorators`, `node`, `moduleResolution`, etc. — parse/bind only today |
| Upstream `compiler/` regressions (semantic) | 0/7,266 | 7,266 fixtures | Real-world regression suite — parse/bind only today |
| Upstream JS / `.d.ts` emit baselines | 44/44 | thousands | Only 44 single-file baselines verified byte-for-byte in `tests/conformance.mjs` |
| Multi-file program & CLI tests | 157/157 | — | 80 `tests/program.mjs` + 77 `tests/project.mjs` |
| Synthetic ecosystem & fuzz suites | 11/11 | — | 5 synthetic projects (`tests/ecosystem.mjs`) + 6 adversarial fuzz checks (`tests/fuzz.mjs`) |
| Real-world open-source repos | 0 | target: 15+ | Unmodified upstream repos compiled & tested end-to-end against `tsgo` |

### Current benchmark baseline (`BENCH_ROUNDS=20`, Apple M5 Pro)

`tsb` currently beats `tsgo` across **36/36** in-memory rows (`make bench`, 40
warm samples — up to **68.80×** on `chain-256 project`, **39.62×** on
`generic-boxes analyze`, **9.74×** on `es5-128 linked`, **3.72×** on `dom-128
linked`, **1.02×–1.27×** on all 6 scan rows) and **10/10** CLI build rows:

| CLI benchmark | 8 modules | 128 modules | 512 modules | 512-mod RSS (`tsb` / `tsgo`) |
| --- | ---: | ---: | ---: | ---: |
| Fresh build (`make bench-build`) | 3.39× (5.86× CPU) | 2.05× (3.54× CPU) | 2.06× (3.62× CPU) | 33.24 / 89.49 MiB (2.69×) |
| Unchanged (`make bench-repeat`) | 6.40× (8.78× CPU) | 5.78× (3.74× CPU) | 3.44× (1.94× CPU) | 9.89 / 74.09 MiB (7.49×) |
| Single-file edit (`make bench-repeat`) | 3.30× (4.36× CPU) | 3.24× (3.11× CPU) | 2.57× (1.95× CPU) | 15.48 / 77.66 MiB (5.02×) |

4-module TypeScript API declaration build (`make bench-declarations`): **14.56
ms** vs 21.10 ms (**1.45×** wall, **2.85×** CPU, **2.73×** RSS).

---

## 1. Close all remaining gaps in existing upstream suites

Finish the fixtures already wired into `make verify` before declaring those
areas complete:

- [ ] **Type checker (`tests/checker.mjs`)**: Close the remaining **157**
  mismatches in `conformance/types` (`688/845` → `845/845`), covering
  recursive assignability, variance, overload resolution, contextual
  multi-argument inference, variadic tuples, unique symbols, conditional/mapped
  type distributivity, and template literal inference.
- [ ] **Semantic suites (`tests/semantics.mjs`)**: Close the remaining **133**
  configuration mismatches across **109** fixtures (`1,023/1,156` →
  `1,156/1,156`):
  - [ ] **93** remaining `conformance/classes` fixtures (initialization order,
    polymorphic `this`, accessibility, abstract/override checks, constructor
    inheritance, static/private member edge cases).
  - [ ] **16** remaining `conformance/controlFlow` fixtures (complex CFG
    narrowing, aliased conditions, loop fixpoints, assertion functions).
- [ ] **Full corpus front end (`tests/corpus.mjs`)**: Burn down the **716**
  pending parse/bind fixtures (`12,484/13,213` → `>= 13,100/13,213`),
  prioritizing the largest clusters:
  - [ ] `conformance/jsdoc` (143) and `conformance/salsa` (58)
  - [ ] `conformance/classes` (35), `conformance/es6` (32), `conformance/types` (19)
  - [ ] `conformance/decorators` (13), `conformance/expressions` (11),
    `conformance/statements` (11), `conformance/externalModules` (9),
    `conformance/importDefer` (7), `conformance/moduleResolution` (7)
- [ ] **Exact diagnostic message & related-information parity**: Verify not
  only diagnostic codes and byte spans, but also diagnostic ordering, message
  wording, and `relatedInformation` chains against `tsgo`.

**Acceptance check.** `tests/checker.mjs` reaches `845/845`,
`tests/semantics.mjs` reaches `1,156/1,156`, and `tests/corpus.mjs` exceeds
99% matching fixtures with 0 regressions and 0 incomplete checks.

## 2. Expand semantic testing across the entire TypeScript 7.1.2 corpus

Currently only ~1,736 of the **13,215** upstream `conformance/` and `compiler/`
fixtures are semantically checked against `tsgo`. Bring the rest of the pinned
corpus under differential type checking:

- [ ] **Core language conformance suites**: Add differential semantic checking
  against `tsgo` for:
  - [ ] `expressions` (376), `statements` (203), `functions` (18), `override`
    (31), `ambient` (22), `constEnums` (10)
  - [ ] `es6` (1,034) and `es7`–`es2026` / `esnext` (~140)
- [ ] **Modules, Node & resolution conformance suites**: Add semantic checking
  for `externalModules` (222), `node` (95), `dynamicImport` (60),
  `moduleResolution` (54), `importSource` (21), `importDefer` (17),
  `importAttributes` (12), and `references` (15) — including virtual
  `node_modules`, `package.json`, symlinks, and directory trees.
- [ ] **JSX, JS/JSDoc & decorators conformance suites**: Add semantic checking
  for `jsx` (210), `jsdoc` (356), `salsa` (197), `esDecorators` (111), and
  `decorators` (88).
- [ ] **Upstream `compiler/` regression suite (7,266 fixtures)**: Build a
  batched differential semantic runner over `tsc/testdata/tests/cases/compiler/`
  with an explicit pending manifest (matching `tests/corpus.mjs` discipline so
  every passing fixture is permanently protected from regression), and drive
  pass rate above **90%** (and then **95%+**).
- [ ] **Harness option coverage**: Move remaining `referenceOnly` options in
  `tests/semantics.mjs` into `supported` so every upstream `@directive`
  combination runs identically in both `tsb` and `tsgo`.

**Acceptance check.** All 5,949 `conformance/` fixtures and all 7,266
`compiler/` fixtures run in tracked differential semantic suites against
`tsgo`, with protected pass lists in CI and zero silent skips.

## 3. Expand differential JavaScript, declaration, and source-map emit tests

Today `tests/conformance.mjs` checks exact JS output on only **44** fixtures.
Prove emit correctness at corpus scale:

- [ ] **JS emit conformance runner**: Compare `tsb` vs `tsgo` emitted `.js`
  (tokens/AST or normalized output) across `conformance/emitter` (13),
  `conformance/es6`, `conformance/externalModules`, `conformance/jsx`,
  `conformance/esDecorators`, `conformance/constEnums`, `transpile/` (25), and
  eligible `compiler/` fixtures across ES2015–ESNext and ESM/CommonJS targets.
- [ ] **Declaration (`.d.ts`) emit conformance runner**: Compare `tsb` vs
  `tsgo` emitted `.d.ts` and `.d.ts.map` files across
  `conformance/declarationEmit` (21) and all `@declaration: true` fixtures in
  `conformance/` and `compiler/`, verifying both output parity and independent
  consumer type-checking with `tsgo`.
- [ ] **Source-map round-trip verification**: Verify generated `.js.map` and
  `.d.ts.map` mappings across multi-file, JSX, enum, namespace, and downlevel
  outputs against Node runtime stack traces and source-map consumers.

**Acceptance check.** Hundreds of upstream JS emit and `.d.ts` emit baselines
are protected in `make verify`, with consumer type-check and Node execution
parity against `tsgo`.

## 4. Prove `tsb` on real-world open-source TypeScript repositories

Synthetic fixtures (`tests/ecosystem.mjs`) are not enough. Build repeatable,
unmodified-repo proof against real open-source TypeScript codebases:

- [ ] **Real-world verification harness (`tools/realworld.mjs` / `make realworld`)**:
  Pin real repositories by Git SHA, install dependencies once in `.cache/realworld/`,
  and run both `tsb` and `tsgo` on each repo's **unmodified** `tsconfig.json`
  (or `tsc -b` solution graph). For every repo, automatically verify:
  1. **Type-check parity**: Identical exit code and matching diagnostic
     codes/locations on both clean check and an injected type-error fault.
  2. **Emit & test-suite execution**: Build JS and `.d.ts` with `tsb`, then
     run the repository's **own upstream test suite** (Vitest/Jest/Node test)
     against `tsb`'s output and assert 100% pass.
  3. **Declaration consumer parity**: Type-check downstream consumers or test
     files using `tsb`-generated `.d.ts` with `tsgo`.
  4. **Real-world performance**: Measure cold wall time, incremental edit time,
     CPU time, and peak RSS for `tsb` vs `tsgo` on the real repo.
- [ ] **Tier 1 — Core TS libraries (target: 100% green)**:
  - [ ] `zod` (heavy recursive generics & inference)
  - [ ] `valibot` (strict modular ESM/CJS schema library)
  - [ ] `hono` (complex conditional/template-literal route typing)
  - [ ] `immer` / `zustand` (state management, mapped types, strict declarations)
  - [ ] `date-fns` / `marked` (large multi-file utility libraries + JSDoc/JS)
- [ ] **Tier 2 — Type-heavy & React/TSX ecosystems (target: 100% green)**:
  - [ ] `trpc` (end-to-end inferred router types, multi-package monorepo)
  - [ ] `drizzle-orm` (extreme SQL builder generic stress & declaration emit)
  - [ ] `tanstack/query` (React/TSX + multi-package workspace)
  - [ ] `type-fest` (pure type-system stress test with `@ts-expect-error` assertions)
  - [ ] A real React/TSX component library (e.g., `radix-ui/primitives` or `shadcn`/Next.js app)
- [ ] **Tier 3 — Large monorepos & self-hosting (target: 100% green)**:
  - [ ] `vite` (large multi-package ESM/Node toolchain)
  - [ ] `vitest` (complex project references & test runner types)
  - [ ] `playwright` or `prisma` TypeScript packages
  - [ ] **Microsoft `TypeScript` itself** (type-check and emit the pinned
    TypeScript compiler codebase with `tsb`, matching `tsgo` diagnostics)
- [ ] **Public compatibility scoreboard & CI tracking**: Commit the pinned
  repo manifest and results table (pass/fail, diagnostics diff count, test
  suite pass, wall time / RSS vs `tsgo`), and run a fast Tier-1 subset in PR
  CI plus the full matrix on scheduled CI runs.

**Acceptance check.** At least **15 pinned real-world open-source TypeScript
repositories** across Tiers 1–3 pass `tsb` type-checking with 0 diagnostic
discrepancies vs `tsgo`, pass their own upstream test suites on `tsb`-emitted
output, and publish reproducible `tsb` vs `tsgo` timing and memory results.

## 5. Sustain the performance lead on real-world codebases

Every compatibility fix must preserve `tsb`'s speed and memory advantage — not
just on synthetic microbenchmarks, but on real repos:

- [ ] **Real-repo benchmark suite**: Track `tsb` vs `tsgo` cold build,
  incremental single-file edit, unchanged rebuild, `tsb -b` monorepo build,
  and peak RSS across the pinned Tier 1–3 open-source repos.
- [ ] **Eliminate real-world bottlenecks**: Profile and optimize any real repo
  where `tsb` falls behind `tsgo` (especially deep generic instantiation caches,
  large `node_modules` package resolution, parallel per-module checking, large
  `.d.ts` printing, and long-running watch memory retention).
- [ ] **Keep all 46 core benchmarks ahead of `tsgo`**: Gate performance
  regressions with `make bench`, `make bench-build`, `make bench-declarations`,
  and `make bench-repeat` (`BENCH_ROUNDS=20`).

**Acceptance check.** `tsb` beats `tsgo` on wall time, CPU time, and peak RSS
across all 46 core benchmarks **and** across the pinned real-world open-source
repositories (cold builds and incremental edits).

---

## Verification commands

Run from the repository root with the [documented prerequisites](README.md):

```sh
make verify
make bench BENCH_ROUNDS=20
make bench-build BENCH_ROUNDS=20
make bench-declarations BENCH_ROUNDS=20
make bench-repeat BENCH_ROUNDS=20
```

Inspect remaining mismatches with `node tests/checker.mjs --details`. Record
reviewed new passes with `--record` on `tests/corpus.mjs`, `tests/checker.mjs`,
and `tests/semantics.mjs`. See [docs/testing.md](docs/testing.md) for the
upstream pin and regression rules.
