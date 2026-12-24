# Blood API & Versioning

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

External Blood tooling, build systems, and language servers can embed `tsb` by
adding it to `package.blood` and calling into the `tsb` namespace directly:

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
point, all three public API layers below are pure and operate strictly on
in-memory strings—functions that call them do not require `needs { ... }`
effects. Front-end entry points report parser nesting limits or unsupported
constructs through `fails { tsb.Unsupported }`.

### 1. Single-file front end & transpilation
Defined in `src/compiler.blood`, `src/emit/modern.blood`, `src/syntax/`, and
`src/binder.blood`:

- `compile(source: str) -> Output fails { Unsupported }`
- `transpile(source: str, options: EmitOptions = EmitOptions {}) -> JavaScript fails { Unsupported }`
- `scan(mut s: Scanner, text: str) -> Token`
- `parse(source: str, options: ParseOptions = ParseOptions {}) -> Parsed fails { Unsupported }`
- `bind_file(text: str, file: Parsed, options: BindOptions = BindOptions {}) -> Bindings`

```rust
namespace my_tool

// Type-check and emit a single TypeScript file in memory.
pub fn compile_snippet(source: str) -> (str, Vec<str>) fails { tsb.Unsupported } {
    let out = tsb.compile(source)?
    let messages = ["TS${d.code} (${d.span.start}..${d.span.end}): ${d.message}" for d in out.diagnostics]
    (out.js, messages)
}

// Fast type-erasure with automatic JSX lowering and Source Map v3 mappings.
pub fn transpile_tsx(source: str) -> tsb.JavaScript fails { tsb.Unsupported } {
    tsb.transpile(source, tsb.EmitOptions {
        jsx: tsb.JsxEmit { mode: "react-jsx" },
        source_map: true,
    })?
}
```

### 2. Multi-file program checking
Defined in `src/program.blood` and `src/program/packages.blood`:

- `new_program(move resolution: ResolutionOptions = ResolutionOptions {}) -> Program`
- `add_source(mut program: Program, path: str, move text: str) -> u64 fails { Unsupported }`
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

### 3. Read-only semantic query API
Defined in `src/semantic.blood`, designed as the foundation for language
servers, linters, and documentation generators:

- `check_program_semantic(mut program: Program, options: CheckOptions = CheckOptions {}) -> SemanticProgram`
- Query helpers: `semantic_node_text`, `semantic_symbol_declarations`,
  `semantic_scope_locals`, `semantic_reference_at`, `semantic_type_at`,
  `semantic_type_of_node`, `semantic_symbol_type`, `semantic_widen_type`, and
  `semantic_type_name`
- Intrinsic type constants: `TYPE_BAD` through `TYPE_OBJECT`

```rust
pub fn inspect_types() -> (Vec<str>, str) fails { tsb.Unsupported } {
    let source = "export function measure(x: number | string): number {\n  if (typeof x === \"number\") return x * 2;\n  return x.length;\n}\n"
    let program = tsb.new_program()
    let id = tsb.add_source(mut program, "/measure.ts", source.clone())?
    let sem = tsb.check_program_semantic(mut program)

    // Inspect top-level symbols in file scope (scope 0).
    let file = program.files[id]
    let exports: Vec<str> = []
    for sym_id in tsb.semantic_scope_locals(file.bindings, 0) {
        let sid = sym_id.to_u64()
        let ty = tsb.semantic_symbol_type(sem, id, sid) ?? tsb.TYPE_BAD
        exports.push("${file.bindings.symbols[sid].name}: ${tsb.semantic_type_name(sem, ty)}")
    }

    // Query the flow-narrowed type of `x` inside `return x * 2`.
    let at = source.find("x * 2") ?? 0
    let ty = tsb.semantic_type_at(sem, id, at, at + 1) ?? tsb.TYPE_BAD
    let widened = tsb.semantic_widen_type(sem, ty) // equals tsb.TYPE_NUMBER
    let narrowed = tsb.semantic_type_name(sem, widened) // "number"

    (exports, narrowed)
}
```

## Internal modules

Modules under `src/checker/`, `src/emit/`, and `src/project/` are private to
the `tsb` namespace (`priv`) and may change between releases without notice.

---

← Previous: [CLI & `tsconfig.json` Reference](08_reference.md) · [Table of Contents](README.md) · Next: [Verification & Compatibility](10_testing.md) →
