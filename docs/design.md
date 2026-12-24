# Chapter 2: Compiler Architecture

`tsb` is organized as a single Blood package (`tsb`) with explicit capability
bounds declared in [`package.blood`](../package.blood) (`.Fs`, `.Env`, `.Stdio`,
`.Clock`, `.Process`, `.Scheduler`). The compiler core is pure and
side-effect-free; all filesystem, environment, clock, and process interactions
sit at the CLI boundary in `main.blood` and `driver.blood`.

## Compilation pipeline

```text
Source text ─▶ Scanner ─▶ Parser ─▶ Binder ─▶ Program & Linker ─▶ Type Checker ─▶ Emitter
                                                     ▲
                                          Bundled .d.ts & .tsb-index
```

| Module under `src/` | Responsibility |
| --- | --- |
| `main.blood`, `driver.blood`, `compiler.blood` | CLI entry point, host I/O, project orchestration, and the pure single-file `compile()` API. |
| `syntax/` | Lexer, Unicode 17.0 identifier tables, literal decoding, contextual rescans, AST, recursive-descent TS/TSX/JSDoc parser. |
| `binder.blood`, `binder/` | Lexical scopes, symbol creation, declaration merging, CommonJS assignments, and local reference resolution. |
| `program.blood`, `program/` | Multi-file ownership, module/package resolution, export linking, standard library loading, `.tsb-index`, and demand analysis. |
| `checker.blood`, `checker/` | Arena-allocated type model, control-flow narrowing, generics, mapped/conditional/template types, overloads, JSX, and relations. |
| `emit/` | Modern JS, JSX, CommonJS, ES2015–ES2021 downlevel transforms, `.d.ts` emission, Source Map v3 generation, and atomic output publishing. |
| `project/` | `tsconfig.json` loading (`extends`, `${configDir}`), root discovery, `-b` DAG scheduling, OS watch mode, and `tsb-build-3` incremental state. |
| `semantic.blood`, `diagnostics.blood` | Read-only semantic query API and byte-to-UTF-16 diagnostic location formatting. |

## Front end

### Scanner
`scan(mut scanner, source)` reads one token at a time over a borrowed UTF-8
buffer, recording byte spans, comments, and preceding line breaks. String code
units are stored in a reusable buffer on the scanner so unpaired UTF-16
surrogates survive intact. Numeric values are decoded on demand from token
spans. The base token stream keeps `>` separate and treats `/` as punctuation;
the parser requests contextual rescans for shifts, regular expressions, and
template continuations. Identifier classification uses generated Unicode 17.0
tables (`src/syntax/unicode.blood`).

### Parser
`parse(source)` produces an owned syntax tree, comment spans, and syntax
diagnostics without copying source text. Every node stores a half-open byte
span from leading trivia through its final token, plus a `start` offset at the
first token for slicing. Missing nodes have zero-width spans and an explicit
EOF node owns trailing trivia.

Statements, declarations, types, JSX, and JSDoc annotations (`@typedef`,
`@property`, `@template`, `@extends`, `@import`, `@callback`, `@param`) are
parsed via recursive descent with speculative lookahead scanners that never
leak tentative errors. Recovery advances past malformed constructs with a
progress check to prevent stalls. To guard against adversarial inputs, parsing
enforces hard bounds of 96 nested productions, 8,192 binary-chain steps, and
512 other left-nested steps.

### Binder
`bind_file(text, parsed)` traverses the syntax tree read-only to produce
file-local scopes, symbols, lexical references, and binding diagnostics. Each
scope tracks its lexical parent and enclosing function scope (`var` vs. `let`).
Function declarations are collected before other statements; compatible
declarations merge into a single symbol with ordered sites, while incompatible
ones emit diagnostics at both locations. Class instance members, class statics,
reopened namespaces, and CommonJS property assignments are tracked in dedicated
tables.

## Program linking & standard libraries

A `Program` owns each parsed file's text, syntax tree, and binding table under
a stable file ID. `check_program` constructs a fresh checker per invocation so
subsequent file additions cannot observe stale errors or inferred types. During
linking, per-file binder IDs map to program-wide symbol IDs, script globals
merge across files, and a topological walk orders declaration, signature, and
body passes even in the presence of module cycles.

Module discovery follows static imports, re-exports, dynamic `import()`, and
string-literal `import()` types using the same candidate order for disk and
in-memory hosts. Resolution supports `package.json` `exports`, `imports`,
self-references, `typesVersions`, `@types` fallback, `paths` (exact match, then
longest wildcard prefix), `rootDirs`, and `--traceResolution` logging.

Standard libraries (`--lib` or `add_library`) follow triple-slash reference
directives in dependency order. Under `skipLibCheck`, two layers avoid paying
for unused declarations:

1. **Precomputed library indexes ([`src/program/library_index.blood`](../src/program/library_index.blood)):**
   Bundled `.d.ts` files of 64 KiB or more ship with `.tsb-index` files storing
   each top-level declaration's name hash, byte span, and referenced hashes.
   Validated by format and checksum checks, indexes allow `tsb` to parse only
   reachable declarations at their original byte offsets.
2. **On-demand interface bodies ([`src/program/demand.blood`](../src/program/demand.blood), [`src/program/interface_bodies.blood`](../src/program/interface_bodies.blood)):**
   Referenced library interfaces initially contribute only their identity and
   generic constraints; their member tables are materialized lazily when a
   property lookup or relation check needs them. If a read-only query encounters
   a still-deferred shape, a `std.cell.Cell` flag triggers a clean retry with
   reachable interfaces eagerly prepared.

## Type checker

Each `check_program` run allocates a shared type arena with reserved slots for
intrinsic types and a dedicated error type to suppress cascading diagnostics.

- **Declarations & generics:** Named type identities are created before member
  tables so forward references resolve cleanly. Generic calls infer type
  arguments with memoized recursive substitution, lazy generic record shells,
  polymorphic `this` types, and heritage instantiation.
- **Control-flow analysis:** Tracks declared versus narrowed types across
  branches, early exits, truthiness/equality/`typeof`/`instanceof`/predicate
  checks, dependent destructuring, two-pass loop fixpoints, and definite
  assignment.
- **Type-level computation:** Evaluates or defers conditional types (with union
  distribution and `infer`), mapped types (including `as` key remapping),
  indexed access, `keyof`, tuple slots, object spreads (bounded at 128 union
  combinations), and template literal types (bounded at 100,000 alternatives).
- **Overloads & structural relations:** Overload resolution filters by arity,
  explicit type arguments, and known argument types before checking contextually
  typed expressions. Structural assignability memoizes active recursive type
  pairs so cyclic graphs terminate cleanly.

## Emission & declarations

The emitter ([`src/emit/modern.blood`](../src/emit/modern.blood)) reuses each
checked file's syntax tree and bindings. It records source edits for erased
annotations and unused imports, runs configured JSX, CommonJS, and ES2015–ES2021
downlevel transforms, and maps output back to original UTF-16 positions for
Source Map v3 generation.

Declaration emission ([`src/emit/declarations.blood`](../src/emit/declarations.blood))
serializes explicit annotations and inferred signatures into `.d.ts` and
`.d.ts.map` outputs before releasing the type arena, reparsing generated files
to reject invalid output before touching disk.

Before writing anything, the output planner ([`src/emit/project.blood`](../src/emit/project.blood))
validates destination containment and checks for path collisions across JS,
declarations, and source maps. New output directories are written to a sibling
staging tree and published via a single rename; existing directories replace
outputs atomically per file while preserving unrelated files.

## Incremental & solution builds

Incremental builds use the versioned `tsb-build-3` record format
([`src/project/incremental.blood`](../src/project/incremental.blood)). Before
reusing a prior build, `tsb` verifies content digests for the compiler binary,
effective configuration, source files, resolved dependencies, package manifests,
and failed resolution probes (so newly created files invalidate stale misses).
Generated outputs use a stat fast-path (device, inode, size, `mtime`, `ctime`)
with content-digest verification on any change or coarse-timestamp filesystem.
Selective builds reuse cached public declaration summaries for isolated edits
and prune verified stale outputs after deletions or renames.

Solution builds (`tsb -b`, [`src/project/build.blood`](../src/project/build.blood))
order project references into topological waves, executing independent packages
in parallel with atomic `.lock` coordination around build metadata.

---

← Previous: [Chapter 1: Migration & CLI Reference](migration.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Chapter 3: API Stability & Embedding](api-stability.md) →
