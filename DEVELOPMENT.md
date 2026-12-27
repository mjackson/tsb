# Developing `tsb`

This guide covers system requirements, local environment setup, repository
structure, and everyday workflows for developing and verifying `tsb`.

## System Requirements

### Supported host platforms

CI and release builds target:

- macOS Apple Silicon (`darwin-arm64`)
- Linux `x86_64` (`linux-x64`)
- Linux `arm64` (`linux-arm64`)

### Required to build and run Blood tests

- **[Blood 0.0.22](https://github.com/anomalyco/blood/releases/tag/v0.0.22)**
  (pinned in [`package.blood`](package.blood)) with its matching `std-store`.
- **C/LLVM compiler & linker:**
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux:** `clang` and `ld.lld` (e.g. `sudo apt-get install clang lld`)
- **Standard POSIX tools:** `make`, `git`, `curl`, `tar`, and `shasum` (or `sha256sum`).

### Required for differential tests, benchmarks, PGO & packaging

The shipped `tsb` binary has no runtime dependencies, but the development test
and benchmark harnesses use:

- **Node.js 24+** — drives test runners (`tests/*.mjs`), packaging
  (`tools/package.mjs`), PGO (`tools/pgo.mjs`), and benchmarks (`bench/*.mjs`).
  Regenerating Unicode identifier tables (`tools/unicode.mjs`) requires a
  Node.js build with Unicode `17.0`.
- **Go 1.27+** — builds thin differential-test and in-memory benchmark adapters
  (`tests/*.go`) against the pinned TypeScript 7.1.2 Go internals. The
  `Makefile` also checks `.cache/go-sdk/go/bin` before `PATH`, and CI sets
  `GOTOOLCHAIN=auto`.
- **`llvm-profdata`** — only needed for profile-guided optimization builds
  (`make build-pgo` or `TSB_PGO=1 make package`). Discovered automatically from
  `PATH`, via `xcrun --find llvm-profdata` on macOS, or via `LLVM_PROFDATA`.
- **Network access on first run** — needed once to fetch the pinned upstream
  TypeScript 7.1.2 bare checkout, npm reference packages (`typescript@7.1.2`,
  `tsrs@7.1.0`), the `bandage` static analyzer, and pinned real-world
  repositories into `.cache/`. Once cached, most workflows run offline.

## Initial Setup

1. **Install Blood 0.0.22** (matching `toolchain` in [`package.blood`](package.blood)):

   ```sh
   curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/v0.0.22/tools/install/install.sh \
     | sh -s -- --version 0.0.22
   export PATH="$HOME/.blood/bin:$PATH"
   blood --version
   ```

   The `Makefile` looks for `.cache/blood` first, then `blood` on `PATH`. You
   can override it on any command with `make BLOOD=/path/to/blood ...`.

2. **Install git hooks and `bandage`:**

   ```sh
   make hooks
   ```

   This builds the `bandage` static analyzer into `.cache/bandage` and sets
   `core.hooksPath` to `.githooks`. The pre-commit hook runs
   `bandage --top 0 --fail-on warn` against the staged index snapshot whenever
   `.blood` files or `bandage.toml` are staged.

3. **Build `tsb`, prepare bundled standard libraries, and run unit tests:**

   ```sh
   make build        # compiles ./tsb
   make libraries    # extracts and indexes all 116 TypeScript 7.1.2 lib.*.d.ts files
   make test         # runs blood check, blood lint, and blood test
   ```

### Local cache (`.cache/`)

All downloaded toolchains, fixtures, and build artifacts live under `.cache/`
(gitignored) so the repository stays clean:

| Path | Contents |
| --- | --- |
| `.cache/typescript.git` | Pinned bare clone of Microsoft TypeScript 7.1.2 (`tests/upstream.mjs`) |
| `.cache/tsb-lib` | Extracted `lib.*.d.ts` files and generated `.tsb-index` acceleration indexes |
| `.cache/oracle`, `.cache/tsrs` | Local npm installs of `typescript@7.1.2` and `tsrs@7.1.0` |
| `.cache/bandage` | Built `bandage` static analyzer binary |
| `.cache/realworld` | Cloned pinned open-source TypeScript repos for `make realworld` |
| `.cache/bench` | Latest benchmark run (`latest.json`) and named baselines (`baselines/`) |
| `.cache/dist` | Standalone release `.tar.gz` archives and `.sha256` checksums |

## Repository Layout

| Path | Purpose |
| --- | --- |
| `package.blood` | Blood package manifest, pinned toolchain version, and declared host capabilities |
| `blood-lint.json` | Blood linter configuration (`lexicon: true`) |
| `src/` | Compiler source (`main.blood`, `driver.blood`, `compiler.blood`, `semantic.blood`, `session.blood`, `binder.blood`, `program.blood`, `checker.blood`, `diagnostics.blood`, `diagnostic_format.blood`, plus `driver/`, `syntax/`, `binder/`, `program/`, `checker/`, `emit/`, `project/`) |
| `tests/` | Differential test runners (`.mjs` + `.go` adapters), regression manifests (`*-pending.json`), fuzzing, and real-world repo manifest |
| `tools/` | Verification (`verify.mjs`), upstream diff radar (`upstream-diff.mjs`), triage (`triage.mjs`), PGO (`pgo.mjs`), packaging (`package.mjs`), real-world runner (`realworld.mjs`), and Unicode table generator (`unicode.mjs`) |
| `bench/` | In-memory (`run.mjs`) and native CLI (`build.mjs`) benchmark harnesses |
| `docs/` | End-user and architecture documentation ([`docs/README.md`](docs/README.md)) |
| `npm/` | Published `tsb` npm package (`package.json`, CLI wrapper `bin/tsb.mjs`, and SHA-256 verified release downloader `bin/install.mjs`) |
| `scripts/` | Release automation (`.changes/` validation, preview, versioning, release PR, and publish) |
| `.changes/` | Pending user-facing release notes consumed by the Release PR workflow |
| `.githooks/` | Pre-commit hook running `bandage` on staged Blood changes |
| `.github/workflows/` | CI verification (`ci.yml`), Release PR (`release-pr.yml`), and release/npm publish (`publish.yml`) workflows |

For a walkthrough of the six-stage compiler pipeline and module responsibilities,
see [How `tsb` Works](docs/06_design.md). Keep host I/O confined to the CLI and
project driver boundary (`src/main.blood`, `src/driver.blood`, `src/driver/` —
`libraries.blood`, `loader.blood`, `selective.blood`, `report.blood` — and
`src/project/`), plus atomic disk publishing (`src/emit/project.blood`) and
opt-in disk module resolution (`src/program/resolution.blood`,
`src/program/path_mappings.blood`). The in-memory compiler core
(`src/compiler.blood`, `src/semantic.blood`, `src/session.blood`,
`src/diagnostics.blood`, `src/diagnostic_format.blood`, `src/syntax/`,
`src/binder.blood`, `src/binder/`, `src/program.blood`, `src/checker.blood`,
`src/checker/`, and in-memory `src/emit/` passes) is pure.

### Code hygiene

Keep new and refactored `.blood` modules under `<1,200` lines (aiming for
300–900 lines), splitting cohesive domains into focused files under
`namespace tsb` rather than growing multi-thousand-line monoliths. Put new unit
and regression tests in dedicated `*_tests.blood` files, and keep `make bandage`
at zero findings.

## Common Workflows

### Fast inner loop

```sh
make test          # blood check + blood lint (0 findings) + blood test
make bandage       # static analysis (--top 0 --fail-on warn)
make build         # compile ./tsb
```

To run a subset of Blood unit tests quickly while iterating:

```sh
blood test -k parser                     # substring filter
blood test --exact -k <full_test_name>   # single exact test
blood test --failed -x                   # re-run only failed tests, stop on first failure
```

Set `BLOOD_NO_VERDICT_CACHE=1` if you want to bypass Blood's cached test
verdicts.

### Building an optimized binary (PGO)

```sh
make build-pgo
```

`tools/pgo.mjs` synthesizes a self-contained, offline TypeScript/TSX/generic/emit
training workload, instruments and profiles `tsb`, merges profiles with
`llvm-profdata`, and builds a FullLTO `-Os` (`--strip-blame`) binary at `./tsb`.
Pass custom flags directly when needed:

```sh
node tools/pgo.mjs --out tsb --lto full --opt s --profile .cache/tsb.profdata
```

### Running differential and verification suites

`tsb` is tested differentially against TypeScript 7.1.2 (`tsgo`). Run focused
targets for the area you are changing:

| Target | What it tests |
| --- | --- |
| `make verify-blood` | Tape property tests × 1,024 seeds + `--release --guard` native tests (override with `VERIFY_SEEDS=64`) |
| `make scanner` | Focused lexical, keyword, and Unicode identifier parity |
| `make corpus` | Front-end parse + bind across all 13,213 upstream fixtures |
| `make diagnostics` | Exact diagnostic codes, spans, ordering, wording, and `relatedInformation` chains |
| `make corpus-semantics` | Full-corpus differential semantic diagnostics and variable types |
| `make emit`, `make declarations`, `make sourcemaps` | JS emit + Node runtime parity, `.d.ts` + `tsgo` consumer checks, source map round-trips |
| `make libraries` | All 116 bundled `lib.*.d.ts` files, `.tsb-index` parity, and full-library checks |
| `make program`, `make project`, `make conformance`, `make oracle` | Multi-file linking, CLI projects, single-file conformance, and `tsc` oracle checks |
| `make ecosystem`, `make fuzz` | Synthetic multi-package projects and adversarial parser/checker fuzzing |
| `make realworld-ci` | Tier 1 pinned open-source repos (`p-queue`, `ky`, `immer`, `marked`) |
| `make realworld` | All 17 packages across 16 pinned open-source GitHub repositories |

#### Inspecting mismatches and updating regression manifests

Large differential suites track remaining known gaps in checked-in ledgers
(`tests/corpus-pending.json`, `tests/corpus-semantics-pending.json`,
`tests/emit-pending.json`, `tests/declarations-pending.json`, and
`tests/realworld-pending.json`). Any regression of a previously passing case
fails the suite.

Use `--details` to inspect individual mismatches and `--record` after fixing
cases to lock in new passes (recording refuses to drop existing passes):

```sh
node tests/corpus-semantics.mjs --details
node tests/corpus-semantics.mjs --record
```

See [Verification & Compatibility](docs/10_testing.md) for detailed coverage
and manifest formats.

### Full pre-PR verification

CI (`.github/workflows/ci.yml`) runs the full verification matrix on
`linux-x64`, `linux-arm64`, and `darwin-arm64`. To match CI locally before
landing changes:

```sh
make bandage
make verify
make realworld-ci
```

### Benchmarking performance changes

Always save a named baseline before making optimization changes and compare
against it afterward:

```sh
make bench SAVE=before                     # in-memory phase benchmark vs tsgo
# ... make changes ...
make bench COMPARE=before SAVE=after       # compare against baseline
```

For end-to-end CLI benchmarks across `tsb`, `tsgo`, `tsrs`, and `tsrs-fast`:

```sh
make bench-check BENCH_FILTER=app-128 BENCH_ROUNDS=10
make bench-build
make bench-declarations
make bench-solution
make bench-repeat
make bench-all BENCH_ROUNDS=10
make verify-bench                          # fast smoke check
```

To time specific real-world repositories:

```sh
node tools/realworld.mjs --bin ./tsb --install --rounds 5 --repo ky,immer --markdown
```

See [bench/README.md](bench/README.md) for harness details and equivalence
guarantees.

### Packaging and releases

Build and smoke-test a reproducible standalone archive in `.cache/dist`:

```sh
make package                        # ThinLTO -O3 archive + .sha256
TSB_PGO=1 make package              # PGO-optimized release archive
TSB_PGO_PROFILE=p.profdata make package
```

`tools/package.mjs` compiles from a clean isolated Blood store, bundles all 116
TypeScript 7.1.2 `lib.*.d.ts` files and `.tsb-index` files, normalizes tar
metadata for byte-for-byte reproducibility, and runs an isolated relocation
smoke test.

Pushes to `main` with pending `.changes/` files trigger
`.github/workflows/release-pr.yml` to open or update the automated Release PR.
Merging the Release PR triggers `.github/workflows/publish.yml`, which builds
PGO release archives for all three platforms, verifies byte-for-byte
reproducibility, generates `SHA256SUMS.txt` and a CycloneDX SBOM, attaches
SLSA build provenance attestations, publishes the GitHub Release, and publishes
`tsb` to npm.

### Maintenance tasks

- **Regenerate Unicode identifier tables (`src/syntax/unicode.blood`):**
  ```sh
  node tools/unicode.mjs
  ```
- **Update the pinned TypeScript reference version:** Use
  [`tools/upstream-diff.mjs`](tools/upstream-diff.mjs) to inspect and test the
  upstream delta before bumping the pin:
  1. Fetch the target upstream tag into `.cache/typescript.git` and generate
     the delta report (pass `--fetch` to fetch missing tags automatically, or
     `--no-check` to inspect subsystem & fixture summaries before building
     reference adapters):
     ```sh
     node tools/upstream-diff.mjs v7.1.2 v7.2.0 --fetch
     node tools/upstream-diff.mjs v7.1.2 v7.2.0 --json > .cache/upstream-diff.json
     ```
     Use `--limit <n>` to iterate on a small slice of new/modified fixtures
     first.
  2. Review the `tsc/internal/{scanner,parser,binder,checker,transformers}`
     subsystem summary and port behavioral changes into `src/` along with
     dedicated `*_tests.blood` unit tests.
  3. Update `version` and `revision` in
     [`tests/upstream.mjs`](tests/upstream.mjs) and the matching
     `typescript@<version>` pin in [`Makefile`](Makefile) (`oracle-bin`).
  4. Re-extract bundled libraries (`make libraries`), run `make verify`, and
     record any monotonic ledger updates (`--record`) in a dedicated commit on
     `main`.
- **Update the Blood toolchain version:** Update `toolchain` in
  [`package.blood`](package.blood). CI and release workflows read the version
  directly from `package.blood`.

## Troubleshooting

- **`blood` not found:** Ensure `$HOME/.blood/bin` is on `PATH`, place the
  binary at `.cache/blood`, or pass `BLOOD=/path/to/blood` to `make`.
- **`pre-commit: bandage not found`:** Run `make hooks` (or `make bandage-bin`)
  to build `.cache/bandage`.
- **`llvm-profdata` not found during `make build-pgo`:** On macOS, install
  Xcode Command Line Tools (`xcode-select --install`); on Linux, install the
  `llvm` package or pass `LLVM_PROFDATA=/path/to/llvm-profdata`.
- **Stale bundled libraries or caches:** Remove `.cache/tsb-lib` and re-run
  `make libraries` to re-extract and re-index all 116 standard library files.
