# tsb

`tsb` is a small, fast TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
It compiles TypeScript to JavaScript, `.d.ts` declarations, and source maps as a
standalone executable with no Node.js or Go runtime dependencies, and can also be
embedded directly in Blood programs as an in-memory compiler library.

## Highlights

- **Tiny binary:** Ships as a ~4 MB standalone executable (~6× smaller than
  `tsgo`'s ~25 MB binary) with zero external runtime dependencies.
- **Faster than `tsgo`:** Outperforms `tsgo` across type-checking, cold builds,
  incremental edits, and real-world projects while using less memory — see the
  [benchmarks](bench/README.md) for details.
- **Complete TypeScript toolchain:** Supports modern `tsconfig.json` and
  `package.json` resolution, JS/JSX/downlevel emit, `.d.ts` and source maps,
  parallel project-reference builds (`-b`), and native watch mode (`-w`).
- **Hardened by design:** Runs without network access, isolates I/O at the CLI
  boundary, and guards against pathological inputs and unsafe output writes.
- **Differentially verified:** Tested against TypeScript 7.1.2's conformance
  suite, real-world open-source repositories, property tests, and fuzzing.
- **Embeddable Blood API:** Exposes pure, in-memory transpilation,
  type-checking, and semantic query APIs for Blood tooling, build systems, and
  language servers.

## Quick Start

### Command Line

Install via npm:

```sh
npm install -D @mjackson/tsb
```

Or download a standalone prebuilt archive for `darwin-arm64`, `linux-x64`, or
`linux-arm64` directly from [GitHub Releases](https://github.com/mjackson/tsb/releases).

Then initialize, type-check, or build a project:

```sh
tsb --init         # create a tsconfig.json
tsb --noEmit       # type-check the project
tsb                # emit JavaScript, declarations, and source maps
tsb -w             # watch for changes
tsb -b             # build a project-reference monorepo in parallel
```

### Programmatic API

Embed `tsb` in Blood build tools, bundlers, linters, or language servers by
adding it to `package.blood`:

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

All public APIs are pure and operate strictly on in-memory strings (no
`needs { ... }` I/O effects required):

```rust
namespace my_tool

// Fast single-file transpilation (type erasure, JSX, and Source Map v3).
pub fn transpile_tsx(source: str) -> tsb.JavaScript fails { tsb.Unsupported } {
    tsb.transpile(source, tsb.EmitOptions {
        jsx: tsb.JsxEmit { mode: "react-jsx" },
        source_map: true,
    })?
}

// Single-file type-checking and JavaScript emit.
pub fn compile_ts(source: str) -> tsb.Output fails { tsb.Unsupported } {
    tsb.compile(source)?
}

// Multi-file in-memory type-checking and semantic type queries.
pub fn check_and_inspect() -> (Vec<tsb.Diagnostic>, str) fails { tsb.Unsupported } {
    let program = tsb.new_program()
    tsb.add_source(mut program, "/math.ts", "export function add(a: number, b: number): number { return a + b; }")?
    let entry_src = "import { add } from './math';\nexport const total = add(1, 2);\n"
    let entry = tsb.add_source(mut program, "/index.ts", entry_src.clone())?

    let sem = tsb.check_program_semantic(mut program)
    let at = entry_src.find("add(1, 2)") ?? 0
    let ty = tsb.semantic_type_at(sem, entry, at, at + 9) ?? tsb.TYPE_BAD
    let type_name = tsb.semantic_type_name(sem, tsb.semantic_widen_type(sem, ty)) // "number"

    (std.mem.take(mut sem.files[entry].diagnostics), type_name)
}
```

See [Blood API & Versioning](docs/09_api_stability.md) for the full library
reference, including `parse`, `bind_file`, `add_library`, `add_package_json`,
`check_program`, and semantic scope/symbol queries.

## Learn More

- **[Documentation](docs/README.md)** — Usage guides, configuration, migration
  from `tsc`/`tsgo`, architecture, CLI reference, and Blood API.
- **[Benchmarks](bench/README.md)** — In-memory and CLI benchmarks comparing
  `tsb`, `tsgo`, and `tsrs`.
- **[Development Guide](DEVELOPMENT.md)** — Building from source, running tests,
  and contributing.
- **[Roadmap](roadmap.md)** — Compatibility scoreboard, benchmark baselines, and
  upcoming work.
- **[Third-Party Notices](THIRD-PARTY-NOTICES.md)** — Licenses and attributions.

## License

[MIT](LICENSE)
