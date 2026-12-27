# Blood API & Versioning

`tsb` follows Semantic Versioning (`MAJOR.MINOR.PATCH`) for its CLI and public
Blood compiler APIs.

## Versioning policy

- **`0.x` releases:** Minor releases may refine internal Blood structs and add
  CLI flags. Documented CLI behaviors, exit codes (`0`, `1`, `2`, `3`), and
  release archive layouts remain backward-compatible across patch versions.
- **`2.0+` releases:** The first stable release will jump directly from `0.x`
  to `2.0.0` (skipping `1.x`, which was used by a legacy 2015 package under the
  `tsb` name on npm). Breaking changes to documented CLI flags, exit codes, or
  public Blood APIs require a major version bump and at least one minor release
  cycle of deprecation warnings.

## Public Blood API surfaces

External Blood tooling, build systems, bundlers, linters, and language servers
can embed `tsb` by adding it to `package.blood` and calling into the `tsb`
namespace directly:

```rust
Package {
    name: "my_tool"
    deps: [
        Dep {
            name: "tsb",
            source: .Git { url: "https://github.com/mjackson/tsb.git", tag: "v0.1.0" },
            caps: [.Fs, .Env, .Stdio, .Clock, .Process, .Scheduler],
        }
    ]
}
```

Although `tsb`'s package manifest declares host capabilities for its CLI entry
point, the in-memory API layers below are pure and operate strictly on strings
without requiring `needs { ... }` effects. The opt-in filesystem resolver,
`tsconfig.json` loader, and project discovery helpers explicitly declare
`needs { std.sys.Fs }` while keeping all pure APIs unaffected. Front-end entry
points report parser nesting limits or unsupported constructs through
`fails { tsb.Unsupported }`.

### 1. Lexing, parsing, syntax utilities & line positions
Defined in `src/syntax/`, `src/binder.blood`, and `src/diagnostics.blood`:

- Scanning & contextual rescanning: `scan`, `rescan_greater`, `rescan_template`,
  `rescan_regex`, `token_text`
- Lexical classification: `WordClass`, `word_class`, `is_keyword`,
  `is_reserved_word`, `is_identifier_start`, `is_identifier_continue`,
  `operator_text`
- Parsing, binding & flat AST arena (`src/syntax/ast.blood`, `src/syntax/parser.blood`):
  `parse`, `bind_file`, `format_tree(tree, root)`, `NodeId`, `NODE_NONE`,
  `NodeData`, `SyntaxTree`, `node_span`, `node_data`, `node_children`,
  `node_text`, `AstBuilder`, `new_ast_builder`, `push_node`, `finish_ast`
- Typed AST accessors (`src/syntax/query.blood`, taking `(tree, id)` and returning
  `NodeId` / `[NodeId]` with zero subtree cloning): `node_name`,
  `node_name_text`, `node_modifiers`, `has_modifier`, `is_exported`,
  `is_type_node`, `function_params`, `function_body`, `call_callee`,
  `call_arguments`, `import_specifier`, `export_specifier`, `class_members`
- AST traversal & span lookup (`src/syntax/query.blood`): `WalkAction`,
  `WalkPhase`, `walk_ast`, `walk_ast_events`, `walk_ast_post`,
  `collect_nodes`, `find_first_node`, `node_at_offset`, `ancestors_at_offset`
- UTF-8 byte offset ↔ one-based UTF-16 `(line, column)` mapping:
  `LineIndex`, `SourcePosition`, `line_index`, `line_count`, `position_at`,
  `offset_at`
- Pure diagnostic pretty-printing, compact rendering, JSON, and SARIF 2.1.0
  serialization (defined in `src/diagnostic_format.blood`):
  `FormatDiagnosticOptions`, `DiagnosticFile`, `format_diagnostic`,
  `format_diagnostics`, `diagnostics_to_json`, `diagnostics_to_sarif`

```rust
namespace my_tool

// Map a diagnostic byte span to 1-based UTF-16 line/column coordinates.
pub fn diagnostic_location(source: str, span: tsb.Span) -> tsb.SourcePosition {
    let idx = tsb.line_index(source)
    tsb.position_at(idx, source, span.start)
}

// Collect exported function names and inspect the deepest AST node at a cursor offset.
pub fn exported_functions(source: str, offset: u64) -> (Vec<str>, Option<tsb.Syntax>) fails { tsb.Unsupported } {
    let parsed = tsb.parse(source)?
    let names: Vec<str> = []
    tsb.walk_ast(parsed.tree, parsed.root) { id, _ =>
        if tsb.node_data(parsed.tree, id).kind == .FunctionDeclaration && tsb.is_exported(parsed.tree, id) {
            if tsb.node_name_text(source, parsed.tree, id) is .Some(name) { names.push(name) }
            return .SkipChildren
        }
        .Continue
    }
    let kind: Option<tsb.Syntax> = if tsb.node_at_offset(parsed.tree, parsed.root, offset) is .Some(id) {
        .Some(tsb.node_data(parsed.tree, id).kind)
    } else { .None }
    (names, kind)
}

// Render diagnostics with source snippets or export SARIF 2.1.0 for CI.
pub fn render_report(path: str, source: str, diagnostics: Vec<tsb.Diagnostic>) -> (str, str) {
    let files = [tsb.DiagnosticFile { path, source, diagnostics }]
    let pretty = tsb.format_diagnostics(files, tsb.FormatDiagnosticOptions {
        color: false,
        context_lines: 1,
        pretty: true,
    })
    let sarif = tsb.diagnostics_to_sarif(files)
    (pretty, sarif)
}
```

### 2. Single-file compilation, transpilation, AST codegen, minification, `.d.ts` emit & source patching
Defined in `src/compiler.blood`, `src/emit/modern.blood`,
`src/emit/codegen.blood`, `src/emit/mangle.blood`, `src/emit/minify.blood`,
`src/emit/source_map.blood`, `src/emit/source_map_decode.blood`, and
`src/emit/declarations.blood`:

- `compile(source: str) -> Output fails { Unsupported }`
- `transpile(source: str, options: EmitOptions = EmitOptions {}) -> JavaScript fails { Unsupported }`
- `emit_parsed(source: str, file: Parsed, bindings: Bindings, options: EmitOptions = EmitOptions {}) -> JavaScript fails { Unsupported }`
- `emit_checked(source: str, file: Parsed, bindings: Bindings, checked: Checked, options: EmitOptions = EmitOptions {}, preserve_const_enums: bool = false) -> JavaScript fails { Unsupported }`
- Direct AST-to-source printing (JS, TS, JSX, operator precedence, ASI safety,
  comment preservation, and Source Map v3 VLQ mappings): `CodegenOptions`,
  `default_codegen_options`, `print_ast(source: str, tree: SyntaxTree, root: NodeId, options: CodegenOptions = CodegenOptions {}) -> JavaScript`
- Scope-safe identifier mangling & JavaScript minification: `MangleOptions`,
  `mangle`, `mangle_parsed`, `MinifyOptions`, `minify`
- Source Map v3 JSON & custom source patching: `SourceMapOptions`,
  `source_map_json`, `SourceEdit`, `apply_source_edits`
- Source Map v3 decoding, binary-search lookup, re-encoding & remapping
  (zero-based line and UTF-16 code-unit column coordinates; `remap_source_maps`
  matches `inner.file` against `outer.sources` and preserves non-target
  sources in multi-source outer maps):
  `SourceMapSegment`, `DecodedSourceMap`, `OriginalLocation`,
  `decode_vlq_mappings`, `decode_source_map`, `encode_decoded_source_map`,
  `lookup_original_position`, `remap_source_maps`
- Declaration & isolated-declarations emit: `DeclarationOptions`,
  `DeclarationResult`, `emit_declarations`, `validate_isolated_declarations`

```rust
namespace my_tool

// Fast type-erasure with automatic JSX lowering and complete Source Map v3 JSON.
pub fn transpile_tsx(source: str) -> (str, str) fails { tsb.Unsupported } {
    let out = tsb.transpile(source, tsb.EmitOptions {
        jsx: tsb.JsxEmit { mode: "react-jsx" },
        source_map: true,
    })?
    let map = tsb.source_map_json(source, out.mappings, tsb.SourceMapOptions {
        file: "app.js",
        source: "app.tsx",
        inline_sources: true,
    })
    (out.js, map)
}

// Compose two chained Source Map v3 documents and look up a zero-based position.
pub fn compose_and_lookup(outer_json: str, inner_json: str, line: u64, col: u64) -> Option<(str, tsb.OriginalLocation)> {
    let outer = tsb.decode_source_map(outer_json)?
    let inner = tsb.decode_source_map(inner_json)?
    let combined = tsb.remap_source_maps(outer, inner)
    let loc = tsb.lookup_original_position(combined, line, col)?
    .Some((tsb.encode_decoded_source_map(combined), move loc))
}

// Emit `.d.ts` declarations and validate `isolatedDeclarations` in memory.
pub fn dts_for_file(source: str) -> tsb.DeclarationResult fails { tsb.Unsupported } {
    tsb.emit_declarations(source, tsb.DeclarationOptions {
        source_map: true,
        strip_internal: true,
        isolated_declarations: true,
    })?
}

// Print a parsed, mutated, or constructed AST directly with Source Map v3 mappings.
pub fn reprint_compact(source: str) -> tsb.JavaScript fails { tsb.Unsupported } {
    let parsed = tsb.parse(source)?
    tsb.print_ast(source, parsed.tree, parsed.root, tsb.CodegenOptions {
        compact: true,
        single_quote: true,
        source_map: true,
    })
}

// Minify emitted JavaScript with scope-safe identifier mangling and source maps.
pub fn minify_js(source: str) -> tsb.JavaScript fails { tsb.Unsupported } {
    tsb.minify(source, tsb.MinifyOptions {
        mangle: true,
        compress: true,
        source_map: true,
    })?
}
```

### 3. Module resolution, `tsconfig.json` loading & project discovery
Defined in `src/program/resolution.blood`, `src/program/path_mappings.blood`,
`src/project/config.blood`, and `src/project/discovery.blood`:

- Pure in-memory module request extraction & resolution (`exports`, `imports`,
  `typesVersions`, `paths`, `rootDirs`, `@types/*`):
  `extract_module_requests`, `resolve_module_candidates`, `resolve_module`
- Pure `tsconfig.json` (JSONC) parsing & glob matching:
  `strip_json_comments`, `ParsedTsConfig`, `parse_tsconfig`,
  `match_tsconfig_glob`
- Cached filesystem module resolver (`needs { std.sys.Fs }`), wrapping probe
  caching, `package.json` `exports`/`imports`/`typesVersions`, `@types/*`,
  `paths`, `rootDirs`, and `node_modules` symlink deduplication:
  `FsResolver`, `FsResolvedModule`, `new_fs_resolver`, `fs_resolve_module`,
  `fs_clear_cache`
- Full `extends`-aware `tsconfig.json` loader & project file discovery
  (`needs { std.sys.Fs } fails { std.sys.IoError }`), resolving multi-level and
  array `extends`, npm package presets, and `${configDir}` substitution:
  `load_tsconfig`, `discover_project_files`

```rust
pub fn load_options(tsconfig_text: str) -> tsb.ParsedTsConfig {
    tsb.parse_tsconfig(tsconfig_text, "/workspace/app")
}

pub fn resolve_in_memory(program: tsb.Program) -> Option<u64> {
    tsb.resolve_module(program, "/workspace/app/src/index.ts", "@acme/math/sub")
}

pub fn inspect_project(project_dir: str) -> (Vec<str>, Option<str>)
    needs { std.sys.Fs } fails { std.sys.IoError } {
    let cfg = tsb.load_tsconfig(project_dir)?
    let files = tsb.discover_project_files(cfg)?
    let resolver = tsb.new_fs_resolver(cfg.resolution.clone())
    let resolved = if tsb.fs_resolve_module(mut resolver, "/workspace/app/src/index.ts", "@acme/math/sub") is .Some(hit) {
        .Some(hit.path)
    } else { .None }
    tsb.fs_clear_cache(mut resolver)
    (move files, move resolved)
}
```

### 4. Multi-file program checking
Defined in `src/program.blood`, `src/program/packages.blood`, and `src/session.blood`:

- `new_program(move resolution: ResolutionOptions = ResolutionOptions {}) -> Program`
- `parse_and_bind_source(name: str, move text: str, resolution: ResolutionOptions) -> SourceFile fails { Unsupported }`
- `add_source(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
- `update_source(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
- `remove_source(mut program: Program, path: str) -> bool`
- `add_library(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
- `add_package_json(mut program: Program, path: str, move json: str) fails { std.json.Bad }`
- `check_program(mut program: Program, options: CheckOptions, trace_types: bool) -> Vec<Checked>`

```rust
pub fn check_virtual_project() -> Vec<tsb.Diagnostic> fails { tsb.Unsupported, std.json.Bad } {
    let program = tsb.new_program()
    tsb.add_library(mut program, "/lib/env.d.ts", "declare const VERSION: string;")?
    tsb.add_package_json(
        mut program,
        "/app/node_modules/math/package.json",
        r#"{"name": "math", "types": "./index.d.ts"}"#,
    )?
    tsb.add_source(
        mut program,
        "/app/node_modules/math/index.d.ts",
        "export function add(a: number, b: number): number;",
    )?
    let entry = tsb.add_source(
        mut program,
        "/app/src/index.ts",
        "import { add } from 'math';\nexport const sum = add(1, VERSION);",
    )?

    let checked = tsb.check_program(mut program, tsb.CheckOptions {}, false)
    std.mem.take(mut checked[entry].diagnostics) // reports TS2345 on `VERSION`
}
```

### 5. Read-only semantic & type-checker query API
Defined in `src/semantic.blood`, designed as the foundation for language
servers, type-aware linters, codemods, and documentation generators:

- `check_program_semantic(mut program: Program, options: CheckOptions = CheckOptions {}) -> SemanticProgram`
- Binder & scope helpers: `semantic_node_text(text, tree, id)`,
  `semantic_symbol_declarations`, `semantic_symbol_is_merged`,
  `semantic_scope_locals`, `semantic_scope_members`, `semantic_scope_exports`,
  `semantic_find_in_scope`, `semantic_reference_at`, `semantic_resolve_reference`
- Type & relation queries (using compact `u32` type IDs, dense `NodeId`-indexed
  `SemanticFile.expression_types: Vec<u32>` for O(1) unambiguous
  `semantic_type_of_node(sem, file_id, id)` lookups, and reading directly from
  the pooled type arena with zero copying):
  `semantic_type_form`, `semantic_type_parts`, `semantic_type_fields`,
  `semantic_type_params`, `semantic_type_return`, `semantic_type_count`,
  `semantic_type_at`, `semantic_type_of_node`, `semantic_symbol_type`,
  `semantic_widen_type`, `semantic_type_name`, `semantic_is_assignable`,
  `semantic_same_type`, `semantic_field_of`, `semantic_type_generics`,
  `semantic_type_arguments`, `semantic_type_bases`
- Cross-file dependencies: `SemanticFile.dependencies` (resolved file IDs)
- Intrinsic `u32` type ID constants: `TYPE_BAD` through `TYPE_OBJECT` (`0..12`)

```rust
pub fn inspect_types() -> (Vec<str>, str, bool) fails { tsb.Unsupported } {
    let source = "export interface Base { id: number; }\nexport interface User extends Base { name: string; }\nexport function greet(u: User): string { return u.name; }\n"
    let program = tsb.new_program()
    let id = tsb.add_source(mut program, "/user.ts", source.clone())?
    let sem = tsb.check_program_semantic(mut program)

    let file = program.files[id]
    let exports: Vec<str> = []
    for sym_id in tsb.semantic_scope_locals(file.bindings, 0) {
        let sid = sym_id.to_u64()
        let ty = tsb.semantic_symbol_type(sem, id, sid) ?? tsb.TYPE_BAD
        exports.push("${file.bindings.symbols[sid].name}: ${tsb.semantic_type_name(sem, ty)}")
    }

    let fn_sym = tsb.semantic_find_in_scope(file.bindings, 0, "greet") ?? 0
    let fn_ty = tsb.semantic_symbol_type(sem, id, fn_sym) ?? tsb.TYPE_BAD
    let sig = tsb.semantic_type_name(sem, fn_ty) // "(u: User) => string"
    let assignable = tsb.semantic_is_assignable(sem, tsb.TYPE_STRING, tsb.TYPE_NUMBER) // false

    (exports, sig, assignable)
}
```

### 6. Persistent incremental `Session` API
Defined in `src/session.blood`, providing a pure in-memory, path-keyed
incremental compiler session with pre-parsed `.d.ts` dependency stubs,
selective body-only re-checking, and two explicit memory-retention modes:

- Lifecycle & mutation: `Session`, `new_session`, `session_add_library`,
  `session_add_package_json`, `session_update_file`, `session_remove_file`
- Retention modes:
  - `session_check(mut session: Session)` — diagnostics/emit mode; drops the
    `Checker` immediately after extracting `Checked` results and pre-parsed
    `.d.ts` stubs so watch and CLI loops keep memory flat.
  - `session_check_semantic(mut session: Session)` — semantic mode; retains
    each check's `Checker` directly in a generation-indexed snapshot with zero
    arena cloning and automatically evicts unreferenced generations.
    `session_diagnostics` and `session_checked` cover all files (including
    libraries), while semantic type and symbol queries (`session_type_at`,
    `session_type_of_node`, `session_symbol_type`, etc.) index non-library
    source files so library files do not pin stale snapshots across incremental
    edits.
- Status, diagnostics, dependencies & semantic queries (all keyed by
  normalized `path: str`, with compact `u32` type IDs, `NodeId`-indexed
  `session_type_of_node(session, path, id)`, and zero-copy borrowed slice
  accessors): `session_file_id`, `session_used_selective`,
  `session_snapshot_count`, `session_diagnostics`, `session_checked`,
  `session_file_dependencies`, `session_type_at`, `session_type_of_node`,
  `session_symbol_type`, `session_type_form`, `session_type_parts`,
  `session_type_fields`, `session_type_params`, `session_type_return`,
  `session_type_name`, `session_widen_type`, `session_is_assignable`,
  `session_same_type`, `session_field_of`

```rust
pub fn incremental_edit_loop() -> (bool, Vec<tsb.Diagnostic>, str) fails { tsb.Unsupported } {
    let s = tsb.new_session()
    let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b; }\n")?
    let _ = tsb.session_update_file(mut s, "/app/index.ts", "import { add } from './math';\nexport const sum = add(1, 2);\n")?
    tsb.session_check_semantic(mut s)

    // Body-only edit re-checks only /app/math.ts against cached stubs.
    let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b + 0; }\n")?
    tsb.session_check_semantic(mut s)

    let selective = tsb.session_used_selective(s) // true
    let diags = tsb.session_diagnostics(s, "/app/index.ts")
    let idx = tsb.session_file_id(s, "/app/index.ts") ?? 0
    let sym = tsb.semantic_find_in_scope(s.program.files[idx].bindings, 0, "sum") ?? 0
    let ty = tsb.session_symbol_type(s, "/app/index.ts", sym) ?? tsb.TYPE_BAD
    (selective, move diags, tsb.session_type_name(s, "/app/index.ts", ty))
}
```

## Internal modules

Unexported (`priv`) symbols under `src/checker/`, `src/emit/`, `src/program/`,
and `src/project/` are internal to `tsb` and may change between releases
without notice. Only the documented `pub` APIs above are covered by the
versioning policy.

---

← Previous: [CLI & `tsconfig.json` Reference](08_reference.md) · [Table of Contents](README.md) · Next: [Verification & Compatibility](10_testing.md) →
