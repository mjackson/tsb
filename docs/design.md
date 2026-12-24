# Compiler design

Start with one package, one `tsb` namespace and private functions across sibling
files, with explicit capability bounds (`caps`) declared in `package.blood`. Blood's [style guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/style.md)
recommends subdirectories for related files and separate packages for capability,
FFI or dependency boundaries. The [package guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/packages.md)
explains how sibling `*_tests.blood` files stay out of normal builds. The
[Blood compiler](https://github.com/anomalyco/blood/blob/v0.0.19/compiler/package.blood)
uses explicit batches at a much larger scale. The default batches suffice here.

## Current path

| File under `src/` | Responsibility |
| --- | --- |
| `main.blood` | Select the CLI mode and provide host services. The benchmark replaces only this entry point. |
| `driver.blood` | Load source files and libraries, drive project builds and report diagnostics. |
| `project/` | Parse settings, enumerate roots, order solution builds, monitor inputs and validate incremental records. |
| `compiler.blood` | Expose a pure `compile(source)` entry point usable in tests. |
| `syntax/scanner.blood` | Advance through trivia, classify tokens and retain comments, byte spans and line breaks. |
| `syntax/names.blood`, `unicode.blood` | Classify keywords, private names and Unicode identifiers, including escapes. |
| `syntax/numbers.blood`, `strings.blood` | Decode literals and recover from bad digits and escapes. |
| `syntax/rescan.blood` | Let a parser reinterpret a slash, template substitution or closing angle bracket in context. |
| `syntax/ast.blood` | Define syntax kinds, half-open byte spans and ordered child nodes. |
| `syntax/parser.blood` | Drive parsing, lookahead and recovery through EOF. |
| `syntax/expressions.blood`, `operators.blood` | Parse unary, postfix, binary, conditional and assignment expressions by precedence. |
| `syntax/declarations.blood`, `statements.blood` | Parse declarations, members, blocks, control flow and modules. |
| `syntax/types.blood` | Parse references, generics, type operators, unions, intersections and signatures. |
| `diagnostics.blood` | Keep unsupported syntax distinct from source diagnostics. Convert byte offsets to one-based lines and UTF-16 columns. |
| `emit/baseline.blood` | Print the supported single-file baseline syntax. |
| `emit/` | Transform modern JS, JSX and CommonJS, produce declarations and maps, and publish project artifacts. |
| `binder.blood` | Collect symbols and lexical references, then resolve references. |
| `binder/declarations.blood`, `binder/names.blood` | Choose declaration scopes and distinguish local, member and export names. |
| `binder/symbols.blood` | Assign symbol IDs, merge declarations, track property writes and look up names. |
| `binder/commonjs.blood`, `binder/trace.blood` | Model CommonJS assignments and print binding tables. |
| `program/resolution.blood`, `program/modules.blood` | Locate relative modules and follow import and re-export aliases. |
| `program.blood`, `program/symbols.blood` | Own parsed files and link their symbols in a shared checker. |
| `checker.blood` | Check blocks, declarations and branches using binder symbol IDs. |
| `program/libraries.blood` | Follow library reference directives and load standard declaration files. |
| `program/namespaces.blood`, `checker/imports.blood` | Index namespace exports and resolve qualified imported types and module objects. |
| `checker/model.blood`, `library.blood`, `enum_values.blood` | Store program types, evaluate constant enum expressions and supply a small intrinsic library. |
| `checker/annotations.blood`, `declarations.blood` | Read annotations, build signatures and check bodies. |
| `checker/expressions.blood`, `calls.blood`, `patterns.blood` | Infer expression and argument types and bind destructured values. |
| `checker/common_type.blood` | Reduce inferred alternatives using parameter bounds and structural compatibility. |
| `checker/narrowing.blood` | Preserve annotated literal types and refine values after truth, equality and predicate checks. |
| `checker/tuples.blood` | Read tuple slots and determine lengths, element types and rest parameter types. |
| `checker/spread.blood` | Merge object spread properties across union alternatives. |
| `checker/heritage.blood` | Instantiate base types and check inherited members and interface implementations. |
| `checker/overloads.blood` | Publish overload signatures, check implementations and combine callable unions. |
| `checker/templates.blood` | Expand template literal types, match placeholders and apply string casing intrinsics. |
| `checker/type_operators.blood` | Evaluate or defer mapped types, conditional types, indexed access and key queries. |
| `checker/relations.blood`, `unions.blood` | Check structural compatibility, instantiate generics and narrow unions. |

Keep the CLI as the [effect boundary](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/effects.md).
The parser borrows the source during parsing. The returned tree stores byte
ranges into the original input. A `Program` owns each source, tree and binding
table. `add_source` returns a stable file ID for a normalized path. Repeated
paths reuse the first source. `check_program` returns one result per file in
insertion order. It creates a fresh checker on each invocation, so adding
a file after a check cannot leave stale errors or inferred types.

Each file maps binder IDs to program-wide symbol IDs. Script globals merge
across files. A dependency walk orders the declaration, signature and body
passes, including when files form a cycle. Position-based lookups and
diagnostics stay local to a file. Switching files exchanges this state with
the checker without cloning trees or adding file offsets to source ranges.

The CLI discovers files from static imports and re-exports. Candidate paths
are computed in the same order for disk and in-memory sources. The linker
indexes explicit exports first, then propagates star exports in dependency
order until the names stabilize. Alias resolution follows symbol IDs and
detects cycles separately from module cycles. This lets two modules refer
to each other's interfaces while a pair of circular re-exports produces
a diagnostic. Namespace members refer to the same program symbols as named
imports. String-literal `import()` types and dynamic imports also participate
in discovery. Ambient modules can supply type exports without disk access.
The resolver consults package manifests for exports, imports, self-references
and type entry points, with an `@types` fallback. The in-memory host supplies
manifests through `add_package_json`. The CLI reads manifests from disk.
Project discovery resolves inherited paths relative to the defining JSONC
file and applies root filters before following imports.

With `--lib`, the loader walks references in leading comments, deduplicates
library names and loads dependencies before their dependents. Applications
can supply equivalent in-memory declarations with `add_library`. These files
share the program's type and value tables. Primitive wrappers and generic
array methods then resolve through the declared interfaces. The checker
reuses parameter IDs for reopened interfaces and resolves forward `keyof`
constraints once the target members are present.

For `skipLibCheck`, [library indexes](../src/program/library_index.blood) let
CLI builds defer parsing large libraries. Each entry stores a declaration's
name hash, byte range and referenced name hashes. The loader walks all
matching declarations across indexed files, then parses selected statements
at their original positions. The ordinary binder and checker still resolve
each reference. A name hash collision includes extra declarations.

`make libraries` runs `tsb --index-lib` for declarations of at least 64 KiB.
Indexing requires a successful full parse. Each build checks the index format,
source and data checksums and range bounds. Missing, outdated or invalid
indexes trigger normal parsing. Global queries and augmentations can also
require all declarations. Full library checking always parses the entire file.

### Library interface checks

Under `skipLibCheck`, both the in-memory host and the CLI compute
[declaration dependencies](../src/program/demand.blood) after linking.
Public names, overloads, bases and key queries seed the work list. An
interface mentioned in a signature can supply its identity and generic
constraints without building a table of all its members.

After checking the standard library files, the checker retains their text,
statements and binding tables for [on-demand lookups](../src/program/interface_bodies.blood).
Reading a property or checking an assignment can load a non-generic interface
and its bases in the original file contexts. Reopened interfaces keep their
declaration order. A read-only query that needs a still-deferred shape sets
a flag through Blood's `std.cell.Cell`. The checker restores the program
buffers and drops the partial results before repeating the check with every
reachable interface prepared. This also handles specialized records and
queries that occur before all library files have been visited.

`make semantics` compares application traces from both strategies before
checking for upstream agreement. The two DOM benchmarks exercise overload
selection alone and with subsequent access to inherited and merged members.

## Scanner contract

`scan(mut scanner, source)` reads one token, with byte offsets into the same
borrowed UTF-8 source throughout a scan. A token's value holds its decoded
identifier, keyword or punctuation. String code units live in a reusable buffer
on the scanner so unpaired UTF-16 surrogates survive. Read them before scanning
the next string. Numeric values are computed from the token span on demand.
Malformed input records diagnostics and advances the cursor. EOF is stable.

The ordinary token stream leaves `>` separate and treats `/` as punctuation.
The parser can request a rescan when it recognizes a shift, a regular expression
or a template continuation.
Regex pattern validation remains pending; JSX and JSDoc parsing are handled
in dedicated parser modules (`syntax/jsx.blood` and `syntax/jsdoc.blood`).
The Unicode 17.0 identifier tables can be regenerated with `node tools/unicode.mjs`
using a Node build with Unicode 17.0 data.

## Parser contract

`parse(source)` returns an owned tree, comment spans and syntax diagnostics.
Each node spans its leading trivia through the last token consumed. The
`start` field points at the first token for source slicing. Missing nodes have
zero-width spans. An explicit EOF node owns trailing trivia. Ordinary syntax
errors allow the parser to continue to the next statement or list element.
A progress check consumes an unexpected token if recovery stalls.

Nodes store operator tags alongside the syntax kind. The parser reserves
child slots by node kind and estimates longer lists after the first 16
children. A delimiter inside a string or comment can skew the estimate,
which only affects the initial capacity of the vector.

Recursive descent handles statements, declarations and types. Expression
precedence separates comma expressions from argument and initializer lists.
Separate lookahead scanners resolve ambiguous prefixes without adding
speculative errors to the result. Parsing is guarded at 96 recursive production
levels, 8,192 steps in binary expression chains and 512 in other left-nested
chains. The parser reports a limit instead
of returning a truncated tree.

JavaScript inspection reads a subset of JSDoc types, including `@typedef`,
`@property`, `@template`, `@extends`, `@import`, `@callback` and `@param`.
JSX elements, fragments, attributes, spreads and expressions are parsed and
checked across `.tsx`/`.jsx` inputs.
The compiler performs empty declaration list and trailing comma checks
after parsing. Emit rejects syntax outside its supported subset.

## Binder contract

`bind(source, root)` walks the borrowed syntax tree without mutating it.
The result owns scopes, symbols, references and diagnostics for that file.
Scope zero is the file. Symbol zero marks unresolved references. IDs are
indices into this result and have no meaning across files or subsequent runs.

Each scope has a lexical parent and a target for function-scoped declarations.
A nested block can shadow a name with `let` while a `var` declaration targets
the enclosing function. A function body shares its parameter scope. Class
instance members and statics live in separate member and export tables.
Reopened namespaces share exports while keeping private locals separate.

The binder visits function declarations first, then collects the rest of
each statement list. Compatible declarations share a symbol with combined
flags and ordered declaration sites. Incompatible declarations produce
diagnostics at both sites and leave the existing binding in place. After
collection, the binder resolves deferred function property assignments and
lexical references with separate type, value and namespace meanings. Walking
the left side of long binary expressions uses an explicit stack.

Binding leaves unresolved names for later stages. It does not load modules,
consult standard libraries, infer expression types or build a control-flow
graph. Lookup of properties on arbitrary expressions needs the checker.

## Checker contract

The checker indexes declaration and reference spans by binder symbol ID.
Each program check uses a shared type arena. Type IDs are private to that arena and separate
from symbol IDs. The first slots hold intrinsic types. A failed lookup
uses a separate error type to limit cascading diagnostics.

The declaration pass creates named type identities before filling members.
Simple forward declarations and signatures are available when checking
calls. Signatures that depend on earlier values are evaluated in source
order. Generic calls infer substitutions for the current call. Substitution
memoizes recursive edges and preserves the original declaration. A generic
base stores its type arguments so an outer substitution can specialize
inherited fields and method constraints. A method returning `this` uses
the receiver at the access site, allowing a chain to retain its derived type.

Literal initializers can widen when assigned to mutable variables. A literal
from a type annotation or guard keeps its specific type. Enum members carry
both the declaring enum and the underlying literal value. A mapped type can
therefore group members with the same property key while retaining the
distinct types needed to evaluate `Extract` and `Exclude`.

Tuple labels, optional markers and rest positions are stored alongside the
element types. The same slot lookup serves expressions like `pair[0]` and
indexed access types like `Pair[0]`. Object spread copies own properties,
merges optional overrides and distributes across alternatives. The checker
reports an incomplete check if a spread would exceed 128 combinations.

A conditional expression or array can retain its more general type when
one constituent is a subtype of another. Written unions keep their alternatives
for later narrowing. A generic parameter narrowed by `instanceof` can retain
its own type identity through its class constraint.

A mapped or conditional type that depends on a parameter can be held in
the arena and reduced when that parameter is supplied. For example,
`T extends string ? T : never` distributes over a union supplied for `T`.
The checker can also infer an element type from an array and a return
type from a function. Mapped types can rename or filter keys with `as`.
Property lookup uses the original keys, including when multiple inputs
produce a single output key.

A template type alternates cooked literal text with placeholder types.
Finite inputs expand into a union. Open patterns retain their placeholders
for assignment checks and inference. The checker rejects a product of
100,000 or more alternatives before materializing it. String casing currently
uses Unicode scalar mappings. Multi-character casing, complex template
inference, recursive key remapping and variadic tuples remain incomplete.

For overloaded functions the implementation signature is checked separately
from the signatures callers can see. Candidate selection uses arity,
explicit type arguments and known argument types before checking contextually
typed expressions. For a union of functions, the checker checks the arguments
against each alternative and combines result types. This is a partial model
of TypeScript's overload and inference rules.

Assignment compares the required properties of the target with those on the
source. A repeated pair on the active path terminates recursive comparison
while leaving other properties to check. Control-flow analysis tracks declared
versus narrowed types across branches, early exits, two-pass loop fixpoints,
property/element slots, dependent destructuring and definite assignment.

The emitter erases supported variable annotations. For example,
`const x: number = "";` produces TS2322 at column 7 and emits
`const x = "";` after the strict-mode prologue. Use `--check` when the
source has syntax outside the emitter's subset.

## Project emission

The [modern emitter](../src/emit/modern.blood) implements `transpile` and
reuses each checked file's syntax tree and bindings in project builds.
It records source edits for erased syntax and unused imports, then copies
the surviving JavaScript and tracks its original positions in UTF-16 units.
The [output planner](../src/emit/project.blood) checks every destination
and prepares all JavaScript and source maps before writing the first file.
For a new output directory, tsb writes the full tree into a sibling staging
directory and publishes it with one rename. For an existing tree, it replaces
each output atomically and preserves unrelated files. An I/O failure in this
case can leave a mix of old and new files.

## Declarations

`check_program` can produce a `DeclarationOutput` on each `Checked` result.
It serializes signatures and inferred values before releasing the type
arena. Explicit annotations come from the original syntax. The emitter
reparses each generated file and refuses unsupported output before the
project writes any files. The CLI applies the same collision checks to
declarations, JavaScript and both types of maps. A declaration-only build
can omit runtime transforms.

See the [roadmap](../roadmap.md) for remaining work.

## Project lookup

A Blood host can pass `ResolutionOptions` to `new_program`. Exact `paths`
patterns win over wildcards. For wildcard matches the longest prefix wins
and substitutions run in configuration order. Relative lookup tries the
physical location before equivalent locations under other `rootDirs`.
Mappings affect resolution only. Import specifiers survive in the output
and the runtime or bundler needs the same mapping.

A CLI build caches package hits and misses by directory, import mode and
specifier. Its `--traceResolution` output lists each request and the chosen
path or an unresolved result. In-memory programs can still gain new sources
or manifests between checks. The CLI can load a preset by package name,
its `tsconfig` field or a JSON subpath and accepts an explicit `types` list
with optional `typeRoots`.

## Incremental project checks

The CLI repeats config parsing and root discovery before consulting a
successful build record. An unchanged build verifies content hashes for
the native binary, effective settings, roots, dependencies and manifests.
For generated outputs it checks the device, inode, size, modification time
and change time recorded after verifying the file contents. Changes to any
of them trigger content checks. Filesystems without sub-millisecond change
times always use the content check. It also checks failed resolution probes, since a newly created
file can take priority over the previous dependency. An unreadable or
invalid record triggers a clean check. The compiler publishes new metadata
only after a successful build and all requested writes. It never deletes
files based on metadata without verifying their recorded content digest first.
Selective incremental builds (`tsb-build-3`) reuse cached public declaration
summaries for isolated edits and prune verified stale outputs after deletions
or renames.
