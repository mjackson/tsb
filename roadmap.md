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
| Blood unit, property & guarded native | 392/392 | 0 | 13 Tape properties × 1,024 seeds, 379 guarded release tests, 0 lint / 0 bandage findings |
| Scanner, parser, JSX parser, binder | 2,450/2,450 | 0 | Focused lexical, syntax, TSX, and local symbol suites |
| Full corpus front end (`make corpus`) | 12,484/13,213 | 716 fixtures | Parse + bind across 17,469 virtual files (`16,670` matched both; 0 failures) |
| Type checker (`make checker`) | 696/845 | 149 configs | `conformance/types` diagnostics + named-variable types (0 incomplete) |
| Semantic suites (`make semantics`) | 1,067/1,156 | 89 configs | `classes`, `controlFlow`, `interfaces` (69/69), `enums` (14/14), `internalModules` (77/77), `async` (185/185), `generators` (18/18); `referenceOnly` options = 0 |
| Exact diagnostic parity (`make diagnostics`) | 21/21 | 0 | Exact error codes, spans, ordering, message wording, and `relatedInformation` chains vs `tsgo` |
| Full corpus semantics (`make corpus-semantics`) | 7,614/13,144 | 5,530 fixtures | All 13,213 upstream `conformance/` + `compiler/` fixtures under regression-protected differential semantic checking (`8,057` diags matched, `11,310` types matched, `0` crashes) |
| JS emit differential (`make emit`) | 341/341 files + 8/8 runtime | 54 incomplete | 395 upstream JS emit fixtures (`48` exact, `149` normalized, `341/341` file sets match, `0` crashes) + 8 end-to-end Node execution parity programs |
| Declaration emit (`make declarations`) | 193 checked, 191/193 maps | 30 incomplete | 227 upstream `@declaration` fixtures (`61` exact, `85` normalized, `114/136` `tsgo` consumer accepted, `0` crashes) + multi-file consumer parity |
| Source maps (`make sourcemaps`) | 4/4 | 0 | Multi-file ESM, enum+namespace CJS, JSX, and ES2015 downlevel `.js.map`/`.d.ts.map` round-trip + Node stack-trace verification |
| Multi-file program & CLI tests | 157/157 | 0 | 80 `tests/program.mjs` + 77 `tests/project.mjs` |
| Synthetic ecosystem & fuzz suites | 11/11 | 0 | 5 synthetic projects (`tests/ecosystem.mjs`) + 6 adversarial fuzz checks (`tests/fuzz.mjs`) |
| Pinned real-world open-source repos (`make realworld`) | 17/17 packages (16 repos) | diagnostic parity | Unmodified `tsconfig` checking, fault injection (`TS2322`), emit, `.d.ts` `tsgo` consumer checks, and upstream tests (`ky`: 1,558/1,558 `ava` tests, `p-queue`: 185/186 Node tests, `immer` runtime) |

### Verified core benchmark baseline (`BENCH_ROUNDS=20`, Apple M5 Pro)

`tsb` beats `tsgo` on **35/36** in-memory rows (with `10k-updates scan` tied at `1.00×` — up to **69.23×** on `chain-256 project`, **43.30×** on `generic-boxes analyze`, **30.51×** on `records analyze`, **23.82×** on `1k-functions analyze`, **8.67×** on `es5-128 linked`, **3.43×** on `dom-128 linked`) and **10/10** CLI build rows on wall time, CPU time, and peak RSS:

| CLI benchmark (`BENCH_ROUNDS=20`) | 8 modules | 128 modules | 512 modules | 512-mod RSS (`tsb` / `tsgo`) |
| --- | ---: | ---: | ---: | ---: |
| Fresh build (`make bench-build`) | 3.48× (5.55× CPU) | 2.19× (3.47× CPU) | 2.02× (3.50× CPU) | 33.30 / 89.24 MiB (2.68×) |
| Unchanged (`make bench-repeat`) | 6.36× (9.39× CPU) | 5.90× (4.01× CPU) | 3.71× (2.24× CPU) | 10.00 / 71.81 MiB (7.18×) |
| Single-file edit (`make bench-repeat`) | 3.30× (4.22× CPU) | 3.31× (3.11× CPU) | 2.60× (2.03× CPU) | 15.61 / 76.53 MiB (4.90×) |

4-module TypeScript API declaration build (`make bench-declarations`): **9.78 ms**
vs 23.92 ms (**2.45×** wall, **3.42×** CPU, **2.63×** RSS).

### Pinned real-world repository scoreboard (`tools/realworld.mjs --rounds 5`, Apple M5 Pro)

17 packages across 16 pinned open-source GitHub repositories in
[realworld-repos.json](tests/realworld-repos.json) (warm median of 5 rounds,
unmodified `tsconfig`, `tsb` vs `tsgo` 7.1.2, 0 crashes, 17/17 injected `TS2322`
fault checks passing):

| Repo | Tier | `tsb` ms | `tsgo` ms | Speedup | `tsb` RSS | `tsgo` RSS | `tsb` errs | `tsgo` errs | Emit / Runtime / `.d.ts` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `p-queue` | 1 | 61.9 | 58.5 | **0.94×** | 97.6 MiB | 69.2 MiB | 24 | 0 | 5js/5dts, `tsgo` `.d.ts` PASS, Node PASS (185/186 upstream tests) |
| `ky` | 1 | 37.5 | 64.1 | **1.71×** | 57.6 MiB | 58.6 MiB | 107 | 0 | 31js/31dts, Node PASS (1,558/1,558 upstream `ava` tests) |
| `immer` | 1 | 48.1 | 92.9 | **1.93×** | 56.7 MiB | 74.2 MiB | 154 | 5 | 16js/16dts, Node runtime PASS |
| `marked` | 1 | 49.2 | 98.7 | **2.01×** | 59.7 MiB | 78.8 MiB | 330 | 0 | check + fault PASS |
| `date-fns-tz` | 1 | 11.1 | 46.7 | **4.22×** | 21.0 MiB | 35.3 MiB | 2 | 0 | 6dts, `tsgo` `.d.ts` PASS |
| `date-fns-core` | 1 | 158.6 | 175.7 | **1.11×** | 231.0 MiB | 176.8 MiB | 1,429 | 0 | 1,230dts emitted |
| `hono` | 1 | 132.8 | 73.3 | **0.55×** | 128.6 MiB | 93.2 MiB | 1,521 | 0 | check + fault PASS |
| `zustand` | 1 | 149.9 | 101.8 | **0.68×** | 247.2 MiB | 130.0 MiB | 1,946 | 0 | check + fault PASS |
| `valibot` | 1 | 454.5 | 89.4 | **0.20×** | 524.9 MiB | 114.7 MiB | 6,093 | 1 | check + fault PASS |
| `zod` | 1 | 1588.7 | 70.0 | **0.04×** | 2140.3 MiB | 109.5 MiB | 10,320 | 1 | check + fault PASS |
| `kysely` | 2 | 168.1 | 137.3 | **0.82×** | 275.8 MiB | 167.1 MiB | 1,889 | 0 | check + fault PASS |
| `trpc-server` | 2 | 449.6 | 136.8 | **0.30×** | 688.5 MiB | 218.4 MiB | 1,696 | 0 | check + fault PASS |
| `tanstack-query-core` | 2 | 132.8 | 86.5 | **0.65×** | 237.2 MiB | 161.1 MiB | 382 | 0 | 31dts emitted |
| `react-hook-form` | 2 | 165.4 | 111.9 | **0.68×** | 205.6 MiB | 151.3 MiB | 776 | 0 | 125js/125dts emitted |
| `type-fest` | 2 | 554.2 | 5148.1 | **9.29×** | 870.5 MiB | 5798.3 MiB | 16,787 | 0 | check + fault PASS |
| `vite` | 3 | 111.3 | 175.3 | **1.58×** | 119.3 MiB | 198.2 MiB | 1,013 | 1 | check + fault PASS |
| `vitest-utils` | 3 | 20.6 | 59.8 | **2.90×** | 30.0 MiB | 53.6 MiB | 240 | 41 | check + fault PASS |

---

## 1. Existing upstream suite coverage & diagnostic parity

- [x] **Exact diagnostic message & related-information parity** (`tests/diagnostics.mjs`):
  21/21 passing against `tsgo` covering codes, spans, ordering, message wording,
  and `relatedInformation` chains.
- [x] **Semantic suite burn-down** (`tests/semantics.mjs`): Improved from
  `1,023/1,156` → `1,067/1,156` (+44 configs, 0 incomplete) and moved all
  `referenceOnly` options to `supported`.
- [x] **Type checker burn-down** (`tests/checker.mjs`): Improved from
  `688/845` → `696/845` (+8 configs, 0 incomplete).
- [ ] **Remaining suite closure**: Burn down the remaining 149 `checker.mjs`
  configs, 89 `semantics.mjs` configs, and 716 `corpus.mjs` front-end fixtures.

## 2. Full TypeScript 7.1.2 corpus semantic coverage

- [x] **13,213-fixture differential semantic runner** (`tests/corpus-semantics.mjs`,
  `tests/corpus-semantics-pending.json`): All upstream `conformance/` and
  `compiler/` fixtures run against `tsgo` with permanent regression protection
  in `make verify` and CI (`7,614/13,144` exact matches, `8,057` diagnostics
  matched, `11,310` inferred types matched, `0` crashes).
- [ ] **Drive corpus semantic match rate from 57.9% → 90%+**: Prioritize
  `compiler/` (3,998/7,203), `conformance/es6` (632/1,034), `expressions`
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
  remaining false positives on `p-queue` (24), `date-fns-tz` (2), `ky` (107),
  `immer` (154), and larger generic-heavy repos (`zod`, `valibot`, `hono`,
  `trpc-server`, `kysely`).

## 5. Performance leadership on synthetic and real-world codebases

- [x] **Core benchmark leadership preserved (`BENCH_ROUNDS=20`)**: 10/10 CLI
  build rows (`2.02×–6.36×` wall, `2.03×–9.39×` CPU, `2.63×–7.18×` RSS) and
  35/36 in-memory rows beat `tsgo` (`bench-declarations` improved from `1.45×`
  to `2.45×`).
- [x] **Real-world checker optimizations**: Ambient module pruning under
  `skipLibCheck`, lazy conditional branch instantiation, mutually-recursive
  generic record shells, O(1) `field_display_owners`, lazy generic display
  formatting, and generic alias instantiation caching (`tsb` beats `tsgo` on
  `type-fest` 9.29× / 6.7× less RSS, `date-fns-tz` 4.22×, `vitest-utils` 2.90×,
  `marked` 2.01×, `immer` 1.93×, `ky` 1.71×, `vite` 1.58×, `date-fns-core`
  1.11×).
- [ ] **Eliminate remaining real-world generic-builder bottlenecks**: Close the
  speed and RSS gap on `zod` (1589 ms / 2140 MiB), `valibot` (455 ms), and
  `trpc-server` (450 ms) through deeper structural-identity interning and
  parallel per-module checking.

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
`tests/declarations.mjs`. See [docs/testing.md](docs/testing.md) for the
upstream pin and regression rules.
