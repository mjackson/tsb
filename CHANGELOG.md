# Changelog

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Remove the duplicated `SemanticProgram.arena` field in favor of zero-clone `semantic_type` and `semantic_type_count` accessors, and add mutable `Program` helpers alongside a pure incremental `Session` API. ([#155](https://github.com/mjackson/tsb/pull/155))

  `SemanticProgram` now reads types directly from its owned checker arena instead of cloning the full type arena after every semantic check. Embedders that previously indexed `sem.arena[id]` or checked `sem.arena.len()` should migrate to `semantic_type(sem, id)` and `semantic_type_count(sem)`.

  ```diff
  - let count = sem.arena.len()
  - let ty = sem.arena[id]
  + let count = tsb.semantic_type_count(sem)
  + let ty = tsb.semantic_type(sem, id)
  ```

  New public Blood APIs add in-place `Program` mutation (`update_source` and `remove_source`) and a pure, path-keyed incremental `Session` (`new_session`, `session_add_library`, `session_add_package_json`, `session_update_file`, `session_remove_file`, `session_check`, `session_check_semantic`, `session_file_id`, `session_used_selective`, `session_snapshot_count`, `session_diagnostics`, `session_checked`, `session_file_dependencies`, `session_type_at`, `session_type_of_node`, `session_symbol_type`, `session_type_name`, `session_widen_type`, `session_is_assignable`, `session_same_type`, and `session_field_of`). `Session` caches pre-parsed `.d.ts` dependency stubs for selective body-only re-checking, drops checkers immediately in `session_check` mode, and evicts unreferenced generation snapshots automatically in `session_check_semantic` mode.

  ```rust
  let s = tsb.new_session()
  let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b; }\n")?
  let _ = tsb.session_update_file(mut s, "/app/index.ts", "import { add } from './math';\nexport const sum = add(1, 2);\n")?
  tsb.session_check_semantic(mut s)

  let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b + 0; }\n")?
  tsb.session_check_semantic(mut s)
  assert tsb.session_used_selective(s)
  ```

- BREAKING CHANGE: Replace recursive `Node` ASTs with a flat contiguous `SyntaxTree` arena indexed by 32-bit `NodeId` handles and switch `SemanticFile.expression_types` to a dense `NodeId`-indexed vector. ([4d8a293](https://github.com/mjackson/tsb/commit/4d8a293ac57eb66894bd0cdcd0b6e439d7d90e48))

  This affects Blood library callers inspecting parsed ASTs, calling `src/syntax/query.blood` helpers, printing ASTs with `print_ast`, or querying node types via `src/semantic.blood` and `src/session.blood` (CLI users are unaffected and benefit from lower peak memory usage and O(1) tree teardown).

  `Parsed` now stores `tree: SyntaxTree` and `root: NodeId` instead of a recursive `Node` value. Read node metadata and children without copying via `node_data(tree, id) -> NodeData`, `node_children(tree, id) -> [NodeId] from { tree }`, `node_text(source, tree, id)`, and `node_span(data)`. Construct synthetic ASTs with `new_ast_builder()`, `push_node(mut b, kind, ...)`, and `finish_ast(move b)`. `format_tree(tree, root)`, `print_ast(source, tree, root, options)`, and all accessors and visitors in `src/syntax/query.blood` now take `(tree, id)` and return `NodeId` or `[NodeId]` rather than cloning subtrees. `SemanticFile.expression_types` is now a dense `Vec<u32>` indexed directly by `id.raw`, and `semantic_type_of_node`, `session_type_of_node`, and `semantic_node_text` take `NodeId` handles (making nested same-span node type queries unambiguous while keeping `semantic_type_at` and `session_type_at` as span wrappers).

  ```rust
  // Before
  let parsed = tsb.parse(source)?
  tsb.walk_ast(parsed.root) { node, _ =>
      if node.kind == .FunctionDeclaration && tsb.is_exported(node) {
          let name = tsb.node_name_text(source, node)
      }
      .Continue
  }
  let out = tsb.print_ast(source, parsed.root)
  let ty = tsb.semantic_type_of_node(sem, file_id, parsed.root)

  // After
  let parsed = tsb.parse(source)?
  tsb.walk_ast(parsed.tree, parsed.root) { id, _ =>
      if tsb.node_data(parsed.tree, id).kind == .FunctionDeclaration && tsb.is_exported(parsed.tree, id) {
          let name = tsb.node_name_text(source, parsed.tree, id)
      }
      .Continue
  }
  let out = tsb.print_ast(source, parsed.tree, parsed.root)
  let ty = tsb.semantic_type_of_node(sem, file_id, parsed.root)
  ```

- BREAKING CHANGE: Narrow public semantic and session type IDs from `u64` to `u32` and replace `semantic_type` with zero-copy borrowed type accessors backed by a pooled type arena. ([91de934](https://github.com/mjackson/tsb/commit/91de9342d7c07ea105517aba2c58c86c7d941334))

  This affects Blood library callers using `src/semantic.blood` or `src/session.blood` (CLI users are unaffected). Intrinsic constants `TYPE_BAD` through `TYPE_OBJECT`, `Field.ty`, `SemanticObservation.ty`, `SemanticFile.expression_types` and `SemanticFile.symbol_types` values, and all `semantic_*` and `session_*` type query parameters and return values now use `u32` instead of `u64`.

  `semantic_type(sem, id) -> Option<Type>` has been removed so callers no longer clone internal arena records. Use the new zero-copy borrowed accessors `semantic_type_form`, `semantic_type_parts`, `semantic_type_fields`, `semantic_type_params`, and `semantic_type_return` on `SemanticProgram`, or the matching `session_type_form`, `session_type_parts`, `session_type_fields`, `session_type_params`, and `session_type_return` helpers on `Session`. `semantic_type_generics`, `semantic_type_arguments`, and `semantic_type_bases` now return borrowed `[u32] from { sem }` slices instead of owned `Vec<u64>`.

  ```rust
  // Before
  let ty: u64 = tsb.semantic_symbol_type(sem, file_id, sym) ?? tsb.TYPE_BAD
  if tsb.semantic_type(sem, ty) is .Some(t) {
      let form = t.form
      let params = t.parameters
      let ret = t.base
  }

  // After
  let ty: u32 = tsb.semantic_symbol_type(sem, file_id, sym) ?? tsb.TYPE_BAD
  if tsb.semantic_type_form(sem, ty) is .Some(form) {
      let params = tsb.semantic_type_params(sem, ty)
      let ret = tsb.semantic_type_return(sem, ty)
  }
  ```

- BREAKING CHANGE: Compiler options that contradict each other or were removed are now errors, as in TypeScript 7. Some of them were accepted before. The most common are `moduleResolution` set to `nodenext` or `node16` without a Node.js `module` (TS5110), `bundler` with a Node.js `module` (TS5095, TS5109), `paths` values that do not start with `./`, `../` or `/` (TS5090), and `downlevelIteration` (TS5102). Errors in files are hidden until the option is fixed. Output is still written, unless `noEmitOnError` is set. Projects that build with TypeScript 7 are not affected. `reactNamespace` is now supported. ([#97](https://github.com/mjackson/tsb/pull/97))

- BREAKING CHANGE: `outDir` or `declarationDir` without `rootDir` is now an error (TS5011) when all input files are in a subdirectory, as in TypeScript 7. Set `rootDir` to `"src"` for `dist/main.js`, or to `"."` to keep the current paths such as `dist/src/main.js`. Errors in files are hidden until this is fixed. Projects with `composite` or `noEmit` are not affected. ([#114](https://github.com/mjackson/tsb/pull/114))

- Add pure typed AST accessors, iterative AST visitors, and byte-offset span lookup helpers to the Blood API in `src/syntax/query.blood`. ([#14](https://github.com/mjackson/tsb/pull/14))

  New AST accessor helpers include `node_name`, `node_name_text`, `node_modifiers`, `has_modifier`, `is_exported`, `is_type_node`, `function_params`, `function_body`, `call_callee`, `call_arguments`, `import_specifier`, `export_specifier`, and `class_members`. New traversal and span-lookup helpers include `WalkAction`, `WalkPhase`, `walk_ast`, `walk_ast_events`, `walk_ast_post`, `collect_nodes`, `find_first_node`, `node_at_offset`, and `ancestors_at_offset`.

  ```rust
  let parsed = tsb.parse(source)?
  let names: Vec<str> = []
  tsb.walk_ast(parsed.root) { node, _ =>
      if node.kind == .FunctionDeclaration && tsb.is_exported(node) {
          if tsb.node_name_text(source, node) is .Some(name) { names.push(name) }
          return .SkipChildren
      }
      .Continue
  }
  let hovered = tsb.node_at_offset(parsed.root, offset)
  ```

- Add a pure diagnostic pretty-printer, JSON serializer, and SARIF 2.1.0 exporter to the Blood API along with `--diagnosticsFormat` (and `--format`) CLI output modes. ([#15](https://github.com/mjackson/tsb/pull/15))

  CLI users can now pass `--diagnosticsFormat pretty|compact|json|sarif` (or `--format pretty|compact|json|sarif`) to project and `--check` commands to emit human-readable source excerpts or machine-readable JSON and SARIF 2.1.0 logs for editors and CI pipelines. Blood embedders can use `FormatDiagnosticOptions`, `DiagnosticFile`, `format_diagnostic`, `format_diagnostics`, `diagnostics_to_json`, and `diagnostics_to_sarif` purely in memory with UTF-16 line/column positions, context lines, ANSI color support, multiline span underlines, and cross-file `related` chains.

  ```rust
  let files = [tsb.DiagnosticFile { path: "src/app.ts", source, diagnostics }]
  let pretty = tsb.format_diagnostics(files, tsb.FormatDiagnosticOptions { color: true, context_lines: 1, pretty: true })
  let json = tsb.diagnostics_to_json(files)
  let sarif = tsb.diagnostics_to_sarif(files)
  ```

- Add a pure Blood scope-safe identifier mangler and JavaScript minifier (`mangle`, `mangle_parsed`, `MangleOptions`, `minify`, and `MinifyOptions`) along with the `--minify` CLI flag for project builds and single-file `--transpile` output. ([#18](https://github.com/mjackson/tsb/pull/18))

  The mangler frequency-ranks local value bindings per lexical scope while preserving exports, property keys, reserved words, unresolved globals, and scopes tainted by direct `eval` or `with`, and expands shorthand object literals, destructuring patterns, and named imports as needed. The minifier adds pure constant folding, hoisting-safe dead-branch and unreachable-statement elimination, whitespace and non-license comment stripping, and Source Map v3 VLQ mapping output.

  ```rust
  let out = tsb.minify(js_source, tsb.MinifyOptions {
      mangle: true,
      compress: true,
      source_map: true,
  })?
  ```

- Add pure Source Map v3 decoding, position lookup, re-encoding, and multi-stage remapping APIs (`SourceMapSegment`, `DecodedSourceMap`, `OriginalLocation`, `decode_vlq_mappings`, `decode_source_map`, `encode_decoded_source_map`, `lookup_original_position`, and `remap_source_maps`) so Blood build tools and bundlers can inspect and compose source maps across chained transforms. ([#13](https://github.com/mjackson/tsb/pull/13))

  ```rust
  let inner = tsb.decode_source_map(stage1_map_json)
  let outer = tsb.decode_source_map(stage2_map_json)
  if inner is .Some(i) && outer is .Some(o) {
      let composed = tsb.remap_source_maps(o, i)
      let origin = tsb.lookup_original_position(composed, 0, 0)
      let merged_json = tsb.encode_decoded_source_map(composed)
  }
  ```

- Add a pure JS/TS/JSX AST codegen printer (`CodegenOptions`, `default_codegen_options`, and `print_ast`) that prints parsed, mutated, or synthetic `Node` trees directly to source code with optional Source Map v3 VLQ mappings. ([#17](https://github.com/mjackson/tsb/pull/17))

  `print_ast(source, root, options)` covers JavaScript statements, declarations, expressions, TypeScript types, and JSX/TSX syntax while automatically inserting parentheses for operator precedence, ASI hazards, dangling `else`, and compact token-merging boundaries. Configure output with `compact`, `indent`, `single_quote`, `preserve_comments`, and `source_map`.

  ```rust
  let parsed = tsb.parse(source)?
  let out = tsb.print_ast(source, parsed.root, tsb.CodegenOptions {
      compact: false,
      indent: "  ",
      single_quote: true,
      source_map: true,
      preserve_comments: true,
  })
  let map = tsb.source_map_json(source, out.mappings, tsb.SourceMapOptions { file: "out.js", source: "in.ts" })
  ```

- Compile `.tsx` and `.jsx` files without a `jsx` setting as TypeScript does: report importing them (TS6142) and using JSX (TS17004), and keep the JSX in the output. `.tsx` files are now also found through `paths`, `rootDirs` and packages, `.jsx` files through extensionless and `.js` imports with `allowJs`, and unknown JSX elements are reported on the closing tag too. ([#115](https://github.com/mjackson/tsb/pull/115))

- Expand the embeddable pure Blood API across lexing, source positions, emitting, source maps, `.d.ts` declarations, module resolution, `tsconfig.json` parsing, and semantic type queries. ([#12](https://github.com/mjackson/tsb/pull/12))

  Added public functions and types include contextual scanner rescans (`rescan_greater`, `rescan_template`, `rescan_regex`, `token_text`, `WordClass`, `word_class`, `is_keyword`, `is_reserved_word`, `is_identifier_start`, `is_identifier_continue`, `format_tree`), UTF-16 `LineIndex` position conversion (`line_index`, `line_count`, `position_at`, `offset_at`), decoupled emitting and source-map patching (`emit_parsed`, `emit_checked`, `source_map_json`, `apply_source_edits`), standalone declaration emit and `isolatedDeclarations` validation (`emit_declarations`, `validate_isolated_declarations`), in-memory module resolution and `tsconfig.json` parsing (`extract_module_requests`, `resolve_module_candidates`, `resolve_module`, `strip_json_comments`, `parse_tsconfig`, `match_tsconfig_glob`), and expanded semantic queries (`semantic_scope_members`, `semantic_scope_exports`, `semantic_find_in_scope`, `semantic_resolve_reference`, `semantic_symbol_is_merged`, full `semantic_type_name`, `semantic_is_assignable`, `semantic_same_type`, `semantic_field_of`, `semantic_type_generics`, `semantic_type_arguments`, `semantic_type_bases`, and `SemanticFile.dependencies`).

  ```rust
  let cfg = tsb.parse_tsconfig(tsconfig_text, "/app")
  let res = tsb.emit_declarations(source, tsb.DeclarationOptions { source_map: true, isolated_declarations: true })?
  if res.declaration is .Some(d) {
      let map = tsb.source_map_json(source, d.mappings, tsb.SourceMapOptions { file: "index.d.ts", source: "index.ts" })
  }
  ```

- Keep standard libraries, per-package watch sessions, and emitted `.d.ts` declarations resident in memory across solution watch rebuilds (`tsb -b -w`). ([#168](https://github.com/mjackson/tsb/pull/168))

  Solution watch mode now shares a single standard library cache across every referenced project, retains a persistent `WatchSession` per package keyed by canonical config path, and propagates upstream emitted declarations directly in memory to downstream consumers. Unchanged consumers continue to be skipped on body-only upstream edits, leaf edits use the selective fast path, and config reloads, reference updates, or circular reference errors recover cleanly without dropping cached libraries.

  ```sh
  tsb -b -w
  ```

- Keep standard libraries, parsed source files, and in-memory module API summaries resident across single-project watch ticks (`tsb -w`), including under `--noEmit`. ([#163](https://github.com/mjackson/tsb/pull/163))

  Single-project watch mode now runs on top of a persistent `WatchSession` backed by `Session` in diagnostics/emit mode. Body-only edits selectively re-check and re-emit only the modified file(s) using pre-parsed `.d.ts` dependency stubs while dropping type-checker state immediately after each tick, exported-API edits reuse cached parsed ASTs, and `tsconfig.json`, `package.json`, or `node_modules` changes reload cleanly while keeping standard libraries cached in memory.

  ```sh
  tsb -p tsconfig.json --noEmit -w
  ```

- Report files and type packages that cannot be used as TypeScript does, and compile the rest of the project instead of refusing it: JavaScript files listed without `allowJs` (TS6504), unsupported extensions (TS6054), missing files (TS6053, TS6231) and missing `types` packages (TS2688). `/// <reference path>` follows the same rules. `"types": ["*"]` now includes every installed `@types` package. ([#104](https://github.com/mjackson/tsb/pull/104))

- Add standalone filesystem module resolution, `extends`-aware `tsconfig.json` loading, and project file discovery APIs for Blood embedders. ([#16](https://github.com/mjackson/tsb/pull/16))

  New public types and functions (`FsResolver`, `FsResolvedModule`, `new_fs_resolver`, `fs_resolve_module`, `fs_clear_cache`, `load_tsconfig`, and `discover_project_files`) expose cached disk resolution with `package.json` `exports`/`imports`/`typesVersions`, `@types/*`, `paths`, `rootDirs`, and `node_modules` symlink deduplication alongside full multi-level and array `extends`, npm package presets, and `${configDir}` path substitution. All disk-touching functions declare `needs { std.sys.Fs }` while existing pure in-memory APIs (`resolve_module`, `parse_tsconfig`, and friends) remain completely pure.

  ```rust
  let cfg = tsb.load_tsconfig("/workspace/app")?
  let files = tsb.discover_project_files(cfg)?
  let resolver = tsb.new_fs_resolver(cfg.resolution.clone())
  if tsb.fs_resolve_module(mut resolver, "/workspace/app/src/index.ts", "@acme/math/sub") is .Some(hit) {
      let target = hit.path
  }
  tsb.fs_clear_cache(mut resolver)
  ```

### Patch Changes

- A compiler option set to `null` is now accepted. As in TypeScript, it counts as not set and removes a value inherited through `extends`. ([#97](https://github.com/mjackson/tsb/pull/97))

- Include `undefined` in the inferred return type of a function which returns a value on some paths and reaches its end, or a bare `return;`, on others. ([16906db](https://github.com/mjackson/tsb/commit/16906db0527f837ab6e177f8d63e074b4e1850f6))

  Code which uses such a result without a check can now report errors it did not report before, as `tsc` does. The end is not reached after an exhaustive `switch`, an endless loop, a call to a function declared to return `never`, or an assertion such as `invariant(false)`. Functions with only bare `return;` statements now infer `void`.

  A variable which one function narrows no longer stays narrowed in the next one, and a function starts from the declared type of an outer variable which is assigned again later.

- Align ambient `.d.ts` export contexts, module augmentation classification, and member declaration binding with TypeScript 7.1.2. External-module `.d.ts` files without explicit `export {}` or `export =` declarations now implicitly export top-level declarations while keeping imports, `declare global`, and quoted ambient module declarations local, files referencing `import.meta` are recognized as external modules, and JSDoc dotted `@typedef` namespaces and `declare global` blocks classify instantiated vs. type-only modules accurately. Private identifiers outside classes, `override` constructor parameter properties, optional object-literal methods, signed numeric computed property keys, non-exported anonymous `default` declarations, and missing-name parameter or `catch` bindings now bind matching TypeScript. ([4b931c6](https://github.com/mjackson/tsb/commit/4b931c6d2790f1b03706658d5699c56ce2031307))

- Align downleveled JavaScript emit for private class fields, private methods and accessors, auto-accessors, static blocks, and class expression static initializers with TypeScript. Private members now use lexically scoped `WeakMap` and `WeakSet` storage with exact temporary variable scoping, supporting nested class shadowing, `#x in obj` brand checks, compound and logical assignments, prefix and postfix updates, private calls, tagged templates, and `new obj.#m()`. ([2d5f81a](https://github.com/mjackson/tsb/commit/2d5f81a01309c5aa6df3f225b5582a2672bc0427))

  Downleveled static blocks, static field initializers, and class expressions now rewrite static `this` and `super` references via `Reflect.get` and `Reflect.set` while respecting nested function and class boundaries, hoist non-inlineable computed property keys, preserve quoted `"constructor"` methods, emit `__setFunctionName` for named class expressions, and wrap legacy decorators that reference private members in static initialization blocks.

- Align CommonJS module detection, `exports` / `module.exports` / `Object.defineProperty` export binding, and top-level JSDoc `@typedef` export promotion in JavaScript files with TypeScript 7.1.2. CommonJS indicators (`require`, `exports[key]`, `module.exports`, and `Object.defineProperty` on `exports` or `module.exports`) now apply only to JavaScript files without ES module syntax, top-level `@typedef` declarations are deferred so they are exported and promoted onto `export=` even when they precede the first CommonJS construct, and duplicate alias export assignments merge without false TS2300 errors. ([1dbcfd9](https://github.com/mjackson/tsb/commit/1dbcfd93cd0e571367132e765834b23ba65439a9))

- Align `.d.ts` declaration emit with TypeScript 7 for class members, function signatures, variables, enums, and ambient declarations. Initialized parameters preceding required parameters now omit `?` and include `| undefined` under `strictNullChecks`, unannotated setter parameters inherit types from matching getters, constructor overload implementations are omitted, non-late-bindable computed properties and disallowed modifiers (`public`, `override`, `async`, `import defer`) are stripped, inline `//` comments are removed from copied declarations, multi-declarator variable lists stay grouped, omitted array binding elements and destructuring parameter properties are supported, `using`/`await using` declarations emit as `const`, non-finite enum values (`NaN`, `Infinity`, `-Infinity`) are preserved, and `export =` expressions emit synthetic default declarations. ([de8a532](https://github.com/mjackson/tsb/commit/de8a5326e7d8891f8068b4193506e5ae011f4205))

- Align JavaScript `this` property assignment binding with TypeScript 7.1.2 across class constructors, methods, accessors, property initializers, static blocks, nested arrow functions, and object literal methods and accessors. Static `this` assignments now bind to static exports instead of instance members, literal and dynamic element accesses (`this["key"] = ...` and `this[sym] = ...`) bind matching member and late-bound assignment symbols, and replaceable `this` assignments yield to or are replaced by declared properties and methods without false TS2300 duplicate identifier errors. ([36f8ffd](https://github.com/mjackson/tsb/commit/36f8ffdf4c1068e97feee3a68701f83574a57b1a))

- Align JavaScript JSDoc reparsing with TypeScript for `@overload` signatures, `@satisfies` expression casts, braceless `@type` and `@satisfies` tags, `@type` on parameters, catch clauses, accessors, and return statements, `@return` on constructors, `@this` spans, and coexisting `@typedef`/`@callback` comments. ([83dd9ef](https://github.com/mjackson/tsb/commit/83dd9ef4817469f4946674af43232603fdf6271d))

- Align legacy decorator (`experimentalDecorators`) JavaScript emit with TypeScript 7. Class declarations with class or constructor-parameter decorators now emit `let C = class C { ... };` bindings with trailing `export { C };` or `export default C;` statements (and CommonJS `exports` updates), hoist and substitute internal self-reference class aliases (`var C_1;` and ES2022 `static { C_1 = this; }`), deduplicate getter/setter pair decorators, emit decorators on `declare` and `abstract` class properties, format `__decorate` arrays to match `tsc`, and erase invalid decorators on non-class targets. ([83f3016](https://github.com/mjackson/tsb/commit/83f3016d569c0919406cc416b488f4fd9bce441c))

- Align generic mapped type assignability and indexed-access relations with TypeScript so deferred mapped types compare optionality modifiers, contravariant key constraints, key remappings, and covariant template bodies structurally, and indexing into deferred mapped types substitutes the index type into the template body in both source and target positions. ([59e9085](https://github.com/mjackson/tsb/commit/59e90850542d1602581a6713ca98ab009de2356f))

- Align parser recovery and spans with TypeScript 7 for misplaced type predicates (TS1228), bare `super` expressions (including `super<...>` tagged templates), and JavaScript JSDoc modifier tags (`@public`, `@private`, `@protected`, `@readonly`, and `@override`) spanning through trailing comments in source order. ([d300f71](https://github.com/mjackson/tsb/commit/d300f710d49f6e3abd57bfee505d996b1a60c249))

- Resolve names that ambient modules re-export. `import { EventEmitter } from "node:events"` and other imports from modules that use `export * from`, `export * as ns from`, `export { name }`, or `export =` inside `declare module` no longer report a missing export, and the imported names have their real types instead of `any`. ([#69](https://github.com/mjackson/tsb/pull/69))

- Fixed class, interface and object members whose key is a `unique symbol`. The same member is now found however the symbol is written, for example `[inspect.custom]`, `[util.inspect.custom]` or an imported alias, two different symbols are never treated as the same key, and the symbol can be declared in a later file or ambient module. ([175e9e5](https://github.com/mjackson/tsb/commit/175e9e5703b57e6383f0006c05ae8f95c2320f47))

  `keyof` now returns the symbol instead of a string such as `"[custom]"`, so `Omit<T, typeof key>` removes the member and `Extract<keyof T, string>` leaves it out. Checking `value[ns.key]` also narrows it when `key` is a constant.

  Fixed mapped types over a key parameter, such as `{ [P in K]: T[P] }` with `K extends keyof T`, losing the `readonly` and `?` of `T`, and reading a `symbol` index signature with `T[symbol]`.

  Declaration files are now written for classes whose untyped property is keyed by a constant, and refer to unique symbols by name, for example `Omit<T, typeof key>` or `typeof Symbol.iterator`, instead of printing `unique symbol` in places where TypeScript rejects it.

  Fixed functions that return either a `unique symbol` or another value losing the symbol in their inferred return type, and `[key] as const` with a `unique symbol` that has an annotation.

- Fix false syntax errors on a parenthesized expression followed by `:` when an arrow function appears later, as in `a ? (b) : c ? () => 1 : d`. As in TypeScript, `case (b): return { k: 1 };` is now a syntax error, because `(b): return` reads as the start of an arrow function; write `case b:` instead. ([#39](https://github.com/mjackson/tsb/pull/39))

- Fix a syntax error on generic and `async` arrow functions whose parameter defaults contain a template with `${}` ([#39](https://github.com/mjackson/tsb/pull/39))

- Avoid exponential type-checking slowdowns on projects with large, mutually recursive interfaces such as `@types/node` or tRPC routers by tracking visited types when checking whether a type depends on a forward value declaration. ([4503795](https://github.com/mjackson/tsb/commit/4503795ed4ba127e51fa5b94e5bd0ba589776bc4))

- Report decorators in places that do not allow them, such as parameters without `experimentalDecorators`, method overloads, functions and object types (TS1206, TS1249), and decorators on both accessors of a property (TS1207) ([#98](https://github.com/mjackson/tsb/pull/98))

- Report type errors alongside syntax errors from the Blood `check` API instead of skipping a file that fails to parse ([#79](https://github.com/mjackson/tsb/pull/79))

- Preserve conditional type narrowing across deferred constraint checks, resolve base constraints for array and tuple `length` indexed accesses, variadic tuples, and conditional type sources, and defer type argument constraint checks while reading type parameter defaults. This fixes false-positive `TS2344` errors in generic type definitions such as conditional helper types in `.d.ts` files, `T["length"]` bounds, variadic tuple arguments, and cross-file type parameter defaults. ([#130](https://github.com/mjackson/tsb/pull/130))

- Contextually type rest parameters as tuples and `this` in function expressions from contextual signatures and property assignments (`obj.prop = function(...) { ... }`), including generic callback `this` parameters inferred from later arguments. Also fix optional chaining on non-nullable generic receivers adding spurious `undefined`, support `'prop' in this` narrowing with proper `this` restoration across conditionals, logical operators, and loops, narrow discriminated unions stored in indexed array or tuple elements such as `items[0].kind === 'text'`, and reduce mutual object subtypes in `??` and `||` expressions consistently with TypeScript. ([bf1dae9](https://github.com/mjackson/tsb/commit/bf1dae9826ff6f06bd3253c730f586c04bf5605e))

- Emit declarations for files with an unnamed `export default class` instead of failing with "Cannot emit a declaration", and use the imported name for such a class in inferred types ([#99](https://github.com/mjackson/tsb/pull/99))

- Downlevel ES2017 `async` functions, methods, and arrow functions to `__awaiter` and ES2015 generator functions with `yield` when targeting below ES2017, including operator precedence parenthesization, non-simple parameter forwarding, lexical `this` and `arguments` capture, `super` property and element access helpers, and colliding `var` hoisting to match TypeScript 7.1.2 emit. ([d1a8c10](https://github.com/mjackson/tsb/commit/d1a8c1084fe7ca62fcaa5eaaa9db770cf1fad08f))

- Downlevel exponentiation (`**`) and exponentiation assignment (`**=`) expressions to `Math.pow(...)` when targeting ECMAScript versions earlier than ES2016, hoisting temporary variables to preserve single evaluation for property and element access targets while leaving ES2016 and later targets unchanged. ([#128](https://github.com/mjackson/tsb/pull/128))

- Remove names that only refer to types from emitted `export { ... }` lists, `export default` and `export =`, including re-exports through several files, so the JavaScript no longer asks a module for an export it does not have. ([#41](https://github.com/mjackson/tsb/pull/41))

- Align generated CommonJS `require(...)` variable names with TypeScript 7.1.2 by deriving deterministic identifier names from module specifier basenames (such as `foo_bar_1`, `defines_js_1`, and `pkg_1`), incrementing suffixes to avoid collisions with file identifiers, literals, and generated helper variables, binding pure namespace imports (`import * as ns`) directly to their local name, and emitting `var` for `export { ... } from` re-exports. ([9af0cb7](https://github.com/mjackson/tsb/commit/9af0cb76bd94bbd710d0d8ebd537a60a62724b32))

- Match TypeScript JavaScript emit for namespace variable exports, nested namespace declarations, and inlined const enum values by emitting unparenthesized comma-separated namespace variable assignments (keeping parentheses only for leading object destructuring), using `let` for nested namespaces while keeping `var` for top-level and top-level dotted namespaces, avoiding duplicate declarations when merging with earlier variables, and omitting redundant parentheses around inlined const enum literals unless required by operator precedence or token boundaries. ([eec5e31](https://github.com/mjackson/tsb/commit/eec5e319be22e3d6e284a9e8530a3aa45484e50c))

- Emit TypeScript-compatible namespace IIFE parameter names (`(function (M) { ... })` instead of synthetic `__tsb_ns*` names), disambiguating with `_1`, `_2`, ... only when a local value, exported value, or alias inside the namespace shadows its name. ([bb0294e](https://github.com/mjackson/tsb/commit/bb0294e079c5bab70a54c44595d1c87faa47d990))

- Downlevel ES2018 object literal spreads (`{ ...a, b }`) and JSX spread attributes (`<Comp {...props} />`) to `Object.assign` when targeting below ES2018, and flatten first-level inline object literal spreads in JSX attributes when `__proto__` is absent to match TypeScript 7.1.2 emit. ([e95df7d](https://github.com/mjackson/tsb/commit/e95df7dd2dc2a3d705003ed0be6268f789335eed))

- Align `"use strict";` directive prologue emission with TypeScript 7.1.2. Project emit now always adds `"use strict";` for scripts and CommonJS files (including when `strict` or `alwaysStrict` is `false` or when a `.cts` file has no static imports), omits it for ES modules including files that receive automatic JSX runtime imports, and preserves an existing leading `"use strict"` or `'use strict'` directive without duplicating it or moving generated module headers ahead of it. ([#133](https://github.com/mjackson/tsb/pull/133))

- Fix CommonJS output of JavaScript files written without semicolons, where a statement starting with an imported name could be joined to the line before it as a call ([#60](https://github.com/mjackson/tsb/pull/60))

- Report a name, expression or type that is missing at the end of a file right after the last token, as tsc does, and stop adding a second error for an unfinished conditional expression ([#88](https://github.com/mjackson/tsb/pull/88))

- Erase `import type x = require("...")` and `import x = require("...")` declarations that are only used as types, so CommonJS output no longer loads those modules at runtime, and keep the import of the JSX factory when `jsx` is `preserve` ([#47](https://github.com/mjackson/tsb/pull/47))

- Fix conditional types that use `infer` when the tested type is `any`. `Parameters<any>` is now `unknown[]`, so arrays are assignable to it, and `any extends unknown ? A : B` is `A`. An `infer` type that collects rest parameters or rest elements is now always treated as an array, wherever it appears in the pattern. The rest of a `readonly` tuple is inferred as a mutable tuple, also for rest parameters, and `Parameters` of a generic function uses the constraints of its type parameters, or `unknown`. `Partial<object>` and similar mapped types over `object` or a primitive are now that type itself. ([#53](https://github.com/mjackson/tsb/pull/53))

- Emit valid JavaScript for `await using` declarations when the target does not support them ([#50](https://github.com/mjackson/tsb/pull/50))

- Match TypeScript 7.1.2 expando property binding for function, class, and empty object literal initializers, element-access and late-bound `@assignment` keys, chained JavaScript property assignments, container-scoped lookups, and `Object.defineProperty` calls ([95090cf](https://github.com/mjackson/tsb/commit/95090cf03ba677b02048be493cb52959f8cac92e))

- Do not count a byte order mark at the start of a file as a character: columns on the first line are no longer one too high, and the mark is not copied into the output. ([#100](https://github.com/mjackson/tsb/pull/100))

- Publish CommonJS exports where each value is defined, like tsc, so that modules in an import cycle read `undefined` for a value that is not ready instead of throwing `Cannot access 'A' before initialization` ([#78](https://github.com/mjackson/tsb/pull/78))

- Fix false `TS2448` and `TS2454` errors in class field initializers which read a variable of the enclosing file, including destructured and rest variables, and infer the type of such fields instead of `any`. ([#57](https://github.com/mjackson/tsb/pull/57))

  Instance field initializers and parameter defaults can now also read variables declared later in the file, as in `tsc`.

  A class field whose initializer has an error is now declared as `any` instead of stopping declaration output.

- Fix JavaScript emit for class fields when targeting pre-ES2022 runtimes: lower public class fields and parameter properties with `Object.defineProperty` when `useDefineForClassFields` is enabled, emit `super(...arguments)` in synthesized derived constructors (excluding `extends null`), emit trailing `export default` statements for default-exported classes with downleveled static initializers, and avoid overlapping erase edits on decorated fields. ([#131](https://github.com/mjackson/tsb/pull/131))

- Fix false `TS2339` errors in class members without type annotations that read a value through a namespace import, `import x = require()`, or a namespace, or that use a class declared later or in a file that imports this one. ([#101](https://github.com/mjackson/tsb/pull/101))

- Keep an unnamed `export default` function or class in CommonJS output apart from the statement after it. A following call of an imported function called the exported class or function instead, and other statements could fail to parse ([#78](https://github.com/mjackson/tsb/pull/78))

- Tell comparisons from type arguments the way TypeScript does, so `a < b ? c : d > (e)`, `a ? b < c : d > (e)`, and `a<b>=c` are comparisons, and accept `f<<T>(x: T) => T>(y)`, `f?.<T>(x)`, and a static class member named `static`. `--transpile` now reads `.js`, `.jsx`, `.mjs`, and `.cjs` files as JavaScript, so it no longer erases comparisons such as `x < y[0] > (z)` or drops unused imports from them, and a regular expression on the line after `yield` is no longer read as a division. ([#18](https://github.com/mjackson/tsb/pull/18))

- Emit `Object` in decorator metadata for interfaces and other types without a runtime value, instead of importing a name that does not exist, and describe type aliases, enums, unions and qualified names like tsc ([#54](https://github.com/mjackson/tsb/pull/54))

- With `experimentalDecorators`, apply the decorators of instance members before those of static members, and both after all static fields and blocks ([#83](https://github.com/mjackson/tsb/pull/83))

- Fix false `TS2344` and `TS2322` errors when a generic `Extract`, `Exclude`, or conditional type is used where its possible results are allowed, such as passing `Extract<keyof T, string>` to a type parameter that extends `string`. ([#51](https://github.com/mjackson/tsb/pull/51))

- Fix `.d.ts` declaration emit for module and namespace export structure, `export {};` scope markers, and unused import elision. Modules with `export =`, `export default`, `export { ... }`, `declare module "..."`, or `declare global` no longer receive spurious `export {};` markers, while external modules whose imports are all elided retain `export {};` so they stay modules. Unused import declarations, unused import bindings, and unreferenced private declarations inside namespaces are now elided, redundant `export` modifiers inside ambient modules and namespaces are stripped, and copied declaration statements end with semicolons. ([21199a2](https://github.com/mjackson/tsb/commit/21199a2b55a8ed3befa035d39511b9def8b9932b))

- Fix duplicate index signature checks (`TS2374`) to compare resolved, distributed key types across merged declarations instead of treating every non-numeric index signature as `string`. Distinct `string`, `number`, `symbol`, union, and template literal index signatures (such as ``[key: `foo${string}`]`` alongside `[key: string]` or `[key: symbol]`) no longer trigger false-positive `TS2374` errors, while genuine duplicates within a declaration or across merged interfaces and classes continue to report `TS2374` with the conflicting key type name. ([#132](https://github.com/mjackson/tsb/pull/132))

- Resolve exported import aliases such as `export import A = B.C` within their own file, let a global or outer name be used when an import of the same name has no matching meaning (`import { Event } from "./types"` next to `new Event("x")`), and keep the `require` of an `import x = require()` that only an exported alias uses ([#77](https://github.com/mjackson/tsb/pull/77))

- Fixed `typeof fn` references inside interfaces and type aliases losing their function type and becoming `any` when another namespace or nested block is prepared before the function declaration is published. Generic function properties such as `vi.fn` no longer report spurious TS2347 errors depending on import order. ([0d63b6d](https://github.com/mjackson/tsb/commit/0d63b6dc20c0aa353a07643b267d2a53b61cab60))

  Fixed generic type argument inference when passing an overloaded function, callable object, or callable intersection to a callback parameter such as `Promise.prototype.catch(noop)`. Inference now reads the last matching call or construct signature, matching TypeScript.

- Fix type checking that never finished when an interface or class extended a DOM interface such as `Element` after a global declaration had merged with it, and stop rejecting valid overrides of overloaded generic methods such as `closest` ([#111](https://github.com/mjackson/tsb/pull/111))

- Resolve `instanceof` narrowing and inferred `instanceof` type predicates from the right-hand side constructor's value type (via its non-`any` `prototype` property or construct signatures) instead of looking up the identifier in type space. This fixes false errors with `instanceof globalThis.X`, qualified constructors like `ns.C`, and typed constructor variables, and avoids wrongly narrowing with non-constructor or `any`-typed values. ([#121](https://github.com/mjackson/tsb/pull/121))

- Fix false "Property does not exist" errors in checked JavaScript classes that create members by assigning to `this`, such as `this.count = 0` in a constructor or method. These members now have the type of the values assigned to them, so misusing one is reported. Declaration files emitted for those classes list the members too. A type that comes from another module is written as an `import("...")` type there. ([#29](https://github.com/mjackson/tsb/pull/29))

- Fix parsing of a statement that starts with `(` or `[` on the line after an arrow function, of a line break after `get`, `set`, or `static` in a class, and of `f<a>(b)` in JavaScript files, which is now read as two comparisons. Report `super` without an argument list or member access, and `?` after a rest element in a tuple type. ([#34](https://github.com/mjackson/tsb/pull/34))

- Fix type checking of homomorphic mapped types over arrays and tuples and deferred mapped types assigned to `object`. Homomorphic mapped types and built-in utilities (`Partial`, `Required`, `Readonly`) now preserve and transform `readonly`, optionality (including under `exactOptionalPropertyTypes`), rest/variadic elements, unions, and intersections on concrete and constrained generic array/tuple types, and deferred mapped types are now recognized as assignable to `object` while concrete instantiations over primitives remain rejected. ([8ca0361](https://github.com/mjackson/tsb/commit/8ca0361da08c6ed673925326f8a83203035ca7cd))

- Export the class returned by its decorators from a namespace, instead of the undecorated one ([#84](https://github.com/mjackson/tsb/pull/84))

- Emit enums declared inside functions, blocks and `switch` clauses instead of failing, and give enum members that refer to other enums their values, including numbering of the members after them and no reverse mapping for strings. `const enum` declarations in `else`, loop bodies and `switch` are now inlined as well ([#65](https://github.com/mjackson/tsb/pull/65))

- Fix a false "not assignable to the same property in base type" error when a class or interface redeclares an optional member of its base with `undefined` in its type, such as `a: string | undefined` over `a?: string`. The check still applies with `exactOptionalPropertyTypes`. ([#43](https://github.com/mjackson/tsb/pull/43))

- Fix a false "This expression is not callable" error for optional calls of a value whose type is a function type alias, such as `onError?.(e)` where `onError` is declared as `Handler | undefined` or `onError?: Handler`. ([#86](https://github.com/mjackson/tsb/pull/86))

- Fix errors that were missing in projects large enough to be checked in parallel. For example, a class that does not implement an inherited abstract member was not reported there. ([#110](https://github.com/mjackson/tsb/pull/110))

- With `experimentalDecorators`, run parameter decorators instead of leaving them in the output, and stop reporting TS2369 for them on methods ([#85](https://github.com/mjackson/tsb/pull/85))

- Fix "possibly null" and "possibly undefined" errors to match TypeScript for expressions without a simple dotted name. `this.x.y` and `items[0].id` now report TS2531, TS2532, or TS2533 with "Object is possibly 'undefined'", and `a?.b.c` is named as `a.b` instead of repeating the source text. Errors about `unknown` values follow the same rule, so `items[0].id` reports TS2571. ([#33](https://github.com/mjackson/tsb/pull/33))

- `--rootDir` accepts an absolute path, and an `outDir` or `declarationDir` outside the current directory, such as `"../out"`, no longer fails with "no TypeScript inputs found". Source maps for such outputs name the right source file. `exclude` in a shared configuration outside the project folder is no longer ignored. `-p` and `-b` accept a symlink to a project folder. ([#120](https://github.com/mjackson/tsb/pull/120))

- Stop reporting errors inside `.d.ts` files under `skipLibCheck` when a type parameter's default does not satisfy its constraint, and stop reporting unused `@ts-expect-error` comments in skipped `.d.ts` files and in JavaScript files that are not checked. ([#28](https://github.com/mjackson/tsb/pull/28))

- Emit valid modules for files that combine a top-level `using` declaration with imports or exports on targets without `using` ([#63](https://github.com/mjackson/tsb/pull/63))

- Fix a false syntax error on a member named `is` after a line that ends in a type, such as `a: undefined` followed by `is?: string`. Type predicates about a parameter are now accepted only as return types. ([#108](https://github.com/mjackson/tsb/pull/108))

- Fix `noUncheckedIndexedAccess` adding `undefined` to type-level indexed access types such as `T[K]`, `Record<string, number>[string]`, and `T[number]` while preserving `undefined` on expression-level reads from index signatures, arrays, strings, and out-of-bounds tuple rest elements. ([65eb9f1](https://github.com/mjackson/tsb/commit/65eb9f10a45071501f2309d1cd1b2ebc646b8fb4))

- Infer a type parameter from every union member that the other parts of its type don't match. `promise.then(x => x ? user : undefined)` no longer reports an error and gives `User | undefined`, and for `declare function f<T>(x: T | null): T`, passing `string | number | null` gives `string | number`. Several literals inferred for one type parameter now join into a union, literals in an array argument keep their types for a parameter like `K extends keyof T`, and an inferred type that breaks its constraint is reported or makes the next overload apply. When the declarations alone tell what a call returns, an overloaded call given that call, such as `Buffer.from(JSON.stringify(x))`, now picks its overload by it. Strings and template literals no longer pick an overload that takes `Uint8Array` or another generic library type, or are refused by a type such as Node's `BinaryLike`. Without `strictNullChecks`, an inferred `null` or `undefined` is now `any`, so `useState(null)` accepts any value. An overload whose type names a variable, such as `K extends keyof typeof icons`, no longer hides the other overloads of its function. A function whose signature names itself, such as `function log(x: string): typeof log`, is now declared that way in `.d.ts` files instead of as `any`. Calling a generic function again through that type, as in `reg('a', 1)('b', 's')`, or from its own body infers its type parameters afresh. With the ES2017 library or later, `Uint8Array` without a type argument now also covers `SharedArrayBuffer`, as in TypeScript, so `new DataView(shared)` is accepted and passing a plain `Uint8Array` where `Uint8Array<ArrayBuffer>` is needed is reported. A literal that a callback returns keeps its type when the constraint is computed, as in `K extends Exclude<Color, 'blue'>`, a literal that an async callback or generator returns also keeps its type, as in `run(async () => 'ok')` for `T extends 'ok' | 'err'`, and an array or tuple whose items have large generic types, such as `[TextSchema, NumberSchema]` for `Schema[]`, is no longer refused. ([#66](https://github.com/mjackson/tsb/pull/66))

- Check the members and bodies of `export default class { ... }` like those of a named class, and report a class declaration that has no name and is not a default export. ([#48](https://github.com/mjackson/tsb/pull/48))

- Give an unnamed `export default class` in an ES module a name when lowering moves its decorators, static fields, static blocks or private members out of the class, instead of dropping them or writing invalid code ([#96](https://github.com/mjackson/tsb/pull/96))

- Dispose values declared with `using` or `await using` in `for` loop heads on targets without `using`, instead of printing the declaration unchanged ([#62](https://github.com/mjackson/tsb/pull/62))

- Report the same errors on every run of a large project, whatever the number of worker threads. ([#116](https://github.com/mjackson/tsb/pull/116))

  Worker threads reused what they had learned from one file while checking the next, so the errors in projects such as valibot, zod and type-fest changed with the way the files were scheduled.

- Fix a syntax error on `in` inside parentheses, brackets, braces and function bodies in a `for` loop initializer ([#42](https://github.com/mjackson/tsb/pull/42))

- Fix false-positive type-checking errors across function assertions, generic overloads, union mapped utilities, discriminated union object literals, array subinterfaces, `Awaited<NoInfer<T>>`, namespace generic interfaces, evolving `let` variables, and self-referential object literals. ([a950f2d](https://github.com/mjackson/tsb/commit/a950f2de8d888beed63ba20aa656a623e4f6c6ec))

  Unions of function types can now be asserted to a combined function signature when their signatures overlap without reporting TS2352, generic overload return checks properly erase signature type parameters to avoid false TS2394 errors, `Pick` and `Omit` preserve common properties of union types, and object literals with union-typed discriminant properties are checked against each matching member of a discriminated union.

  Interfaces that extend `Array<T>` (such as `RegExpExecArray`) are now assignable to mutable `T[]` targets, `Awaited<NoInfer<T>>` unwraps `NoInfer` and is assignable to `T`, generic interfaces declared inside plain namespaces complete before dependent type aliases and functions are checked, unannotated `let` variables evolve their flow type across assignments and nullish-coalescing assignments (`??=`), and arrow functions inside object literals can reference the object variable without triggering a spurious TS7022 circularity error.

- Fix type-checking, parsing, and declaration-emit compatibility across distributive conditional types, callable intersections, generic rest parameters, semicolon-less ternaries, namespace interfaces, and `switch` blocks. Re-instantiating a distributive conditional type with another type parameter now preserves distribution over the new parameter, generic inference and contextual callback typing now traverse callable intersections, generic rest parameters like `<E extends T[]>(...args: E)` check arguments against element type `T`, arrow return-type lookahead stops at unmatched closing braces in semicolon-less ternaries, plain interfaces inside namespaces complete even when a sibling interface is generic, `switch` narrowing recognizes exiting block clauses, and `.d.ts` emission properly quotes non-identifier property names and formats large inferred object types without truncation. ([61dad0e](https://github.com/mjackson/tsb/commit/61dad0ed36134fa1e0cfb1f720cdcc8d6c81e4d6))

- Fix type-checking compatibility across generic inference, overload resolution, union/intersection operations, mapped keys, hoisted functions, and tail-recursive conditional types. Optional parameters now compare contravariantly against `T | undefined`, variadic tuple inference handles empty rest tails and range-checked `length` properties, deferred mapped types filter keys against their target key set, forward-referenced unannotated function declarations resolve their inferred return types, `.bind()` preserves callable overload sets, and tail-recursive conditional aliases evaluate iteratively with a per-root instantiation budget. ([88c6003](https://github.com/mjackson/tsb/commit/88c6003739e44a5c42654bfeb79ebc169875d7d5))

- Fix false-positive type-checking errors across deferred indexed access types (`T[K]`, `Obj[K]`), `symbol` index signatures, property and optional-chain narrowing, discriminated union tags containing `any`, overload predicate callback filtering, and explicit `never`-returning calls. ([1616438](https://github.com/mjackson/tsb/commit/161643896dd7e98d1284cc6024c156f087c7fcfa))

- Fix false-positive type errors when checking nested indexed-access constraints over lazy generic interface unions and variadic tuples, improve overload resolution for template, conditional, binary, unary, and parenthesized arguments, honor default type parameters and earlier inferred type arguments in generic calls, contextually type variadic tuple array literals, and resolve symlinked `node_modules` packages in `tsconfig.json` `extends`. ([eaec9eb](https://github.com/mjackson/tsb/commit/eaec9ebfc65304d339dc2321127f4b126bf671f7))

- Fix module augmentation, declaration visibility, overload selection, and syntax-recovery compatibility. Module augmentations now merge through re-exported symbols and are no longer pruned in `node_modules` declaration files, `declare global` blocks complete nested namespace interfaces during declaration preparation, `/// <reference types="..." />` resolves peer type packages from real symlink targets inside `node_modules`, `export =` assignments merged with a namespace expose namespace members for named imports, own call signatures take precedence over inherited signatures when called with `any`, `export default` of a type-only declaration no longer reports spurious `TS2693`, exported types from external modules no longer trigger false-positive `TS4023` during declaration emit, and semantic checks continue after recoverable lexical literal errors. ([54c7a50](https://github.com/mjackson/tsb/commit/54c7a5054607627878d931949f85699fe0715468))

- Fix false-positive type-checking errors in intersection indexed access, conditional type parameter refinement and `infer` scoping, union-intersection reduction, object truthiness and intersection narrowing, non-null assertions on generic/indexed types, overload preservation with default-parameter implementations, forward-declared `unique symbol` and explicitly typed arrow initializers, `instanceof` on generic classes, optional property assignment narrowing, and `switch` property-access fallthrough. ([3c1af3a](https://github.com/mjackson/tsb/commit/3c1af3adc3c4a5dcfe2ef09b01d4f262a85bc766))

- Fix false-positive type-checking errors in overloaded function assignability, mapped types over intersections with index signatures, and `NonNullable` indexed-access constraints. Assigning an overloaded function declaration to a single function signature now checks all overload signatures and materializes generic return types before relation checks, mapped types such as `{ [K in keyof T]: T[K] }` over intersections like `{ code: 'too_big' } & Record<string, unknown>` now preserve named properties alongside index signatures, and generic constraints over `NonNullable<T['prop']>['sub']` resolve through optional properties and union constraints. ([c9acb1d](https://github.com/mjackson/tsb/commit/c9acb1d947e38f096a36098df0e6db725bf71a03))

- Recover from syntax errors the way TypeScript does. A missing bracket, comma, or list element now reports the same errors at the same positions as `tsc` in many more cases. ([#102](https://github.com/mjackson/tsb/pull/102))

- Fix false-positive type-checking errors in type parameter default constraints, optional contextual callback parameters, aliased literal contextual properties, deferred generic call argument checking, and nested callable intersection calls. Dependent type parameter defaults no longer trigger spurious `TS2344` errors before sibling `extends` constraints are resolved, unannotated callback parameters contextually typed by optional signature parameters now include `undefined` under `strictNullChecks`, object literal properties preserve literal types through type aliases and union/intersection/conditional contexts, generic call arguments wait for later arguments and contextual return-type inference before assignability checks, and calling nested or lazy-shell intersections resolves their call signatures. ([388fb56](https://github.com/mjackson/tsb/commit/388fb5656e2e70d939fea12aaf4f73012d427354))

- `include` now takes only one of the files that differ in their extension, as TypeScript does: `a.ts` before `a.tsx`, `a.d.ts` and `a.js`. A second build of a project without `outDir` no longer fails with TS5055 because the first one left `a.d.ts` or, with `allowJs`, `a.js` next to `a.ts`. With `allowJs` and no `outDir`, a handwritten `a.js` next to `a.ts` is now overwritten, as TypeScript does. ([#118](https://github.com/mjackson/tsb/pull/118))

- Print each error once when an incremental build with errors still writes its output ([#59](https://github.com/mjackson/tsb/pull/59))

- Fix false "Expected 3 arguments, but got 2" errors on calls such as `new Promise((resolve) => setTimeout(resolve, 100))` with `@types/node`. When a call's rest parameter is inferred from a callback, overloads that would then need more arguments are skipped. ([#70](https://github.com/mjackson/tsb/pull/70))

- A JSDoc `@type` tag with a function type now types the whole function declaration or method in JavaScript files: its parameters, its return type and its type parameters. Before, `tsb` read the tag as the return type, reported implicit `any` parameters, and wrote the wrong declaration to `.d.ts` files. ([#105](https://github.com/mjackson/tsb/pull/105))

- Parse JSDoc `@implements`, `@extends`, and `@augments` tags with or without braces, keep `@implements` entries as `TypeReference` nodes inside a single `implements` heritage clause, and only attach `@extends`/`@augments` type arguments to matching non-`null` base classes. ([5c9e3d5](https://github.com/mjackson/tsb/commit/5c9e3d56eed43c4f4b94adbc92c13313d22fd75c))

- Read JSDoc in JavaScript files from the comment TypeScript uses. When several comments precede a declaration, only the last one describes it. A comment on the same line as the code before it, such as `class A { /** @type {string} */ name; }`, no longer describes the next declaration or member. ([#74](https://github.com/mjackson/tsb/pull/74))

- Treat a parameter with a default value as defined inside the function. `function f(a: string | undefined = "x") { a.length }` reported TS18048, and in JavaScript `/** @param {string} [x] */ function f(x = "a") {}` also reported TS1015. ([#106](https://github.com/mjackson/tsb/pull/106))

- Match JavaScript JSDoc `@param`, `@arg`, and `@argument` tags to parameters by name rather than by position, ignore backtick-quoted tags and nested qualified property names, support name-first `@param name {type}` and untyped optional `@param [name]` forms with accurate optional token spans, and attach JSDoc signature tags to expression-level functions, class property initializers, object property assignments, chained assignments, exports, and return statements. ([3af6362](https://github.com/mjackson/tsb/commit/3af63622d78b55ab9dbc308b1d5911e488397083))

- With `allowJs`, an `outDir` that is the source directory under another path no longer overwrites the source files, for example a path that differs only in case on a case-insensitive file system such as that of macOS, or a path that starts with `../`. `tsb` reports TS5055 as TypeScript does. `exclude`, and `outDir` and `declarationDir` when they are excluded by default, now ignore case on such a file system, and `tsb -b --clean` keeps files that are inputs of the project. An absolute `outDir` or `declarationDir`, or one that starts with `../`, is now excluded by default too, so a second build no longer takes the outputs of the first one as inputs. If `outDir` leads to the source files through a linked folder, `tsb` reports TS5055 instead of replacing a JavaScript source with its own output. With `incremental`, outputs are no longer deleted after a source file is renamed only in case. ([#117](https://github.com/mjackson/tsb/pull/117))

- `isolatedModules` and `verbatimModuleSyntax` now emit `const enum` declarations, and keep uses and re-exports of them, instead of inlining their values ([#46](https://github.com/mjackson/tsb/pull/46))

- Keep imports that are only used in class fields, static blocks, accessors and private members when those members are rewritten for an older target ([#45](https://github.com/mjackson/tsb/pull/45))

- Assigning between two versions of a large generic interface, such as `Buffer<ArrayBuffer>` to `Buffer` with recent `@types/node`, no longer fails with a false TS2322. ([#71](https://github.com/mjackson/tsb/pull/71))

  A generic interface that takes itself as a parameter after using its type parameter, such as `interface Column<T> { value: T; compare: (other: Column<T>) => number }`, is now invariant: assigning `Column<string>` to `Column<string | number>` reports TS2322. Interfaces that take another version of themselves, such as `Column<T[]>`, no longer get a false TS2322.

  Generic types that refer to themselves with their type parameters swapped, such as `interface Edge<A, B> { from: A; reverse: Edge<B, A> }`, now report TS2322 when either type argument is incompatible.

  Casting to a generic interface, such as `def as CatchDef` where `interface CatchDef<T = Schema> extends Def`, no longer reports a false TS2352 when its members were not read yet.

- Format template literal types and deferred string-mapping intrinsics (`Uppercase`, `Lowercase`, `Capitalize`, `Uncapitalize`) lazily under the type-printing budget instead of eagerly constructing their display strings during type instantiation, eliminating exponential string allocation and timeouts on deeply recursive conditional and template-literal type libraries such as `type-fest`. ([19bf5a7](https://github.com/mjackson/tsb/commit/19bf5a734e6249e9b23806bd208ddfd8603c320a))

- Emit cleaner JSX output that matches TypeScript: braced expressions are no longer wrapped in redundant parentheses, property names are only quoted when they need to be, attribute strings keep their original quote style, and generated strings escape non-ASCII characters. ([#23](https://github.com/mjackson/tsb/pull/23))

  ```tsx
  <Card title='Hi' count={n}>{name}</Card>
  // before: h(Card, {"title": "Hi", "count": (n)}, (name))
  // after:  h(Card, {title: 'Hi', count: n}, name)
  ```

  JSX text and attributes now decode every named HTML entity (such as `&hearts;` and `&mdash;`) instead of a handful, `attr={}` emits `true`, and spread children (`{...items}`) work with `jsx: "react-jsx"` and `"react-jsxdev"`. A `__proto__` attribute is now emitted as a plain property, as TypeScript does.

- Print generated CommonJS `require("...")` specifiers with double quotes, including `import x = require('...')` and specifiers rewritten by `rewriteRelativeImportExtensions`, to match `tsc`. Specifiers with unpaired surrogates keep them, and `rewriteRelativeImportExtensions` no longer rewrites `.d.mts`, `.d.cts` and `.d.<ext>.ts` specifiers. ([#25](https://github.com/mjackson/tsb/pull/25))

- Match imports against ambient modules with a wildcard, such as `declare module "*.svg"` and the ones in `vite/client`. Exact names and files win over patterns, and the pattern with the longest text before its `*` wins over the others. Imports from a module declared without a body, such as `declare module "*.txt"`, are `any`. ([#126](https://github.com/mjackson/tsb/pull/126))

- Fix global augmentations inside ambient modules and non-instantiated namespaces merged with variables. Type-only namespaces (such as `namespace console` merged with `var console: Console` inside `@types/node/console.d.ts`) no longer overwrite the variable's value type or report false `TS2403` / `TS2339` errors, and `global { ... }` blocks inside `declare module "..."` in script declaration files now merge and precomplete reliably regardless of file order or demand pruning. ([0a061d8](https://github.com/mjackson/tsb/commit/0a061d8f8550f431a846ba0b7adf90051cc7d29e))

- Collect the overloads of a global function from every file that declares it, so `ReturnType<typeof setTimeout>` and calls to `setTimeout` work in projects that use both the DOM library and `@types/node`. Trailing parameters that accept `void` can now be left out of a call, and `Partial` and `Required` of a tuple change its elements. ([8a28adb](https://github.com/mjackson/tsb/commit/8a28adb95a81c05e3f04cc6b26be1d5fddf406c1))

  A callback now takes its parameter types from all overloads or union members of the function type it is assigned to, and a callback that does not fit one overload moves on to the next. `call`, `apply` and `bind` use the last overload. A call can no longer choose the implementation of an overloaded class method. A spread tuple can pass an optional element to an optional parameter. Overloaded methods of a union of arrays, such as `reduce` on `A[] | B[]`, take elements of either type.

- Explain more missing semicolons as tsc does: misspelled keywords in statements and class members (TS1435), declarations without a name (TS1437, TS1438), and a missing `=` before a property initializer (TS1442) ([#89](https://github.com/mjackson/tsb/pull/89))

- Narrow optional-chaining receivers on equality, truthiness, and `typeof` checks (such as `close?.[0] === open[0]` and `frame?.maskedSrc === maskedSrc`) when the compared type rules out `undefined` or `null`, and narrow discriminated unions nested inside intersections when comparing discriminant properties against typed expressions or testing their truthiness. ([45faf58](https://github.com/mjackson/tsb/commit/45faf58bd5dabb519b9bf9163413b957f2fe544b))

- Normalize type declarations and signatures in `.d.ts` output to match TypeScript. Untyped interface, type literal, call, construct, method, index, accessor, mapped type, and ambient members now emit explicit `any` annotations (including `any[]` for untyped rest parameters and inferred shapes for untyped destructuring parameters), comma- or newline-separated interface and type literal members are terminated with semicolons, leading `|` and `&` operators are stripped from union and intersection types, and definite assignment assertions (`!`) are stripped from ambient declarations. ([2fd21fb](https://github.com/mjackson/tsb/commit/2fd21fb4a5b3fadba21d5a373309eebf4db2448f))

- Parse imports and exports named `type`, `as` or `from`, such as `import type from from "a"` and `export { type as as }`, a call signature on the line after `typeof x`, and types in a namespace named `keyof`, `unique` or `readonly`. Report an error for a reserved word as the local name of an import, such as `import { if } from "a"` ([#91](https://github.com/mjackson/tsb/pull/91))

- Parse JSX in `.js`, `.mjs` and `.cjs` files. As in tsc, `<T>value` starts an element in these files, and JSX without a `jsx` option gives TS17004. ([#75](https://github.com/mjackson/tsb/pull/75))

- Stop reporting grammar errors, such as misplaced modifiers, in a file that already has syntax errors ([#31](https://github.com/mjackson/tsb/pull/31))

- Report a repeated accessibility modifier (`public public x`) as TS1028 instead of TS1030, and stop reporting more grammar errors, such as `await` outside an async function, in a file that already has syntax errors ([#87](https://github.com/mjackson/tsb/pull/87))

- Report `TS2301` and `TS2844` when an instance field refers to a name which its constructor also declares, unless class fields are emitted natively (`target` ES2022 or later with `useDefineForClassFields`). ([#81](https://github.com/mjackson/tsb/pull/81))

- An output that would overwrite an input file, or that two inputs would write, is now reported as in TypeScript (TS5055, TS5056) with exit code 2. The other files are still written. Before, `tsb` stopped with exit code 3 and wrote nothing. ([#113](https://github.com/mjackson/tsb/pull/113))

- Fix missing inherited members when an interface extends a forward-declared or cross-file generic type alias. Previously, type arguments on uncompleted alias base types were dropped during preparation and derived interfaces missed inherited properties, causing false missing-property and excess-property errors in downstream types and expressions. ([c025b40](https://github.com/mjackson/tsb/commit/c025b402b9e27354eba240b05e4f424f2d83ba19))

- Improve type-checking and build scalability on large multi-file codebases with zero-clone parallel checker overlays, expanded parallel checking of settled modules, variance and generic shell fast paths, lazy library deferral, and faster artifact writes, reducing wall time and memory usage across large real-world projects while fixing false-positive diagnostics in generic inference and heritage checking. ([6034d4b](https://github.com/mjackson/tsb/commit/6034d4b5ce34d79528c0ce570aa8723b01486998))

- Resolve the compiler-provided `BuiltinIteratorReturn` intrinsic type according to `strictBuiltinIteratorReturn` (inheriting from `strict`), and support `strictBuiltinIteratorReturn` in `tsconfig.json` and CLI flags. This fixes false-positive property and index access errors on built-in iterators such as `String.prototype.matchAll()` and normalizes unions containing type aliases to `any`, `never`, `unknown`, `null`, or `undefined`. ([#134](https://github.com/mjackson/tsb/pull/134))

- Support leading `// @ts-nocheck` and `// @ts-check` file directives across TypeScript and JavaScript files, and support the `--noCheck` CLI flag and `compilerOptions.noCheck` setting in `tsconfig.json`. Semantic diagnostics (including unused `@ts-expect-error` directives) are suppressed when checking is disabled for a file or project, while syntax and declaration emit diagnostics continue to be reported. ([#127](https://github.com/mjackson/tsb/pull/127))

- Report only syntax errors when any file in the program fails to parse, as `tsc` does ([#59](https://github.com/mjackson/tsb/pull/59))

- Synthesize `import("...").Type` qualifiers and retain local default, aliased, and namespace imports for inferred cross-file types in emitted `.d.ts` files instead of leaking bare out-of-scope names. ([d62f570](https://github.com/mjackson/tsb/commit/d62f570a11b80274a850929e9bd38624bd75a960))

- Parse generic arrow functions with a `const` type parameter in `.tsx` files ([#73](https://github.com/mjackson/tsb/pull/73))

- Report type-only imports and exports used as values more accurately. TS1362 is now reported for names exported with `export type`, including through `export type *`, and TS1361 now covers class `extends` clauses, computed property names and `import type x = require()`. Imports merged with a local value of the same name are no longer rejected. Names declared with `export import X = N.Y` can now be listed in the same file's `export { X }`. ([#35](https://github.com/mjackson/tsb/pull/35))

- Packages found through `typeRoots` or `node_modules/@types` now ignore `package.json` `exports`, as in TypeScript, and names such as `lib/sub` use the `package.json` in that folder. A `typeRoots` entry that is a file is skipped, and a `package.json` that starts with a byte order mark is read. ([#40](https://github.com/mjackson/tsb/pull/40))

- Report TypeScript syntax in `.js` files, such as type annotations, `interface` and `import type`, and remove it from the emitted JavaScript. ([#61](https://github.com/mjackson/tsb/pull/61))

- Unify generic function signature type parameters during assignability and identity checks so type-level equality idioms like `IsEqual<A, B>` accurately distinguish `readonly`, optional, `any`, `unknown`, `never`, tuple/array, and intersection types, and generic function assignments enforce correlated parameters, constraints, and higher-order variance. ([409cb75](https://github.com/mjackson/tsb/commit/409cb7554846ad32a102e7674939f7f3b243a883))

- Report TS2688 for unresolved `/// <reference types="..." />` directives in in-memory programs. Directives can now name relative files, still find packages in `node_modules` when `typeRoots` is set, and no longer load a package's `index.ts`. Scoped names in directives and in tsconfig `types` now resolve to `@scope/name` under custom `typeRoots`, instead of only `scope__name`. ([#24](https://github.com/mjackson/tsb/pull/24))

- Let calls omit arguments of a JavaScript function that has no parameter types. ([#56](https://github.com/mjackson/tsb/pull/56))

- Fix `noUnusedLocals` reporting declarations and imports that are only exported with `export { name }`, and resolve a name used inside a declared module or namespace past an `export { x as name }` in it. ([#44](https://github.com/mjackson/tsb/pull/44))

- Report TS2559 when a string, number or other primitive is assigned to a type whose properties are all optional and that shares none of them. Overloads such as `readFileSync(path, "utf8")` now skip an options object that cannot match and pick the signature that takes the encoding. ([#68](https://github.com/mjackson/tsb/pull/68))

## v0.1.0

### Minor Changes

- Initial public release of `tsb` (`@mjackson/tsb`), a native TypeScript compiler written in Blood targeting TypeScript 7.1.2 (`tsgo`) compatibility, with standalone PGO-optimized binaries for `darwin-arm64`, `linux-x64`, and `linux-arm64` distributed via GitHub Releases and npm. ([a6ec821](https://github.com/mjackson/tsb/commit/a6ec821f660a97d8dba63fbcc7fd1536c679f946))
