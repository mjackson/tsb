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

1. **Single-file compilation (`src/compiler.blood`):**
   - `compile(source: str) -> Output fails { Unsupported }`
   - `transpile(source: str, options: EmitOptions) -> Emitted fails { Unsupported }`
   - `scan`, `parse`, `bind_file`
2. **Multi-file program checking (`src/program.blood`):**
   - `new_program(resolution: ResolutionOptions) -> Program`
   - `add_source(mut program: Program, path: str, move text: str) -> u64`
   - `add_library(mut program: Program, path: str, move text: str) -> u64`
   - `check_program(mut program: Program, options: CheckOptions, trace: bool) -> Vec<Checked>`
3. **Read-only semantic query API (`src/semantic.blood`):**
   - `SemanticSnapshot` / `semantic_snapshot` for inspecting resolved symbols,
     inferred types at source spans, and diagnostics without mutating compiler
     internals — designed as the foundation for external language servers,
     linters, and documentation generators.

Internal modules (`src/checker/*`, `src/emit/*`, `src/project/*`) are private
to the `tsb` namespace (`priv`) and may change without notice between releases.
