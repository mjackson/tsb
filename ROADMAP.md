# tsb Roadmap

`tsb` is a native TypeScript 7.1.2 (`tsgo`) compiler and embeddable JS/TS
toolchain written in [Blood](https://github.com/anomalyco/blood). It already
ships a complete front end, type checker, JS/JSX/CJS/downlevel/declaration
emitter, Source Map v3 generator, incremental & `-b` solution builder, native
watch mode, and pure in-memory Blood APIs (see
[docs/09_api_stability.md](docs/09_api_stability.md) and
[docs/06_design.md](docs/06_design.md)).

This roadmap tracks **uncompleted, high-value user-facing features** and
remaining compatibility/memory goals so contributors and coding agents can pick
up any item directly.

---

## Agent implementation guide

Before implementing an item from this roadmap:

1. **Follow [AGENTS.md](AGENTS.md):** keep library APIs pure (`no needs { ... }`
   effects) whenever possible, add unit tests (`src/*_tests.blood`), update
   [docs/09_api_stability.md](docs/09_api_stability.md) for any public Blood API
   additions (and [docs/08_reference.md](docs/08_reference.md) for CLI flags),
   and add a release note under `.changes/` (see
   [.agents/skills/make-changes/SKILL.md](.agents/skills/make-changes/SKILL.md)).
   Never include AI/agent attribution in commits, PRs, or `.changes/` entries.
2. **Static analysis (`make bandage`):** `tsb` is a dual CLI + library package.
   If a new `pub` library function or struct is only reached from unit tests and
   not `src/main.blood`, annotate the line immediately above `pub` with:
   `// bandage-ignore-next-line test-only-definition -- public Blood API`
   (or reuse the function internally when natural to avoid duplication).
3. **Verify before finishing:**
   - Fast loop: `make test && make bandage && make changes-validate && make changes-preview`
   - Full CI gate: `make verify` (plus `make realworld` for checker/emit changes)

---

## Track 1: OXC-class JS/TS tooling for Blood & CLI users

Items are ordered by user-facing impact and how cleanly each builds on existing
`tsb` internals.

### 1. Typed AST accessors, visitor & span lookup
- [x] **Goal:** Make walking and inspecting `Node` trees ergonomic without
  memorizing child indices (`n.children[0]` vs `name_index(n)`).
- **User-facing API:**
  - Typed query helpers over `Node` (e.g. `node_name`, `node_modifiers`,
    `has_modifier`, `function_params`, `function_body`, `call_callee`,
    `call_arguments`, `import_specifier`, `export_specifier`, `class_members`,
    `is_exported`, `is_type_node`).
  - Reusable traversal helpers: pre/post-order walker (`walk_ast`) with an
    ancestor/parent stack, and `node_at_offset(root, offset)` /
    `ancestors_at_offset(root, offset)` for LSP hover/definition/linting.
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/binder/names.blood](src/binder/names.blood) (`name_index`, `has_child`,
  `module_specifier`, `is_modifier`), [src/api_tests.blood](src/api_tests.blood).
- **Done when:** All helpers are pure, documented in
  [docs/09_api_stability.md](docs/09_api_stability.md), covered by unit tests,
  and pass `make test && make bandage`.

### 2. Diagnostic pretty-printer & structured output (`json` / `sarif`)
- [x] **Goal:** Give Blood embedders a reusable diagnostic renderer and give CLI
  users machine-readable error output for CI/editors.
- **User-facing API & CLI:**
  - Pure Blood API: `FormatDiagnosticOptions` (color, context lines, path) and
    `format_diagnostic` / `format_diagnostics` rendering source snippets,
    1-based UTF-16 line/column headers, caret underlines, and `related` chains,
    plus `diagnostics_to_json` / `diagnostics_to_sarif`.
  - CLI: `--format pretty|compact|json|sarif` (or `--diagnosticsFormat`).
- **Starting points:** [src/diagnostics.blood](src/diagnostics.blood) (`LineIndex`,
  `position_at`, `Diagnostic`, `RelatedInformation`),
  [src/driver/report.blood](src/driver/report.blood) (`print_errors`).
- **Done when:** CLI error printing reuses the public formatter where
  applicable, JSON/SARIF schemas are tested on multi-file diagnostics with
  `related` chains, and `make test && make bandage && make diagnostics` pass.

### 3. Scope-safe identifier mangler & JS minifier
- [x] **Goal:** Provide fast production JS size reduction both as a Blood API
  and via CLI (`--minify`), leveraging `tsb`'s existing scope/symbol tables.
- **Phase A — Mangler (`mangle`):**
  - Compute frequency-ranked short identifier names per lexical scope from
    `Bindings` (`scopes`, `symbols`, `references`, `semantic_resolve_reference`),
    skipping reserved words (`is_reserved_word`), exports, property keys,
    unresolved globals, and scopes tainted by direct `eval` or `with`.
  - Apply renames via `apply_source_edits` with optional Source Map v3 output.
- **Phase B — Minifier (`minify` / `--minify`):**
  - Strip whitespace and non-license comments, fold constant expressions
    (`1 + 2`, `!0`, `typeof "a"`), eliminate dead branches (`if (false)` /
    unreachable statements after `return`/`throw`), and optionally run mangling.
- **Starting points:** [src/binder/symbols.blood](src/binder/symbols.blood),
  [src/binder.blood](src/binder.blood),
  [src/emit/source_map.blood](src/emit/source_map.blood) (`SourceEdit`,
  `apply_source_edits`), [src/syntax/names.blood](src/syntax/names.blood).
- **Done when:** Mangled and minified outputs preserve runtime semantics on the
  existing Node execution parity suite (`make emit`), produce valid source maps,
  and include property tests verifying no symbol shadowing or identifier
  collisions.

### 4. JS/TS AST codegen / printer
- [x] **Goal:** Print constructed or mutated `Node` trees directly to JS/TS
  (independent of original source byte offsets), unlocking AST-level
  transforms, bundling, and full minification.
- **User-facing API:**
  - `CodegenOptions` (`compact: bool`, `indent: str`, `single_quote: bool`,
    `source_map: bool`, `preserve_comments: bool`) and
    `print_ast(source: str, root: Node, options: CodegenOptions) -> JavaScript`.
  - Emit Source Map v3 VLQ mappings via `MappingWriter` for nodes that carry
    valid original spans.
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/syntax/operators.blood](src/syntax/operators.blood),
  [src/emit/source_map.blood](src/emit/source_map.blood).
- **Done when:** Round-trip tests (`parse` → `print_ast` → `parse`) match AST
  structure across JS/TS/JSX syntax categories, handle operator precedence and
  ASI hazards (`return\n`, regex vs division, leading `{` / `function` in
  expression statements), and pass `make test && make bandage`.

### 5. Type-aware linter engine (`tsb lint` & Blood API)
- [ ] **Goal:** Leverage `tsb`'s native TypeScript 7.1.2 type checker to deliver
  fast **type-aware linting** in a single binary and Blood API without needing
  external type-checker IPC.
- **User-facing API & CLI:**
  - Pure Blood API: `LintOptions`, `LintRule`, `LintDiagnostic` (with optional
    `fixes: Vec<SourceEdit>`), `lint_program(mut program, sem, options)`, and
    `apply_lint_fixes(source, diagnostics)` built on `apply_source_edits`.
  - Suppression comment support (`// tsb-disable-next-line <rule>`).
  - Starter set of high-signal rules combining syntax, binder, and type-checker
    queries: `no-floating-promises`, `await-thenable`, `no-unnecessary-condition`,
    `no-unsafe-return`, `eqeqeq`, `no-debugger`, `no-unused-vars`, and
    `prefer-const`.
  - CLI subcommand: `tsb lint [--fix] [--format ...]`.
- **Starting points:** [src/semantic.blood](src/semantic.blood)
  (`check_program_semantic`, `semantic_type_at`, `semantic_is_assignable`,
  `semantic_field_of`, `semantic_scope_locals`),
  [src/checker/directives.blood](src/checker/directives.blood),
  [src/emit/source_map.blood](src/emit/source_map.blood).
- **Done when:** Each rule has positive, negative, suppression, and autofix
  unit tests, runs purely in memory via Blood API and end-to-end via `tsb lint`,
  and passes `make test && make bandage`.

### 6. Code formatter (`tsb fmt` & Blood API)
- [ ] **Goal:** Provide a fast, deterministic, Prettier-style formatter for
  JS/TS/JSX/TSX that preserves comments and directives.
- **User-facing API & CLI:**
  - Pure Blood API: `FormatOptions` (`print_width`, `tab_width`, `use_tabs`,
    `semi`, `single_quote`, `trailing_comma`), `format_source(source, options)`.
  - CLI subcommand: `tsb fmt [--check] [--write]`.
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/syntax/scanner.blood](src/syntax/scanner.blood) (`Parsed.comments`),
  Wadler-Lindig Doc IR in a new `src/format/` module.
- **Done when:** Formatting is idempotent (`format(format(x)) == format(x)`),
  preserves comments and AST semantics (`parse` equivalence), and passes
  property tests plus `make test && make bandage`.

### 7. Standalone filesystem resolver & `tsconfig` loader
- [x] **Goal:** Expose `tsb`'s cached disk module resolver and `extends`-aware
  `tsconfig.json` loader as standalone Blood APIs (currently only in-memory
  `resolve_module` and single-file `parse_tsconfig` are public).
- **User-facing API:**
  - `FsResolver` wrapping `ProbeCache`, `resolve_bare_request`, and symlink
    deduplication (`new_fs_resolver`, `fs_resolve_module`, `fs_clear_cache`)
    with explicit `needs { std.sys.Fs }`.
  - `load_tsconfig(path: str) -> ParsedTsConfig needs { std.sys.Fs } fails { std.sys.IoError }`
    resolving full `extends` chains (including npm package presets and
    `${configDir}`) plus `discover_project_files(config)` wrapping
    `project_roots`.
- **Starting points:** [src/program/resolution.blood](src/program/resolution.blood),
  [src/project/config.blood](src/project/config.blood) (`read_config`,
  `config_extends`), [src/project/discovery.blood](src/project/discovery.blood).
- **Done when:** Unit/integration tests cover `node_modules` `exports`,
  symlinks, `paths`, and multi-level `extends`, and pure APIs remain unaffected.

### 8. Source map decoding & remapping
- [x] **Goal:** Allow Blood build tools and bundlers to consume, inspect, and
  compose Source Map v3 files across multi-stage pipelines (e.g. transpile →
  minify → bundle).
- **User-facing API:**
  - `DecodedSourceMap`, `SourceMapSegment`, `decode_source_map(json: str)`,
    `lookup_original_position(map, gen_line, gen_column)`, and
    `remap_source_maps(outer, inner)`.
- **Starting points:** [src/emit/source_map.blood](src/emit/source_map.blood),
  existing independent VLQ decoder in `src/emit/emit_tests.blood` /
  `tests/sourcemaps.mjs`.
- **Done when:** Round-trip property tests (`encode` → `decode` → `lookup`) and
  chained-transform remapping tests pass `make test && make bandage`.

### 9. Broader JS downlevel & bundler transforms
- [ ] **Goal:** Expand `EmitOptions` / `DownlevelOptions` for older JS targets
  and bundler workflows.
- **User-facing API:**
  - Target lowers for optional chaining (`?.`), nullish coalescing (`??`),
    logical assignment (`??=`, `&&=`, `||=`), object rest/spread (`{ ...a }`),
    and exponentiation (`**`).
  - Compile-time `define: Map<str, str>` constant substitution (e.g.
    `process.env.NODE_ENV` → `"production"`).
- **Starting points:** [src/emit/downlevel.blood](src/emit/downlevel.blood),
  [src/emit/transform.blood](src/emit/transform.blood),
  [src/emit/modern.blood](src/emit/modern.blood).
- **Done when:** Lowered outputs execute identically to native JS in Node
  runtime parity tests (`make emit`) and preserve source map accuracy.

### 10. Pure core library vs. CLI package split
- [ ] **Goal:** Allow Blood libraries to embed `tsb` for pure in-memory
  parsing, checking, transpiling, linting, or formatting **without** declaring
  host `caps: [.Fs, .Env, .Stdio, .Clock, .Process, .Scheduler]` in their
  `package.blood`.
- **Scope:** Evaluate Blood workspace/multi-package layout to separate a
  capability-free `tsb_core` (or library package) from the `tsb` CLI package
  (`src/main.blood`, `src/driver.blood`, `src/driver/`, `src/project/`).
- **Starting points:** [package.blood](package.blood),
  [docs/09_api_stability.md](docs/09_api_stability.md).
- **Done when:** A pure downstream Blood package can depend on the core package
  with `caps: []`, and `make build`, `make verify`, and `make package` all pass.

---

## Track 2: TypeScript 7.1.2 compatibility & memory footprint

Ongoing conformance and scaling goals (all gated by regression-protected
differential suites against `tsgo` 7.1.2):

- [ ] **Close real-world diagnostic parity to 0 discrepancies (`make realworld`):**
  Eliminate remaining false positives across the 17 pinned open-source repos in
  [tests/realworld-repos.json](tests/realworld-repos.json) (prioritizing Tier 1
  repos like `date-fns-tz`, `p-queue`, `ky`, `immer`, `marked`, `hono`,
  `zustand`, then generic-heavy Tier 1–2 repos `valibot`, `zod`, `kysely`,
  `trpc-server`, `type-fest`).
  *(Progress: 4/17 repos at parity — `p-queue`, `ky`, `immer`, `date-fns-tz`; `marked` down to 14, `vitest-utils` 140, `hono` 213, `date-fns-core` 249, `type-fest` 20,256.)*
- [ ] **Drive full corpus semantic parity from ~58% → 90%+ (`make corpus-semantics`):**
  Burn down remaining pending fixtures in `compiler/`, `conformance/es6`,
  `expressions`, `jsdoc`, `salsa`, and `jsx`, plus remaining `make checker`,
  `make semantics`, and `make corpus` gaps.
  *(Progress: `corpus-semantics` 9,085/13,997 matched, 5,173 pending; `corpus` 409 pending.)*
- [ ] **Close remaining JS & `.d.ts` emit edge cases (`make emit`, `make declarations`):**
  Eliminate remaining incomplete emit fixtures and drive `tsgo` `.d.ts`
  consumer acceptance to 100%.
  *(Progress: `emit` 497 pending; `declarations` 568 pending.)*
- [ ] **Reduce peak RSS on heavy generic-builder repos:**
  Lower peak memory on `zod` and `valibot` via deeper structural-identity
  interning in [src/checker/model.blood](src/checker/model.blood).

---

## Track 3: Whole-program bundler & type-directed optimizer

Leverage `tsb`'s unified single-binary architecture — full TypeScript 7.1.2
type checker, module linker, AST codegen, mangler, minifier, and Source Map v3
remapper in one memory space — to deliver single-pass type-checked bundling and
sound, zero-annotation type-directed JavaScript optimizations. All public Blood
APIs remain general-purpose and 100% pure Blood (with opt-in
`needs { std.sys.Fs }` wrappers for disk projects).

### 1. Core whole-program bundler (`tsb bundle` & Blood API)
- [ ] **Goal:** Ship a fast, single-pass type-checked bundler supporting ESM,
  CJS, and IIFE outputs, scope-hoisted tree-shaking, minification, and remapped
  source maps without running separate `tsc` + bundler passes.
- **User-facing API & CLI:**
  - CLI subcommand: `tsb bundle <entries...>` with type-checking **on by
    default** (`--no-check` escape hatch) and automatic `tsconfig.json`
    discovery (`paths`, `jsx`, `target`, strictness; overridable via
    `--tsconfig <path>` / `--no-tsconfig`).
  - Output formats & targets: `--format esm|cjs|iife` (`esm` default),
    `--outfile` / `--outdir`, `--platform browser|node|neutral`, and custom
    `package.json` `exports` `--conditions` (e.g. `worker`).
  - Dual-edge resolution & externals: maintain separate type-resolution edges
    (`.d.ts` / `@types/*` for checking) and runtime-resolution edges
    (`exports`/`imports` runtime conditions, legacy `module`/`main`/`browser`,
    CJS `require()`, and dynamic `import()`). Bundle all reachable modules
    (including `node_modules`) by default, with `--external <pkg/glob>` and
    `--packages=external`.
  - Loaders: JS/TS/JSX/TSX, JSON, and raw text/binary loaders (CSS and HTML
    bundling are out of scope).
  - Linking & tree-shaking: scope-hoisted ESM statement/export tree-shaking
    honoring `package.json` `"sideEffects"` and `/* @__PURE__ */` annotations,
    with CommonJS modules wrapped safely in `__commonJS` thunks.
  - Transforms, maps & metadata: `--define K=V`, `--drop debugger|console`,
    `--minify`, `--sourcemap[=linked|inline|external]` with multi-stage Source
    Map v3 remapping, `--banner` / `--footer`, and `--metafile <path>`
    (esbuild-compatible JSON input/output graph).
  - Blood API: pure in-memory `BundleOptions`, `BundleGraph`, `BundleOutput`,
    and `bundle_program`, plus `needs { std.sys.Fs }` `bundle_project`.
- **Starting points:** [src/program.blood](src/program.blood),
  [src/program/resolution.blood](src/program/resolution.blood),
  [src/project/config.blood](src/project/config.blood),
  [src/emit/codegen.blood](src/emit/codegen.blood),
  [src/emit/minify.blood](src/emit/minify.blood),
  [src/emit/source_map_decode.blood](src/emit/source_map_decode.blood),
  [src/main.blood](src/main.blood).
- **Done when:** Bundled ESM/CJS/IIFE outputs pass Node runtime execution
  parity tests across relative imports, `node_modules` (`exports`/CJS/ESM
  interop), circular imports, JSON/raw loaders, `sideEffects`/`@__PURE__`
  shaking, and multi-stage source maps; `--metafile` validates against schema;
  and `make test && make bandage` pass.

### 2. Code splitting, bundled `.d.ts` & incremental watch mode
- [ ] **Goal:** Turn `tsb bundle` into a complete application and zero-dep
  library bundler with chunk splitting, bundled declarations, and fast watch
  rebuilds.
- **User-facing API & CLI:**
  - Code splitting (`--splitting`): multi-entry shared chunk extraction and
    dynamic `import()` chunking with content-hashed filenames, rewritten chunk
    imports, and **cross-chunk code & method motion** (pushing functions and
    prototype methods down into the exact lazy chunk that uses them rather than
    bloating entry chunks).
  - Bundled declaration emit (`--dts`): generate single or chunked `.d.ts`
    bundles alongside JS outputs for library authors.
  - Watch mode (`tsb bundle -w`): incremental rebundling reusing `tsb`'s native
    OS file watcher and cached parsed/checked module state.
- **Starting points:** [src/emit/declarations.blood](src/emit/declarations.blood),
  [src/project/watch.blood](src/project/watch.blood),
  [src/project/incremental.blood](src/project/incremental.blood).
- **Done when:** Multi-entry and dynamic-`import()` split chunks execute
  identically under Node (including Rollup `test/chunking-form` fixtures),
  emitted `--dts` bundles pass `tsgo` consumer checks, watch edits rebuild
  incrementally without stale chunks, and `make test && make bandage` pass.

### 3. Type-directed whole-program optimizations (`--optimize` & `analyze_program`)
- [ ] **Goal:** Use `tsb`'s live TypeScript 7.1.2 type arena and whole-program
  symbol graph to deliver Closure-class JS size and runtime wins with zero
  custom annotations and conservative soundness by default.
- **User-facing API & CLI:**
  - Pure public Blood API (`analyze_program(program, sem)`): whole-program
    fixpoint analysis computing conservative escape states (`NoEscape` /
    `MayEscape`), closed-world object and class shapes, closure capture
    tables, function/constructor purity, and devirtualizable call targets.
  - CLI: opt-in `--optimize` flag (distinct from syntax-only `--minify`) plus
    `--optimize-report` explaining which shapes and symbols were proven closed
    vs. kept open and why.
  - Conservative soundness lattice: automatically taint shapes as *open* when
    they cross `any`/`unknown`, unsafe type assertions, dynamic `obj[k]`
    indexing, reflection (`Object.keys`, `JSON.stringify`, `in`, `delete`,
    `Proxy`), `eval`/`with`, external library boundaries, or public entry-point
    exports.
  - Type-directed optimization passes (intentionally skipping gzip-hostile
    legacy Closure passes like `AliasStrings` and unsound global renaming):
    - **Property disambiguation & ambiguation:** separate identically named
      properties on unrelated closed types so unused ones shake independently,
      then type-color disjoint closed shapes to reuse the same 1-char property
      names (`.a`, `.b`, …) across the bundle.
    - **Automatic purity & side-effect inference:** whole-program call-graph
      fixpoint proving which functions and constructors have no observable side
      effects, unlocking dead-call and unused-allocation elimination without
      manual `/* @__PURE__ */` annotations.
    - **Scalar replacement (object-literal flattening):** replace non-escaping
      local object literals (`const opts = { a, b }`) with plain local
      variables, eliminating heap allocations.
    - **Namespace & static object collapsing:** flatten closed static objects,
      `as const` config trees, static class fields, and `import * as ns`
      namespace objects into top-level variables (`ns.math.clamp` → flat
      mangled identifier).
    - **Dead-branch, dead-member, write-only & signature pruning:** prune
      unreachable narrowed union branches, unused class methods, read-never
      (write-only) closed properties, unused parameters/return values, and
      constant-argument parameters on internal functions.
    - **Devirtualization, inlining & literal propagation:** devirtualize
      monomorphic method calls, inline trivial getters/helpers, and propagate
      cross-module literal/`as const` constants.
- **Starting points:** [src/semantic.blood](src/semantic.blood),
  [src/checker/flow.blood](src/checker/flow.blood),
  [src/binder/symbols.blood](src/binder/symbols.blood),
  [src/emit/mangle.blood](src/emit/mangle.blood),
  [src/emit/minify.blood](src/emit/minify.blood).
- **Done when:** All four verification layers below pass with zero runtime
  divergences and zero regressions, `--optimize-report` accurately explains
  closed/open classifications, and `make test && make bandage` pass.

### Verification & benchmark suites for Track 3
Agents implementing Track 3 verify both **soundness** (identical runtime
behavior) and **effectiveness** (optimizations actually firing) using four
automated layers mirroring `tsb`'s existing regression-locked corpus workflow:

1. **Upstream bundler conformance corpora (`make bundle-corpus`):**
   - Pin and run **Rollup's `test/function` and `test/chunking-form`** suites
     (`rollup/rollup` — inline Node `assert` execution across circular imports,
     live bindings, TDZ, re-exports, `sideEffects`, `@__PURE__`, and chunks)
     plus **esbuild's bundler scenarios** (`evanw/esbuild`
     `internal/bundler_tests/` — CJS/ESM interop, `exports`/`imports`,
     `__commonJS`, `--define`, `--external`, loaders) tracked via a monotonic
     `tests/bundle-pending.json` ledger (zero regressions allowed).
2. **3-way Node runtime equivalence oracle (`make bundle-parity`):**
   - Execute runnable fixtures from [tests/emit.mjs](tests/emit.mjs) and the
     17 pinned open-source repos in
     [tests/realworld-repos.json](tests/realworld-repos.json) (running each
     library's upstream test suite — e.g. `p-queue`, `ky`, `immer`, `marked`,
     `hono`, `zustand`, `valibot`, `zod`) across three modes and assert
     identical stdout, return values, and thrown error types:
     1. Unbundled baseline (`tsgo` / Node)
     2. Standard bundle (`tsb bundle --minify`)
     3. Type-optimized bundle (`tsb bundle --minify --optimize`)
3. **Ported Closure Compiler pass suites (positive + adversarial tests):**
   - Unit/integration fixtures modeled on `google/closure-compiler`'s pass
     suites (`DisambiguatePropertiesTest`, `AmbiguatePropertiesTest`,
     `InlineObjectLiteralsTest` including aliasing/self-reference escape edge
     cases, `CollapsePropertiesTest`, `PureFunctionIdentifierTest`,
     `OptimizeParametersTest`, `OptimizeReturnsTest`, and
     `CrossChunkCodeMotionTest`), asserting both **effectiveness** (dead names
     absent, disjoint closed properties sharing 1-char names, `--optimize-report`
     reporting `Closed`) and **soundness** (`any`, `JSON.stringify`,
     `Object.keys`, `in`, `delete`, `Proxy`, dynamic `obj[k]`, `eval`, and
     exports forcing `Open`).
4. **Differential fuzzing & size/speed benchmark gate (`make bench-bundle`):**
   - Extend [tests/fuzz.mjs](tests/fuzz.mjs) with a differential optimizer
     fuzzer generating typed TS programs mixing closed classes, object
     literals, unions, closures, `any` casts, and reflection, asserting
     `node(unoptimized) === node(tsb bundle --optimize)` across thousands of
     seeds.
   - Add a head-to-head benchmark comparing `tsb bundle --minify --optimize`
     raw/gzipped bytes and wall time against `esbuild` and `rolldown` on real
     apps (`marked`, `immer`, `hono`, `p-queue`, `zod`).

### Future direction: Shared Typed SSA IR & native/WASM LLVM backends
- The pure `BundleGraph` and `analyze_program` fixpoint passes above form the
  foundation for a runtime-agnostic **Typed SSA IR** (including `async`/`await`
  state-machine lowering and explicit dynamic boundary guards) that can feed
  both type-optimized JS emit and a parameterized textual LLVM IR backend
  (`--target native|wasm32` for standalone builds, or custom runtime ABI hooks
  for downstream runtimes such as `jam`), keeping `tsb` 100% pure Blood.

---

## Track 4: Core architecture — persistent sessions, modular internals & scaling

Move `tsb` toward its long-term ideal architecture through small, self-contained
changes. **Phase A** intentionally avoids hot Track 2 checker files
(`src/checker/*`, `src/program.blood`) so it can land incrementally alongside
Track 2 with minimal merge friction. **Phase B** sequences the deeper AST and
checker data-structure shifts once Track 2 churn settles.

### Phase A: Modular driver, unified persistent `Session` & fast watch mode (safe alongside Track 2)

#### 1. Decompose `src/driver.blood` into focused modules
- [x] **Goal:** Break the 2,039-line `src/driver.blood` monolith into small,
  single-responsibility modules before layering persistent watch state onto it.
- **Scope:**
  - Extract `src/driver/libraries.blood` (`SharedLibEntry`, `preload_library_cache`,
    parallel library loading & `.tsb-index` wiring).
  - Extract `src/driver/loader.blood` (parallel source waves, relative-graph
    preloading, `SharedDtsEntry` materialization).
  - Extract `src/driver/selective.blood` (selective build eligibility, dependency
    assembly, verification, and emit).
  - Extract `src/driver/report.blood` (diagnostic formatting/reporting,
    `--explainFiles`, and performance trace output).
  - Keep `src/driver.blood` as a thin project orchestration entry point.
- **Starting points:** [src/driver.blood](src/driver.blood).
- **Done when:** Pure structural split with zero behavioral changes; `make test`,
  `make bandage`, and `make verify` pass cleanly.

#### 2. Mutable `Program`, zero-clone `SemanticProgram` & unified `Session` API
- [x] **Goal:** Replace one-shot append-only `Program` usage with a single,
  clean, pure Blood `Session` abstraction that supports incremental edits,
  cached parsed `.d.ts` stubs, and bounded-memory semantic queries — with zero
  edits to `src/program.blood` or `src/checker/*`.
- **User-facing API (in new `src/session.blood` & `src/semantic.blood`):**
  - `update_source(mut program, path, text)` and `remove_source(mut program, path)`
    using dense compaction + `program.paths` rebuild (no tombstone slots).
  - Remove the redundant `c.arena.clone()` in `check_semantic_pass` so
    `SemanticProgram` reads directly from its owned `Checker` arena (cutting
    semantic peak memory nearly in half).
  - Unified `Session` (keyed by normalized `path: str`, never raw file index):
    owns `Program`, cached library files, per-file `ModuleSummary` **with
    pre-parsed/bound `.d.ts` stub `SourceFile`s** (eliminating stub re-parsing on
    every edit), and optional generation-backed `SemanticSnapshot`s.
  - Two explicit retention modes so CLI watch mode pays zero semantic RAM cost:
    - `session_check` (diagnostics/emit mode): drops `Checker` immediately after
      extracting `Checked` + `ModuleSummary` + parsed `.d.ts` stub.
    - `session_check_semantic` (LSP/linter mode): retains `Checker` in a
      generation-indexed `SemanticSnapshot` where each file points to the
      generation that checked it, automatically evicting unreferenced generations.
  - Path-keyed semantic queries: `session_update_file`, `session_remove_file`,
    `session_diagnostics`, `session_type_at`, `session_type_of_node`,
    `session_symbol_type`, `session_type_name`, `session_is_assignable`,
    `session_same_type`, `session_field_of`.
  - Unify selective re-checking inside `src/session.blood` (body-only edits
    matching cached `.d.ts` API hash + deps re-check only dirty file(s) against
    cached stub `SourceFile`s; API, dep, ambient/global, or script changes fall
    back cleanly to full check on the already-parsed in-memory `Program`), and
    reuse that engine from `src/driver/selective.blood`.
- **Starting points:** [src/semantic.blood](src/semantic.blood),
  [src/driver/selective.blood](src/driver/selective.blood),
  [src/project/incremental.blood](src/project/incremental.blood),
  [docs/09_api_stability.md](docs/09_api_stability.md).
- **Done when:** Differential tests prove `session_check` and
  `session_check_semantic` produce identical diagnostics and types to full
  from-scratch checks across body edits, API edits, deletions, and fallbacks;
  generation eviction is verified; [docs/09_api_stability.md](docs/09_api_stability.md)
  is updated; and `make test && make bandage && make verify` pass.

#### 3. In-memory incremental edit benchmark
- [x] **Goal:** Measure and regression-lock single-file incremental edit latency
  in memory across multi-file projects.
- **Scope:**
  - Add benchmark workloads in `bench/` timing single-file **body-only edits**
    (selective fast path) and **exported-API edits** (cached-AST full re-check
    path) on 128- and 512-file `Session`s vs. cold `project` checks.
- **Starting points:** [bench/run.mjs](bench/run.mjs),
  [bench/main.blood.in](bench/main.blood.in), [bench/README.md](bench/README.md).
- **Done when:** Benchmark runs cleanly via `make bench` and verifies diagnostic
  equivalence on every timed edit.

#### 4. Persistent single-project watch mode (`tsb -w`)
- [x] **Goal:** Keep libraries, parsed/bound `SourceFile`s, and in-memory
  `ModuleSummary` stubs resident across `tsb -w` ticks — including under
  `--noEmit` — instead of rebuilding from disk on every save.
- **Scope:**
  - Introduce `WatchSession` (in `src/project/watch_session.blood`) backed by
    `Session` in diagnostics/emit mode (no retained `Checker` between ticks) plus
    a persistent `SharedLibEntry` library cache.
  - Diff `WatchStamp`s on wake to identify exact modified/added/deleted paths and
    apply targeted `session_update_file` / `session_remove_file` updates.
  - Collect in-memory `.d.ts` API summaries on initial watch startup even under
    `--noEmit` so body-only edits stay fast.
  - Hard-reset project state (while keeping `SharedLibEntry` stdlibs) whenever
    `tsconfig.json`, `package.json`, or `node_modules` changes.
- **Starting points:** [src/project/watch.blood](src/project/watch.blood),
  [src/driver.blood](src/driver.blood), `src/session.blood` (from Item 2).
- **Done when:** Watch integration tests cover body edits, API edits, `--noEmit`
  watch, file creation/deletion, and `tsconfig.json`/`package.json` reloads with
  output identical to cold builds, and `make test && make bandage && make verify`
  pass.

#### 5. Persistent solution watch mode (`tsb -b -w`)
- [ ] **Goal:** Eliminate redundant disk I/O and library reparsing across
  monorepo watch rebuilds.
- **Scope:**
  - Share a single `SharedLibEntry` standard library cache across all packages in
    `watch_solution`.
  - Maintain a per-project `WatchSession` map keyed by canonical config path.
  - Propagate emitted `SharedDtsEntry` directly in memory between upstream and
    downstream projects on rebuild, falling back cleanly when a project reference
    graph or config changes.
- **Starting points:** [src/project/watch.blood](src/project/watch.blood),
  [src/project/build.blood](src/project/build.blood),
  `src/project/watch_session.blood` (from Item 4).
- **Done when:** Multi-package `-b -w` tests verify leaf edits, upstream API
  edits propagating downstream via `SharedDtsEntry`, and config reloads, and
  `make test && make bandage && make verify` pass.

### Phase B: Deep memory & parallelism architecture (sequenced after Track 2 settles)

#### 6. Flat arena-backed AST (`NodeId(u32)`) & pooled `u32` `Type` storage
- [ ] **Goal:** Close the large-project memory scaling gap (`large-2048` peak RSS
  and heavy generic-builder repos like `zod`/`valibot`) and eliminate recursive
  tree teardown overhead.
- **Scope:**
  - Store each file's AST in a flat contiguous `Vec<Node>` + flat `Vec<u32>`
    child-index pool with `u32` byte spans (~16–20 bytes/node, 2 allocations per
    file instead of per-node `Vec<Node>` heap allocations).
  - Switch `TypeId` from `u64` to `u32` and move `Type.parts`/`fields`/`parameters`
    into flat slice pools `(offset: u32, len: u32)` instead of embedding three
    `Vec`s in every `Type`.
  - Remove `clear_program_parallel`, `clear_states_parallel`,
    `clear_checker_parallel`, and `defer_drop` workarounds once bulk arena drop
    is O(1).
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/syntax/query.blood](src/syntax/query.blood),
  [src/checker/model.blood](src/checker/model.blood).
- **Done when:** `large-2048` peak RSS drops to parity with or below `tsrs`, and
  all differential suites (`make verify`, `make realworld`) pass with zero
  regressions.

#### 7. Demand-driven symbol resolution & N-checker parallelism
- [ ] **Goal:** Replace eager multi-pass checking + `FrozenChecker` overlays with
  pull-based symbol resolution and N independent per-thread checkers, breaking
  through both the remaining conformance ceiling and multi-core scaling on
  unannotated real-world TypeScript.
- **Scope:**
  - Decompose `src/checker/model.blood` and
    `src/checker/relations.blood` into cohesive sub-modules as prep.
  - Replace the 5 eager global passes (`Declare` → `Prepare` → `AmbientGlobals`
    → `Publish` → `Check`) and `pending_*`/`forward`/`TF_WAITING` fixup queues
    with lazy on-demand `get_type_of_symbol(sym)` resolution and explicit
    resolution stacks for cycle detection.
  - Make `Program` (ASTs + bindings + `.tsb-index` lazy library stubs) immutable
    after linking and run N independent per-thread checkers partitioned by
    import-graph locality — deleting `FrozenChecker`, `find_parallel_files`
    settled-export heuristics, overlay maps, and whole-program `demand_miss`
    replays.
- **Starting points:** [src/program.blood](src/program.blood),
  [src/checker/model.blood](src/checker/model.blood),
  [src/checker/relations.blood](src/checker/relations.blood).
- **Done when:** Multi-core `large-2048` and real-world checking scale cleanly
  across cores even with unannotated exports, `FrozenChecker`/overlay machinery
  is deleted, and `make verify && make realworld` pass with zero regressions.

---

## Verification reference

```sh
make test                 # blood check + blood lint + unit/property tests
make bandage              # static analysis (must be 0 findings)
make changes-validate     # validate .changes/ release notes
make changes-preview      # preview next version and CHANGELOG entry
make verify               # full CI verification suite
make realworld            # 17 pinned open-source repos vs tsgo 7.1.2
```

Inspect differential mismatches with `node tests/checker.mjs --details` and
record reviewed new passes with `--record` on `tests/corpus.mjs`,
`tests/checker.mjs`, `tests/semantics.mjs`, `tests/corpus-semantics.mjs`,
`tests/emit.mjs`, and `tests/declarations.mjs` (see
[docs/10_testing.md](docs/10_testing.md)).
