# Choosing a compatibility suite

Use [Microsoft TypeScript 7.1.2](https://github.com/microsoft/TypeScript/tree/v7.1.2/tsc/testdata)
at `715a8bf8d11b6ffac48be74167ea8caefa09e7a7` as the behavioral reference.
A case can tell us what to emit, where to point an error, and eventually which
types and symbols to infer. This lets us write the implementation independently
in Blood. The same revision was in [tsrs's manifest](https://github.com/oxc-project/tsrs/blob/main/Cargo.toml)
when this scaffold was created.

## Implementations considered

| Project | What to take from its tests |
| --- | --- |
| [Microsoft TypeScript 7, Go](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/testrunner/compiler_runner.go) | The primary corpus. Its runner covers errors, JS and declaration emit, types, symbols and maps. Input and expected output live together at one revision. |
| [Oxc tsrs, Rust](https://github.com/oxc-project/tsrs/blob/main/CONTRIBUTING.md) | A port that checks parity with a specific Go compiler commit. Adopt the pin and verify the harness against that release. Its Rust test binary is coupled to the port. |
| [tsz, Rust](https://github.com/tsz-org/tsz) | Also measures checker, emit and language service behavior against TypeScript. Track these capabilities separately as tsb grows. |
| [ferrotype/tsr, Rust](https://github.com/ferrotype/tsr) | Records differences by suite against a pinned upstream. Require working cases to stay green and identify unfinished ones explicitly. |
| [Oxc parser and transformer](https://github.com/oxc-project/oxc/blob/main/AGENTS.md) | Combines TypeScript, Babel and Test262. Useful extra syntax coverage once the parser grows. |
| [SWC](https://swc.rs/docs/migrating-from-tsc) | Useful for isolated transforms. Per-file transpilation cannot establish cross-file type compatibility. |

## Scope

At the pin, `tsc/testdata/tests/cases` contains 5,948 conformance and 7,265
compiler regression files matching the upstream runner's `.ts` and `.tsx`
filter. These are file counts. The runner skips some files and expands others
into several configurations. There are 47,556 files in the two corresponding
baseline directories. A single input often has multiple baselines.

The upstream [license](https://github.com/microsoft/TypeScript/blob/v7.1.2/LICENSE.txt)
is Apache-2.0. Its [notices](https://github.com/microsoft/TypeScript/blob/v7.1.2/NOTICE.txt)
cover additional material. We keep the checkout and its notices in an ignored
cache. The project records paths and reads blobs directly from Git. Review
applicable notices before redistributing fixtures.

## Local verification

Run `make verify` for the enabled compatibility suites, the hosted CLI
and package tests, and both development and guarded release checks.
Run `make verify-blood` for just the additional Blood checks. The
[driver](../tools/verify.mjs) asks Blood for its test inventory, runs
each Tape property with 1,024 seeds and runs native tests with
`--release --guard`. It disables verdict caching and checks the number
of executed cases. It fails on an unclassified, refused, skipped or
partial result. Override the seed count with `VERIFY_SEEDS`.

The compatibility runners enforce their reviewed regression lists.
A successful run can still contain mismatches outside those lists.
Read the counts printed by each phase and see the [roadmap](../roadmap.md)
for the outstanding cases. Performance runs are separate so test activity
does not compete with benchmark processes.

## Additional semantic checks

`make semantics` checks the complete pinned `conformance/classes` (468),
`controlFlow` (61), `interfaces` (69), `enums` (14), `internalModules` (77),
`async` (185), `asyncGenerators` (3) and `generators` (15)
directories. The
[driver](../tests/semantics.mjs) reads Git blobs with the front-end corpus
loader and calls the pinned compiler's splitter. It expands the option lists
in these directories, including boolean wildcards and target aliases, into
1,156 configurations. Each program runs in memory. Paths, source bytes and
named variables are compared per file. The repeated `file3.ts` in
`autoAccessorNoUseDefineForClassFields.ts` uses its last definition on both
sides. The report records this collision. No upstream code runs.

Both sides use the pinned library files with `skipLibCheck` enabled unless
explicitly overridden. With `skipLibCheck`, the driver also compares the optimized check with a
second run that prepares every reachable library interface. Any difference
in application traces or incomplete status fails, including in fixtures
that still disagree with tsgo. The test compares application syntax and semantic
diagnostics by code and byte range plus displayed variable types. It uses
the ordinary checking order. It does not compare alternative checker query
orders, configuration diagnostics, emitted files or documentation comments.
The reference receives all classified compiler options. Options that tsb
does not implement are listed under `referenceOnly` for each configuration.
A matching trace establishes agreement on the observed records only.

At introduction, 239 of the original 790 configurations matched both traces, including 87 with
diagnostics and 114 with neither diagnostics nor named variables. All
configurations matched in 174 fixtures. Another 130 configurations were
incomplete. Adding the enum and internal module suites brought in 92 more
configurations, 56 of which matched both traces at introduction.
The async and generator suites added 274 more configurations. Initially
80 matched both traces. The [manifest](../tests/semantics-pending.json) records one
character per configuration of each outstanding fixture. A dot matches
both traces. `D` and `T` denote diagnostic and type differences, `X` both
and `I` an incomplete check. A crash, timeout, changed inventory, lost
matching trace or newly incomplete case fails the run. Inspect
`.cache/semantics/latest.json` and run
`BLOOD=.cache/blood node tests/semantics.mjs --record` to protect improvements.
Reference results are cached by revision, adapter and project content.

## Full front-end corpus

`make corpus` runs the pinned compiler and conformance suites through
[Microsoft's fixture splitter](../tests/corpus.go). The Go oracle and the
[Blood test entry point](../tests/corpus.blood.in) exchange batches to
avoid launching two processes per virtual file. The adapters use the same
syntax and binder traces as the focused suites. Variable declaration lists
distinguish `var`, `let`, `const`, `using` and `await using`. The original
comparison grouped the last two with `var` and `const` respectively.
Paths, options, directory
and link metadata stay in memory. No fixture paths are written to the host
and no test program or content mapper is executed.

All 13,213 pinned input files are accounted for. At the initial comparison,
15,888 parser traces and 15,903 binder traces matched across 17,469 script
files. Both matched for 15,318 scripts. Another 813 virtual files are
non-script inputs such as package manifests, configuration and mapper
sources. Twelve fixtures have only non-script inputs. The invalid UTF-8
regex fixture cannot be represented by a Blood string. Neither those
fixtures nor three controlled nesting limits count as passes.

Inspect `.cache/corpus/latest.json` for per-file results and the first differing
record. Use `BLOOD=.cache/blood node tests/corpus.mjs --details` to print
differences. After reviewing new matches run with `--record` to update
[the outstanding cases](../tests/corpus-pending.json). The manifest records
one character per script in fixture order. A dot matches both phases,
`P` differs in parsing, `B` in binding, `X` in both and `L` reached a controlled
limit. An omitted fixture with script inputs must match throughout.
A regression, process failure or changed inventory fails the run even
when recording. This comparison runs once per virtual file. Configurations,
project linking, type checks and output comparisons require separate runs.

## Scanner tests

`make scanner` runs [a differential test](../tests/scanner.mjs) against the
[TypeScript scanner](https://github.com/microsoft/TypeScript/tree/v7.1.2/tsc/internal/scanner).
A small [Go adapter](../tests/scanner.go) builds in a cached copy of the pinned
Go module so it can access that internal package. The compiler itself uses no
Go code. Each fixture is split at virtual file boundaries and directives are
removed. Both scanners see the same source for every virtual file.

The comparison covers all 35 files in `conformance/scanner` plus 16 binary,
octal and separator fixtures. Two additional checks exercise every upstream
keyword and selected Unicode and error cases. These checks compare default
scan results including token classes, punctuator spellings, byte spans,
preceding line breaks, decoded names, numeric IEEE-754 bits, UTF-16 string
units and lexical error codes and spans. They do not compare parser-directed
rescans, all token flags or full compiler behavior. Run
`./tsb --scan file.ts` to inspect one trace.

`make conformance` checks the full compiler on 33 of the scanner files.
All 33 match the committed JS and diagnostics. Two project cases require additional options
or virtual files and run only in the scanner comparison. The full runner also
includes four numeric fixtures and seven earlier regression cases.

The published CLI omits two unresolved-name diagnostics on
`scannerUnexpectedNullCharacter1.ts` when syntax errors are present.
`make oracle` reports that exception and checks the CLI's syntax diagnostics
and JS. The complete upstream diagnostic baseline remains required for tsb.

## Parser tests

`make parser` builds a [test adapter](../tests/parser.go) for the
[pinned Microsoft parser](https://github.com/microsoft/TypeScript/tree/v7.1.2/tsc/internal/parser).
The [runner](../tests/parser.mjs) compares all 819 TypeScript fixtures under
`conformance/parser` and 44 more async arrow fixtures from the ES5, ES6 and
ES2017 directories. It also checks all 31 fixtures in `conformance/types`
containing a template interpolation marker. The upstream compiler runner selects TypeScript files,
so a standalone `.js` file in the parser directory is excluded. Virtual
JavaScript files inside selected cases are included.

The runner splits virtual files and passes the same normalized source to both
parsers. Every file in a fixture must match. It compares preorder node kinds,
depths, byte spans including leading trivia, declaration kinds, initializer
presence, unary and type operators, heritage keywords, and ordered syntax
diagnostic codes and spans. A mismatch in a required case, timeout or crash
fails the run.

The TSX comparison adds the three TSX type fixtures and all 206 `.tsx`
fixtures under `conformance/jsx`. It checks all 306 virtual files in the
latter suite. Every case is required. Run just these comparisons with
`node tests/parser.mjs --jsx`.

These tests do not compare diagnostic wording, every node flag, inferred types,
symbol resolution, project options or emitted JS. The full compiler comparison
is separate. Run the local randomized recovery check with
`blood test -k "arbitrary parser" --seeds 1000`.

## Binder tests

`make binder` runs [the binder comparison](../tests/binder.mjs) against
[TypeScript 7.1.2 BindSourceFile](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/binder/binder.go).
The pinned tree has no dedicated binder conformance directory. The
[fixture selection](../tests/upstream.mjs) covers 1,292 distinct upstream
fixtures containing 1,625 source files.

| Fixture group | Count |
| --- | ---: |
| Paths containing `bind`, including both binary expression stress cases | 236 |
| Duplicate identifiers, redeclarations and declaration merging | 97 |
| Scope, shadowing, hoisting and use before declaration | 96 |
| Parser fixtures | 819 |
| Async arrows | 44 |

The [Go adapter](../tests/binder.go) and `./tsb --bind file.ts` produce
one record per table entry. The owner and declarations use node kind and
half-open UTF-8 byte ranges. The other fields are table kind, quoted name
and numeric symbol flags. Internal names use an `@` prefix. Private names
omit TypeScript's transient class number because the owner identifies the
class. Diagnostic records contain code and byte range.

The runner sorts records, preserving declaration order within each symbol
and repeated diagnostics. A mismatch in any virtual file fails the fixture.
There are no expected failures. These comparisons cover the binding pass in
isolation. They do not compare error wording, reference targets, flow graphs,
type checking, cross-file links or JS output. The local Blood tests exercise
reference targets and recovery. Run `blood test -k "binding recovered" --seeds 1000`
to repeat the randomized check.

## Checker tests

`make checker` compares tsb with a [Go adapter](../tests/checker.go) that
creates an isolated TypeScript 7.1.2 program with its bundled library.
The [runner](../tests/checker.mjs) enumerates all 844 fixtures under
`conformance/types`. It runs 836 single-file and nine multi-file
configurations, including six JavaScript fixtures. The strict-mode matrix
runs one fixture twice. All three TSX fixtures run. Two load pinned React
declarations. The runner mounts `/.lib/` at `./lib/` in both hosts to preserve
source offsets, checks that both loaded every requested library and compares
the application records. Declaration files must have no diagnostics.
For legacy ES5/ES2015 target pairs the runner selects ES2015. The reference
receives supported fixture options and uses `skipLibCheck`. tsb receives
the strict-null, implicit-any, implicit-this, exact optional property,
strict bind/call/apply, catch variable and property-initialization settings.

A combined match requires the same diagnostic codes and byte ranges and
the same displayed types and byte ranges for all variable declarations with
a simple identifier name. The comparison preserves duplicate records and
ignores order. It does not check diagnostic wording, destructuring names,
every expression type, declaration output or emitted JS. Inference statistics
only include files containing an unannotated named variable. An incomplete
check cannot count as a match, even if its partial output happens to agree.

The current regression set contains 665 combined matches across 845 configurations.
All nine multi-file comparisons are required. When a fixture specifies
`@noImplicitReferences`, only its final file is a root. Other files remain
available for resolution. Every compared record includes the file identity.

The single-file suite has 656 matches, including 389 fixtures that require
diagnostics and 49 that expect neither diagnostics nor named variable
records. Diagnostic codes and ranges match in 667 configurations. All inferred
variables match in 356 of the 473 configurations with inference. These counts apply
to the pinned comparison only.

The [regression list](../tests/checker-passing.txt) records single-file matches.
A regression, crash or timeout fails the run. Known mismatches and unsupported
inputs are reported separately. After a build, use
`node tests/checker.mjs --details` to inspect differences and
`node tests/checker.mjs --record` to add new matches. Recording refuses
to remove passing cases. Reference output is cached under `.cache` by
upstream revision, adapter contents, filename, input and compiler options.

## Standard library tests

`make libraries` reads all 116 bundled `lib*.d.ts` files from the pinned Git
tree. The [runner](../tests/libraries.mjs) compares complete parser traces
and file-local binder tables, including diagnostics, against the Go
adapters. It writes the pinned declarations and notices to `.cache/tsb-lib`.
Separate semantic comparisons exercise ES5, ES2015, generic array methods
DOM overload selection and ESNext iterator augmentation. A separate load
test exercises all 115 selectable library names with a small application.
The semantic comparisons use `--lib` with the same libraries as the
reference adapter. The ES5, ES2015, DOM and ESNext examples check declaration
files too. Indexed and unindexed builds are compared with `--skipLibCheck`.
All twelve `.full` targets and ESNext with Web Worker declarations also run
with library checking enabled. A negative control verifies that invalid
interface inheritance still produces a diagnostic.

## Program tests

`make program` checks multiple files together. The [runner](../tests/program.mjs)
passes a virtual filesystem and root list to the Go adapter, then runs tsb
against the same sources in a temporary directory. It compares the file name
as well as each diagnostic and type record. These cases are separate from
the single-file checker count.

## Project builds

`make project` prepares the libraries and pinned npm compiler, then runs
[CLI tests](../tests/project.mjs) in temporary directories. Compare config
discovery, cross-file diagnostics, emitted paths and source contents.
Execute only locally authored programs with Node. Compare their output with
the reference build and check mapped stack traces with `--enable-source-maps`.
Keep unsupported-transform, output containment and `noEmitOnError` checks
alongside the successful builds.

## Adding a compiler case

1. Run `make conformance`. Search the pinned tree, for example
   `git --git-dir=.cache/typescript.git ls-tree -r --name-only HEAD tsc/testdata/tests/cases/conformance/scanner`.
2. Add the path relative to `tests/cases/` to `pending` in
   [the runner](../tests/conformance.mjs). Run `make oracle` to verify the
   adapter against published tsc. Investigate any difference before using the
   fixture. Never regenerate expectations from tsb.
3. Add a focused Blood regression test next to the relevant phase. Implement
   the behavior, then move the case into `required` once it matches. Run
   `make test conformance`. Only a clean unsupported response on a pending
   case can skip. Crashes, wrong output, and regressions fail.

The compiler adapter handles single-file inputs with no directives or a leading
ES2015 target. For the old ES5/ES2015 matrix it selects the only committed
variant, ES2015. It removes the directive and passes the target to tsc.
It checks JS, the diagnostic summary including positions and messages, and
exit status. It normalizes CRLF. It does not check annotated error excerpts,
source maps, declarations, types or symbols. Extend it using the upstream
[case parser](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/testrunner/test_case_parser.go)
before adding virtual files or options with multiple values. Keep editor
tests separate until there is a language service.

To change versions, update the tag and SHA in `tests/upstream.mjs` and the npm version
in the Makefile together. Move the old cached repo aside and run `make test scanner parser binder checker conformance oracle`.
