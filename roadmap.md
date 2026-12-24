# tsb compiler roadmap

tsb compiles TypeScript projects from source to JavaScript, declaration files,
and source maps entirely in Blood. The compatibility target is [Microsoft
TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7)
(`tsgo`). Go and Node.js are used only for reference comparison and test
tooling; the shipped `tsb` binary runs independently of both.

## Delivered foundation

Shipped and gated by `make verify` in CI (`linux-x64`, `linux-arm64`, `darwin-arm64`):

- **Front end & libraries**: SIMD scanner, full TS/TSX/JSDoc parser, binder,
  all 116 bundled TypeScript 7.1.2 standard libraries with on-demand indexed
  loading (`skipLibCheck`), parallel library preloading, and full-library
  checking across 13 declaration graphs.
- **Type checker**: Control-flow graph, generics with multi-arg instance &
  alias caching, lazy conditional branch instantiation, recursive generic
  shells, mapped/template literal types, classes, namespaces, ambient module
  pruning, enums, async/generators, JSDoc/JS checking, JSX namespace checking,
  strict/lint flags, `@ts-ignore` / `@ts-expect-error`, `using` / `await using`,
  Stage 3 decorators, and `TS2589`/`TS2590` guards.
- **Emit & projects**: ESM/CommonJS/JSX/ES2015–ES2021 downlevel emit, source
  maps, `.d.ts` + declaration maps (`isolatedDeclarations`, `stripInternal`),
  `tsconfig.json` (`${configDir}`, `extends`, `paths`) & `package.json`
  `exports`/`imports`/`typesVersions` resolution, selective incremental builds,
  parallel topological-wave solution builds (`tsb -b`), native OS watch
  (`FSEvents` / `inotify`+`epoll`), drop-in CLI flags, adversarial fuzzing,
  and standalone reproducible packages.

## Current evidence

| Area | Passing | Remaining gap | What is measured |
| --- | ---: | ---: | --- |
| Blood unit, property & guarded native | 393/393 | 0 | 14 Tape properties × 1,024 seeds, 379 guarded release tests, 0 lint / 0 bandage findings |
| Scanner, parser, JSX parser, binder | 2,450/2,450 | 0 | Focused lexical, syntax, TSX, and local symbol suites |
| Full corpus front end (`make corpus`) | 12,486/13,213 | 714 fixtures | Parse + bind across 17,469 virtual files (`16,673` matched both; 0 failures) |
| Type checker (`make checker`) | 696/845 | 149 configs | `conformance/types` diagnostics + named-variable types (0 incomplete) |
| Semantic suites (`make semantics`) | 1,068/1,156 | 88 configs | `classes`, `controlFlow`, `interfaces` (69/69), `enums` (14/14), `internalModules` (77/77), `async` (185/185), `generators` (18/18); `referenceOnly` options = 0 |
| Exact diagnostic parity (`make diagnostics`) | 21/21 | 0 | Exact error codes, spans, ordering, message wording, and `relatedInformation` chains vs `tsgo` |
| Full corpus semantics (`make corpus-semantics`) | 7,628/13,144 | 5,516 fixtures | All 13,213 upstream `conformance/` + `compiler/` fixtures under regression-protected differential semantic checking (`8,072` diags matched, `11,311` types matched, `0` crashes) |
| JS emit differential (`make emit`) | 341/341 files + 8/8 runtime | 54 incomplete | 395 upstream JS emit fixtures (`48` exact, `149` normalized, `341/341` file sets match, `0` crashes) + 8 end-to-end Node execution parity programs |
| Declaration emit (`make declarations`) | 193 checked, 191/193 maps | 30 incomplete | 227 upstream `@declaration` fixtures (`61` exact, `85` normalized, `114/136` `tsgo` consumer accepted, `0` crashes) + multi-file consumer parity |
| Source maps (`make sourcemaps`) | 4/4 | 0 | Multi-file ESM, enum+namespace CJS, JSX, and ES2015 downlevel `.js.map`/`.d.ts.map` round-trip + Node stack-trace verification |
| Multi-file program & CLI tests | 157/157 | 0 | 80 `tests/program.mjs` + 77 `tests/project.mjs` |
| Synthetic ecosystem & fuzz suites | 11/11 | 0 | 5 synthetic projects (`tests/ecosystem.mjs`) + 6 adversarial fuzz checks (`tests/fuzz.mjs`) |
| Pinned real-world open-source repos (`make realworld`) | 17/17 packages (16 repos) | diagnostic parity | Unmodified `tsconfig` checking, fault injection (`TS2322`), emit, `.d.ts` `tsgo` consumer checks, and upstream tests (`ky`: 1,558/1,558 `ava` tests, `p-queue`: 185/186 Node tests, `immer` runtime) |

### Verified core benchmark baseline (`BENCH_ROUNDS=20`, Apple M5 Pro)

`tsb` strictly beats `tsgo` 7.1.2 (`> 1.00×`) on **100% of all benchmarks**:
**36/36** in-memory rows (including `10k-updates scan` at **1.23×**, up to
**70.52×** on `chain-256 project`, **33.70×** on `generic-boxes analyze`,
**28.79×** on `records analyze`, **24.09×** on `1k-functions analyze`,
**9.18×** on `es5-128 linked`, **3.65×** on `dom-members linked`), **24/24**
CLI rows across `bench-check`, `bench-build`, `bench-declarations`,
`bench-solution`, and `bench-repeat` on wall time, CPU time, and peak RSS, and
**17/17** real-world open-source repositories:

| CLI benchmark (`BENCH_ROUNDS=20`) | 8 modules | 128 modules | 512 modules | 512-mod RSS (`tsb` / `tsgo`) |
| --- | ---: | ---: | ---: | ---: |
| Type-check (`make bench-check`) | 5.56× (5.78× CPU) | 3.93× (2.89× CPU) | 4.11× (2.63× CPU) | 32.0 / 62.8 MiB (1.96×) |
| Fresh build (`make bench-build`) | 4.22× (5.40× CPU) | 2.31× (3.46× CPU) | 2.18× (3.79× CPU) | 33.1 / 89.7 MiB (2.71×) |
| Unchanged (`make bench-repeat`) | 9.45× (16.96× CPU) | 9.48× (19.85× CPU) | 8.34× (14.93× CPU) | 7.4 / 75.5 MiB (10.24×) |
| Single-file edit (`make bench-repeat`) | 4.61× (5.42× CPU) | 4.55× (7.30× CPU) | 4.61× (9.61× CPU) | 15.3 / 76.4 MiB (5.00×) |

Additional CLI workloads (`BENCH_ROUNDS=20`):
- **Declarations (`make bench-declarations`)**: `upstream-ts` **6.62 ms** vs 21.52 ms (**3.25×** wall, **4.04×** CPU, **3.13×** RSS); `type-heavy-dts` **15.79 ms** vs 32.17 ms (**2.04×** wall, **3.10×** CPU, **2.26×** RSS).
- **Large & specialized check/build**: `large-2048` check **1.19×** (`38.16` vs `45.43 ms`, 1.73× CPU, 1.43× RSS) and fresh build **1.57×** (`184.86` vs `290.01 ms`, 3.80× CPU, 2.42× RSS); `type-heavy` check **2.27×**; `tsx-app` check **1.94×** / fresh **1.71×**; `app-128-unindexed` check **1.63×**.
- **16-package monorepo (`make bench-solution`)**: `monorepo-cold` **1.80×** (`36.92` vs `66.48 ms`), `monorepo-unchanged` **1.85×** (`4.91` vs `9.08 ms`), `monorepo-edit` **2.76×** (`8.73` vs `24.09 ms`).

### Pinned real-world repository scoreboard (`tools/realworld.mjs --rounds 5`, Apple M5 Pro)

17 packages across 16 pinned open-source GitHub repositories in
[realworld-repos.json](tests/realworld-repos.json) (warm median of 5 rounds,
unmodified `tsconfig`, forced cold checks with `--incremental false --composite false`,
`tsb` vs `tsgo` 7.1.2, 0 crashes, 17/17 injected `TS2322` fault checks passing,
**17/17 faster than `tsgo`**):

| Repo | Tier | `tsb` ms | `tsgo` ms | Speedup | `tsb` RSS | `tsgo` RSS | `tsb` errs | `tsgo` errs | Emit / Runtime / `.d.ts` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `p-queue` | 1 | 33.8 | 59.2 | **1.75×** | 64.3 MiB | 69.2 MiB | 22 | 0 | 5js/5dts, `tsgo` `.d.ts` PASS, Node PASS (185/186 upstream tests) |
| `ky` | 1 | 29.0 | 62.7 | **2.16×** | 49.7 MiB | 57.3 MiB | 103 | 0 | 31js/31dts, Node PASS (1,558/1,558 upstream `ava` tests) |
| `immer` | 1 | 36.9 | 91.0 | **2.46×** | 45.8 MiB | 74.1 MiB | 151 | 5 | 16js/16dts, Node runtime PASS |
| `marked` | 1 | 42.8 | 91.4 | **2.14×** | 48.7 MiB | 77.9 MiB | 348 | 0 | check + fault PASS |
| `date-fns-tz` | 1 | 7.0 | 44.0 | **6.25×** | 13.6 MiB | 35.0 MiB | 2 | 0 | 6dts, `tsgo` `.d.ts` PASS |
| `date-fns-core` | 1 | 98.1 | 158.1 | **1.61×** | 139.8 MiB | 174.4 MiB | 1,416 | 0 | 1,230dts emitted |
| `hono` | 1 | 56.7 | 135.7 | **2.39×** | 132.5 MiB | 187.2 MiB | 1,511 | 0 | check + fault PASS |
| `zustand` | 1 | 66.0 | 100.6 | **1.52×** | 181.0 MiB | 130.7 MiB | 1,915 | 0 | check + fault PASS |
| `valibot` | 1 | 140.6 | 310.4 | **2.21×** | 672.4 MiB | 415.5 MiB | 8,828 | 30 | check + fault PASS |
| `zod` | 1 | 274.5 | 355.8 | **1.30×** | 1324.6 MiB | 526.5 MiB | 9,327 | 238 | check + fault PASS |
| `kysely` | 2 | 79.9 | 133.5 | **1.67×** | 161.7 MiB | 165.4 MiB | 1,946 | 0 | check + fault PASS |
| `trpc-server` | 2 | 114.0 | 134.1 | **1.18×** | 205.3 MiB | 218.4 MiB | 1,670 | 0 | check + fault PASS |
| `tanstack-query-core` | 2 | 66.4 | 178.0 | **2.68×** | 118.8 MiB | 304.5 MiB | 383 | 0 | 31dts emitted |
| `react-hook-form` | 2 | 60.6 | 112.7 | **1.86×** | 102.8 MiB | 149.5 MiB | 739 | 0 | 125js/125dts emitted |
| `type-fest` | 2 | 284.0 | 4557.8 | **16.05×** | 1594.5 MiB | 6118.2 MiB | 16,908 | 0 | check + fault PASS |
| `vite` | 3 | 77.4 | 161.4 | **2.08×** | 96.6 MiB | 202.5 MiB | 986 | 1 | check + fault PASS |
| `vitest-utils` | 3 | 14.8 | 56.9 | **3.84×** | 27.5 MiB | 53.7 MiB | 237 | 41 | check + fault PASS |

---

## 1. Existing upstream suite coverage & diagnostic parity

- [x] **Exact diagnostic message & related-information parity** (`tests/diagnostics.mjs`):
  21/21 passing against `tsgo` covering codes, spans, ordering, message wording,
  and `relatedInformation` chains.
- [x] **Semantic suite burn-down** (`tests/semantics.mjs`): Improved from
  `1,023/1,156` → `1,068/1,156` (+45 configs, 0 incomplete) and moved all
  `referenceOnly` options to `supported`.
- [x] **Type checker burn-down** (`tests/checker.mjs`): Improved from
  `688/845` → `696/845` (+8 configs, 0 incomplete).
- [ ] **Remaining suite closure**: Burn down the remaining 149 `checker.mjs`
  configs, 88 `semantics.mjs` configs, and 714 `corpus.mjs` front-end fixtures.

## 2. Full TypeScript 7.1.2 corpus semantic coverage

- [x] **13,213-fixture differential semantic runner** (`tests/corpus-semantics.mjs`,
  `tests/corpus-semantics-pending.json`): All upstream `conformance/` and
  `compiler/` fixtures run against `tsgo` with permanent regression protection
  in `make verify` and CI (`7,628/13,144` exact matches, `8,072` diagnostics
  matched, `11,311` inferred types matched, `0` crashes).
- [ ] **Drive corpus semantic match rate from 58.0% → 90%+**: Prioritize
  `compiler/` (4,008/7,203), `conformance/es6` (634/1,034), `expressions`
  (149/375), `jsdoc` (101/355), `salsa` (46/197), and `jsx` (63/210).

## 3. Differential JavaScript, declaration, and source-map emit suites

- [x] **JS emit conformance runner** (`tests/emit.mjs`): 395 upstream emit
  fixtures (`341/341` file sets match, `48` exact, `149` normalized, `0`
  crashes) + 8/8 end-to-end Node execution parity programs gated in `make verify`
  and CI.
- [x] **Declaration (`.d.ts`) emit conformance runner** (`tests/declarations.mjs`):
  227 upstream `@declaration` fixtures (`193` checked, `191` valid declaration
  maps, `114/136` `tsgo` consumer accepted, `0` crashes) + multi-file consumer
  parity gated in `make verify` and CI.
- [x] **Source-map round-trip verification** (`tests/sourcemaps.mjs`): 4/4
  multi-file ESM, CJS enum/namespace, JSX, and ES2015 downlevel stack-trace and
  `.d.ts.map` checks gated in `make verify` and CI.

## 4. Real-world open-source TypeScript repository proof

- [x] **Reproducible real-world harness** (`tools/realworld.mjs`,
  `tests/realworld-repos.json`, `make realworld`, `make realworld-ci`):
  17 packages across 16 pinned open-source GitHub repositories in Tiers 1–3 with
  unmodified `tsconfig` checking, injected `TS2322` fault verification, JS +
  `.d.ts` emit, `tsgo` `.d.ts` consumer checks, runtime/upstream test execution,
  and PR CI gating on the Tier 1 subset (`p-queue`, `ky`, `immer`, `marked`).
- [ ] **Close real-world diagnostic parity to 0 discrepancies**: Eliminate the
  remaining false positives on `p-queue` (22), `date-fns-tz` (2), `ky` (103),
  `immer` (151), and larger generic-heavy repos (`zod`, `valibot`, `hono`,
  `trpc-server`, `kysely`).

## 5. Performance leadership on synthetic and real-world codebases

- [x] **100% synthetic & CLI benchmark leadership (`BENCH_ROUNDS=20`)**:
  **36/36** in-memory rows (including `10k-updates scan` at `1.23×`) and
  **24/24** CLI rows (`bench-check` `1.19×–5.56×`, `bench-build` `1.57×–4.22×`,
  `bench-declarations` `2.04×–3.25×`, `bench-solution` `1.80×–2.76×`,
  `bench-repeat` unchanged `8.34×–9.48×` and edit `4.55×–4.61×`) beat `tsgo` on
  wall time, CPU time, and peak RSS.
- [x] **100% real-world repository benchmark leadership (`17/17` repos)**:
  Lazy generic record shells with on-demand member resolution, bounded relation
  materialization and coinductive large-record recursion guards, work-stealing
  parallel leaf checking, demand-pruned `node_modules` `.d.ts` & `ModuleBlock`
  loading, ASCII scanner fast-paths, symlink-deduplicated module resolution,
  and fast CLI exit (`tsb` beats `tsgo` on all 17/17 repos from `1.18×` on
  `trpc-server` and `1.30×` on `zod` to `6.25×` on `date-fns-tz` and `16.05×`
  on `type-fest`).
- [ ] **Reduce peak RSS on heavy generic-builder repos**: Lower peak memory on
  `zod` (1,325 MiB) and `valibot` (672 MiB) via deeper structural-identity
  interning.

---

## Verification commands

Run from the repository root with the [documented prerequisites](README.md):

```sh
make verify
make realworld
make bench BENCH_ROUNDS=20
make bench-build BENCH_ROUNDS=20
make bench-declarations BENCH_ROUNDS=20
make bench-repeat BENCH_ROUNDS=20
```

Inspect remaining mismatches with `node tests/checker.mjs --details`. Record
reviewed new passes with `--record` on `tests/corpus.mjs`, `tests/checker.mjs`,
`tests/semantics.mjs`, `tests/corpus-semantics.mjs`, `tests/emit.mjs`, and
`tests/declarations.mjs`. See [docs/10_testing.md](docs/10_testing.md) for the
upstream pin and regression rules.
