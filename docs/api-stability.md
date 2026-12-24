# API Stability & Versioning Policy

`tsb` follows Semantic Versioning (`MAJOR.MINOR.PATCH`) for its command-line
interface and public Blood compiler package APIs.

## Release stability guarantees

- **`0.x` releases:** Minor releases may refine internal Blood structs and add
  CLI flags; documented CLI behaviors, exit codes (`0`, `1`, `2`, `3`), and
  reproducible archive layouts remain backward-compatible across patch versions.
- **`1.0+` releases:** Breaking changes to documented CLI flags, diagnostic
  exit codes, or public Blood APIs require a major version bump and at least
  one minor release cycle of deprecation warnings.

## Public Blood API surfaces

The following entry points form the supported Blood embedding API for external
tooling, build systems, and future editor/LSP integrations:

1. **Single-file compilation & front-end (`src/compiler.blood`, `src/emit/modern.blood`, `src/syntax/`, `src/binder.blood`):**
   - `compile(source: str) -> Output fails { Unsupported }`
   - `transpile(source: str, options: EmitOptions = EmitOptions {}) -> JavaScript fails { Unsupported }`
   - `scan(mut s: Scanner, text: str) -> Token`
   - `parse(source: str, options: ParseOptions = ParseOptions {}) -> Parsed fails { Unsupported }`
   - `bind_file(text: str, file: Parsed, options: BindOptions = BindOptions {}) -> Bindings`
2. **Multi-file program checking (`src/program.blood`, `src/program/packages.blood`):**
   - `new_program(move resolution: ResolutionOptions = ResolutionOptions {}) -> Program`
   - `add_source(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
   - `add_library(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
   - `add_package_json(mut program: Program, path: str, move json: str) fails { std.json.Bad }`
   - `check_program(mut program: Program, options: CheckOptions, trace_types: bool) -> Vec<Checked>`
3. **Read-only semantic query API (`src/semantic.blood`):**
   - `check_program_semantic(mut program: Program, options: CheckOptions = CheckOptions {}) -> SemanticProgram`
   - Query helpers (`semantic_node_text`, `semantic_symbol_declarations`,
     `semantic_scope_locals`, `semantic_reference_at`, `semantic_type_at`,
     `semantic_type_of_node`, `semantic_symbol_type`, `semantic_widen_type`,
     `semantic_type_name`) and intrinsic type constants (`TYPE_BAD`..`TYPE_OBJECT`)
     for inspecting resolved symbols, inferred types at source spans, and
     diagnostics without mutating compiler internals — designed as the
     foundation for external language servers, linters, and documentation
     generators.

Internal modules (`src/checker/*`, `src/emit/*`, `src/project/*`) are private
to the `tsb` namespace (`priv`) and may change without notice between releases.
