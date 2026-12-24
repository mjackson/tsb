# Chapter 6: Roadmap & Status

`tsb` compiles TypeScript projects to JavaScript, declaration files, and source
maps entirely in Blood, targeting compatibility with [Microsoft TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7)
(`tsgo`).

## Delivered capabilities

Gated by `make verify` across `linux-x64`, `linux-arm64`, and `darwin-arm64`:

- **Front end & libraries:** SIMD scanner, full TS/TSX/JSDoc parser, binder,
  all 116 bundled TypeScript 7.1.2 standard libraries with pre-indexed
  `skipLibCheck` loading, parallel library preloading, and full-library checks.
- **Type checker:** Control-flow narrowing, generics with cached instantiation,
  lazy generic record shells, mapped/conditional/template literal types,
  classes, namespaces, enums, async/generators, JSDoc/JS and JSX checking,
  strict flags, `@ts-ignore`/`@ts-expect-error`, `using`/`await using`, Stage 3
  decorators, and `TS2589`/`TS2590` recursion guards.
- **Emit & projects:** ESM/CommonJS/JSX/ES2015–ES2021 downlevel emit, source
  maps, `.d.ts` + declaration maps (`isolatedDeclarations`, `stripInternal`),
  `tsconfig.json` & `package.json` resolution, selective `tsb-build-3`
  incremental builds, parallel `-b` solution builds, native OS watch mode, and
  reproducible standalone release packages.

## Verification coverage

| Area | Passing | Remaining | Measured |
| --- | ---: | ---: | --- |
| Blood unit, property & guarded native | 393/393 | 0 | 14 Tape properties × 1,024 seeds, 379 guarded release tests, 0 lint / 0 bandage findings |
| Scanner, parser, JSX parser, binder | 2,450/2,450 | 0 | Focused lexical, syntax, TSX, and local symbol suites |
| Full corpus front end (`make corpus`) | 12,486/13,213 | 714 fixtures | Parse + bind across 17,469 virtual files (`16,673` matched both; 0 failures) |
| Type checker (`make checker`) | 696/845 | 149 configs | `conformance/types` diagnostics + named-variable types (0 incomplete) |
| Semantic suites (`make semantics`) | 1,068/1,156 | 88 configs | `classes`, `controlFlow`, `interfaces` (69/69), `enums` (14/14), `internalModules` (77/77), `async` (185/185), `generators` (18/18); `referenceOnly` = 0 |
| Exact diagnostic parity (`make diagnostics`) | 21/21 | 0 | Error codes, spans, ordering, message wording, and `relatedInformation` vs. `tsgo` |
| Full corpus semantics (`make corpus-semantics`) | 7,628/13,144 | 5,516 fixtures | All 13,213 upstream fixtures (`8,072` diags matched, `11,311` types matched, `0` crashes) |
| JS emit differential (`make emit`) | 341/341 + 8/8 runtime | 54 incomplete | 395 upstream emit fixtures (`48` exact, `149` normalized, `0` crashes) + 8 Node runtime programs |
| Declaration emit (`make declarations`) | 193 checked, 191/193 maps | 30 incomplete | 227 upstream `@declaration` fixtures (`114/136` `tsgo` consumer accepted, `0` crashes) |
| Source maps (`make sourcemaps`) | 4/4 | 0 | Multi-file ESM, CJS, JSX, and ES2015 downlevel round-trip + Node stack traces |
| Multi-file program & CLI tests | 157/157 | 0 | 80 `tests/program.mjs` + 77 `tests/project.mjs` |
| Ecosystem & fuzz suites | 11/11 | 0 | 5 synthetic projects + 6 adversarial fuzz checks |
| Pinned real-world repos (`make realworld`) | 17/17 packages | diagnostic parity | Unmodified `tsconfig`, `TS2322` fault injection, emit, `.d.ts` checks, upstream tests (`ky` 1,558/1,558 `ava`, `p-queue` 185/186 Node, `immer`) |

## Benchmark baseline (`BENCH_ROUNDS=20`, Apple M5 Pro)

`tsb` is faster than `tsgo` 7.1.2 on **100% of measured workloads**: **36/36**
in-memory rows (`1.23×` on `10k-updates scan` up to `70.52×` on `chain-256
project`, `9.18×` on `es5-128 linked`, `3.65×` on `dom-members linked`),
**24/24** CLI rows across wall time, CPU time, and peak RSS, and **17/17**
real-world open-source repositories.

| CLI benchmark (`BENCH_ROUNDS=20`) | 8 modules | 128 modules | 512 modules | 512-mod RSS (`tsb` / `tsgo`) |
| --- | ---: | ---: | ---: | ---: |
| Type-check (`make bench-check`) | 5.56× (5.78× CPU) | 3.93× (2.89× CPU) | 4.11× (2.63× CPU) | 32.0 / 62.8 MiB (1.96×) |
| Fresh build (`make bench-build`) | 4.22× (5.40× CPU) | 2.31× (3.46× CPU) | 2.18× (3.79× CPU) | 33.1 / 89.7 MiB (2.71×) |
| Unchanged (`make bench-repeat`) | 9.45× (16.96× CPU) | 9.48× (19.85× CPU) | 8.34× (14.93× CPU) | 7.4 / 75.5 MiB (10.24×) |
| Single-file edit (`make bench-repeat`) | 4.61× (5.42× CPU) | 4.55× (7.30× CPU) | 4.61× (9.61× CPU) | 15.3 / 76.4 MiB (5.00×) |

Additional CLI workloads:
- **Declarations:** `upstream-ts` **3.25×** (`6.62` vs. `21.52 ms`, 3.13× RSS); `type-heavy-dts` **2.04×** (`15.79` vs. `32.17 ms`, 2.26× RSS).
- **Large & specialized:** `large-2048` check **1.19×** (`38.16` vs. `45.43 ms`) and fresh build **1.57×** (`184.86` vs. `290.01 ms`); `type-heavy` **2.27×**; `tsx-app` **1.94×** check / **1.71×** fresh; `app-128-unindexed` **1.63×**.
- **16-package monorepo (`-b`):** `monorepo-cold` **1.80×** (`36.92` vs. `66.48 ms`), `monorepo-unchanged` **1.85×** (`4.91` vs. `9.08 ms`), `monorepo-edit` **2.76×** (`8.73` vs. `24.09 ms`).

### Pinned real-world repository scoreboard (`tools/realworld.mjs --rounds 5`, Apple M5 Pro)

17 packages across 16 pinned open-source repositories in
[tests/realworld-repos.json](tests/realworld-repos.json) (warm median of 5
cold-check rounds, `tsb` vs. `tsgo` 7.1.2, 0 crashes, 17/17 injected `TS2322`
fault checks passing, 17/17 faster than `tsgo`):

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

## Active milestones

1. **Close focused upstream suite gaps:** Burn down the remaining 149
   `checker.mjs` configs, 88 `semantics.mjs` configs, and 714 `corpus.mjs`
   front-end fixtures.
2. **Drive full-corpus semantic match rate from 58.0% to 90%+:** Prioritize
   `compiler/` (4,008/7,203), `conformance/es6` (634/1,034), `expressions`
   (149/375), `jsdoc` (101/355), `salsa` (46/197), and `jsx` (63/210).
3. **Eliminate false positives on real-world repositories:** Close diagnostic
   discrepancies across Tier 1–3 repos, starting with `date-fns-tz` (2),
   `p-queue` (22), `ky` (103), `immer` (151), and generic-heavy builders
   (`zod`, `valibot`, `hono`, `trpc-server`, `kysely`).
4. **Lower peak RSS on heavy generic-builder repos:** Reduce peak memory on
   `zod` (1,325 MiB) and `valibot` (672 MiB) via deeper structural-identity
   interning.

See [Chapter 4: Verification & Compatibility](docs/testing.md) and
[Chapter 5: Benchmarks](bench/README.md) for commands to reproduce these
measurements.

---

← Previous: [Chapter 5: Benchmarks](bench/README.md) · [Table of Contents](README.md#table-of-contents) · Appendix: [Third-Party Notices](THIRD-PARTY-NOTICES.md)
