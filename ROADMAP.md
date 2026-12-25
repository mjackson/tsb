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
- [ ] **Goal:** Give Blood embedders a reusable diagnostic renderer and give CLI
  users machine-readable error output for CI/editors.
- **User-facing API & CLI:**
  - Pure Blood API: `FormatDiagnosticOptions` (color, context lines, path) and
    `format_diagnostic` / `format_diagnostics` rendering source snippets,
    1-based UTF-16 line/column headers, caret underlines, and `related` chains,
    plus `diagnostics_to_json` / `diagnostics_to_sarif`.
  - CLI: `--format pretty|compact|json|sarif` (or `--diagnosticsFormat`).
- **Starting points:** [src/diagnostics.blood](src/diagnostics.blood) (`LineIndex`,
  `position_at`, `Diagnostic`, `RelatedInformation`),
  [src/driver.blood](src/driver.blood) (`print_errors`).
- **Done when:** CLI error printing reuses the public formatter where
  applicable, JSON/SARIF schemas are tested on multi-file diagnostics with
  `related` chains, and `make test && make bandage && make diagnostics` pass.

### 3. Scope-safe identifier mangler & JS minifier
- [ ] **Goal:** Provide fast production JS size reduction both as a Blood API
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
- [ ] **Goal:** Print constructed or mutated `Node` trees directly to JS/TS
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
  (`src/main.blood`, `src/driver.blood`, `src/project/`).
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
- [ ] **Drive full corpus semantic parity from ~58% → 90%+ (`make corpus-semantics`):**
  Burn down remaining pending fixtures in `compiler/`, `conformance/es6`,
  `expressions`, `jsdoc`, `salsa`, and `jsx`, plus remaining `make checker`,
  `make semantics`, and `make corpus` gaps.
- [ ] **Close remaining JS & `.d.ts` emit edge cases (`make emit`, `make declarations`):**
  Eliminate remaining incomplete emit fixtures and drive `tsgo` `.d.ts`
  consumer acceptance to 100%.
- [ ] **Reduce peak RSS on heavy generic-builder repos:**
  Lower peak memory on `zod` and `valibot` via deeper structural-identity
  interning in [src/checker/model.blood](src/checker/model.blood).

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
