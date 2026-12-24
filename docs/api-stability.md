# Appendix B: Blood API & Versioning

`tsb` follows Semantic Versioning (`MAJOR.MINOR.PATCH`) for its CLI and public
Blood compiler APIs.

## Versioning policy

- **`0.x` releases:** Minor releases may refine internal Blood structs and add
  CLI flags. Documented CLI behaviors, exit codes (`0`, `1`, `2`, `3`), and
  release archive layouts remain backward-compatible across patch versions.
- **`1.0+` releases:** Breaking changes to documented CLI flags, exit codes, or
  public Blood APIs require a major version bump and at least one minor release
  cycle of deprecation warnings.

## Public Blood API surfaces

External Blood tooling, build systems, and language servers can embed `tsb`
through three supported API layers.

### 1. Single-file front end & transpilation
Defined in `src/compiler.blood`, `src/emit/modern.blood`, `src/syntax/`, and
`src/binder.blood`:

- `compile(source: str) -> Output fails { Unsupported }`
- `transpile(source: str, options: EmitOptions = EmitOptions {}) -> JavaScript fails { Unsupported }`
- `scan(mut s: Scanner, text: str) -> Token`
- `parse(source: str, options: ParseOptions = ParseOptions {}) -> Parsed fails { Unsupported }`
- `bind_file(text: str, file: Parsed, options: BindOptions = BindOptions {}) -> Bindings`

### 2. Multi-file program checking
Defined in `src/program.blood` and `src/program/packages.blood`:

- `new_program(move resolution: ResolutionOptions = ResolutionOptions {}) -> Program`
- `add_source(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
- `add_library(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
- `add_package_json(mut program: Program, path: str, move json: str) fails { std.json.Bad }`
- `check_program(mut program: Program, options: CheckOptions, trace_types: bool) -> Vec<Checked>`

### 3. Read-only semantic query API
Defined in `src/semantic.blood`, designed as the foundation for language
servers, linters, and documentation generators:

- `check_program_semantic(mut program: Program, options: CheckOptions = CheckOptions {}) -> SemanticProgram`
- Query helpers: `semantic_node_text`, `semantic_symbol_declarations`,
  `semantic_scope_locals`, `semantic_reference_at`, `semantic_type_at`,
  `semantic_type_of_node`, `semantic_symbol_type`, `semantic_widen_type`, and
  `semantic_type_name`
- Intrinsic type constants: `TYPE_BAD` through `TYPE_OBJECT`

## Internal modules

Modules under `src/checker/`, `src/emit/`, and `src/project/` are private to
the `tsb` namespace (`priv`) and may change between releases without notice.

---

← Previous: [Appendix A: CLI & `tsconfig.json` Reference](reference.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Appendix C: Verification & Compatibility](testing.md) →
