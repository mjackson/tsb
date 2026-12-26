# How `tsb` Works

You do not need to know `tsb`'s internals to use it, but understanding how the
compiler is structured helps explain its performance characteristics and where
to look if you want to embed or contribute to it.

## A single native package

`tsb` is a single Blood package (`package.blood`) compiled to a standalone
native executable. All host effects — filesystem access, environment variables,
clocks, processes, and terminal I/O — are declared explicitly in `package.blood`
and isolated at the CLI and project boundary (`src/main.blood`,
`src/driver.blood`, `src/driver/`, and `src/project/`), along with atomic disk
publishing (`src/emit/project.blood`) and opt-in disk module resolution
(`src/program/resolution.blood`, `src/program/path_mappings.blood`). The
in-memory compiler core itself is pure and operates on in-memory sources.

## The compilation pipeline

Every compilation moves source text through six stages:

```text
Source text ─▶ Scanner ─▶ Parser ─▶ Binder ─▶ Linker ─▶ Type Checker ─▶ Emitter
                                                 ▲
                                      Bundled .d.ts & .tsb-index
```

1. **Scanner (`src/syntax/scanner.blood`):** Tokenizes borrowed UTF-8 source
   text without copying it, decoding numeric literals on demand and retaining
   unpaired UTF-16 string surrogates in a reusable buffer. Contextual rescans
   handle `/`, template continuations, and nested `>` tokens cleanly.
2. **Parser (`src/syntax/parser.blood`):** Recursive-descent parser for
   TypeScript, JSX/TSX, and JSDoc annotations. Nodes store half-open byte spans
   into the original input, recover cleanly from syntax errors, and enforce
   hard nesting limits so malformed inputs cannot blow the stack.
3. **Binder (`src/binder.blood`, `src/binder/`):** Walks the syntax tree
   read-only to build file-local scopes, symbols, lexical references, merged
   declarations, class member tables, and CommonJS property assignments.
4. **Program & Linker (`src/program.blood`, `src/program/`):** Owns all parsed
   files, resolves relative and package imports (`exports`, `imports`,
   `typesVersions`, `paths`, `rootDirs`, `@types`), merges global scripts, and
   orders declaration, signature, and body passes across module cycles.
5. **Type Checker (`src/checker.blood`, `src/checker/`):** Allocates a shared
   type arena per check and evaluates declarations, generics, control-flow
   narrowing, mapped/conditional/template literal types, overloads, and
   structural assignability.
6. **Emitter (`src/emit/`):** Reuses each checked file's syntax tree and
   bindings to erase types, apply JSX/CommonJS/downlevel transforms, generate
   `.d.ts` declarations and Source Map v3 files, and publish outputs
   atomically.

## What makes `tsb` fast

Several architectural choices keep both cold and incremental builds quick:

- **Zero runtime overhead:** Because `tsb` compiles to native machine code in
  Blood, startup takes a few milliseconds with no JIT warmup or GC runtime.
- **Pre-indexed standard libraries:** TypeScript's bundled `lib.*.d.ts` files
  (especially DOM declarations) are large. Under `skipLibCheck`, `tsb` reads
  precomputed `.tsb-index` files (`src/program/library_index.blood`) containing
  declaration name hashes and byte spans, parsing only the declarations your
  project actually reaches.
- **On-demand interface bodies:** Referenced library interfaces initially
  contribute only their identity and generic constraints. Member tables are
  materialized lazily (`src/program/interface_bodies.blood`) when a property
  access or assignment needs them.
- **Fresh arena-allocated type state:** Each `check_program` call allocates a
  dedicated type arena with reserved intrinsic slots and memoized generic
  substitutions, then releases the entire arena cleanly when finished.
- **Safe atomic emission:** Before writing anything, the output planner
  (`src/emit/project.blood`) checks for path collisions and containment. Fresh
  output trees are staged in a sibling directory and published with a single
  rename; existing trees replace files atomically while preserving unrelated
  files.
- **Digest-verified incremental builds:** `tsb-build-3`
  (`src/project/incremental.blood`) combines fast filesystem stat checks with
  content hashes and cached declaration summaries to skip unchanged work safely.
- **Persistent in-memory sessions & watch modes:** `Session`
  (`src/session.blood`) keeps parsed sources, cached `.d.ts` module summaries,
  and generation-evicted semantic snapshots warm across edits for selective
  rechecking, powering both single-project watch
  (`src/project/watch_session.blood`, `tsb -w`) and monorepo solution watch
  (`src/project/solution_watch.blood`, `tsb -b -w`).

## Source layout

| Directory / File | Responsibility |
| --- | --- |
| `src/main.blood`, `src/driver.blood`, `src/driver/` | CLI entry point, host I/O, and build orchestration (`libraries.blood`, `loader.blood`, `selective.blood`, `report.blood`). |
| `src/compiler.blood`, `src/semantic.blood`, `src/session.blood` | Pure single-file `compile()` entry point, read-only semantic query API, and persistent `Session` API with cached `.d.ts` summaries and generation-evicted semantic snapshots. |
| `src/diagnostics.blood`, `src/diagnostic_format.blood` | Diagnostic model, UTF-16 line/column indexing, and pretty/compact/JSON/SARIF formatters. |
| `src/syntax/` | Scanner, Unicode 17.0 tables, AST, and TS/TSX/JSDoc parser. |
| `src/binder.blood`, `src/binder/` | Lexical scopes, symbol merging, CommonJS bindings, and local references. |
| `src/program.blood`, `src/program/` | Multi-file program model, module/package resolution (pure in-memory plus opt-in disk `resolution.blood` and `path_mappings.blood`), libraries, and `.tsb-index`. |
| `src/checker.blood`, `src/checker/` | Type arena, control-flow narrowing, generics, type operators, JSX, and relations. |
| `src/emit/` | JS/JSX/CJS/downlevel transforms, `.d.ts` generation, source maps, and atomic disk output publishing (`project.blood`). |
| `src/project/` | `tsconfig.json` parsing, `-b` DAG builds, incremental caching, and persistent `-w` / `-b -w` watch modes (`watch_session.blood`, `solution_watch.blood`). |

---

← Previous: [Migrating from `tsc` and `tsgo`](05_migration.md) · [Table of Contents](README.md) · Next: [Security & Safety](07_security.md) →
