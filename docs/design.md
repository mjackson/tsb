# Compiler design

Start with one package, one `tsb` namespace and private functions across sibling
files. Blood's [style guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/style.md)
recommends subdirectories for related files and separate packages for capability,
FFI or dependency boundaries. The [package guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/packages.md)
explains how sibling `*_tests.blood` files stay out of normal builds. The
[Blood compiler](https://github.com/anomalyco/blood/blob/v0.0.19/compiler/package.blood)
uses explicit batches at a much larger scale. The default batches suffice here.

## Current path

| File under `src/` | Responsibility |
| --- | --- |
| `main.blood` | Request environment, filesystem and terminal services. Own the source text and translate results into process output. |
| `compiler.blood` | Expose a pure `compile(source)` entry point usable in tests. |
| `syntax/scanner.blood` | Advance through trivia, classify tokens and retain comments, byte spans and line breaks. |
| `syntax/names.blood`, `unicode.blood` | Classify keywords, private names and Unicode identifiers, including escapes. |
| `syntax/numbers.blood`, `strings.blood` | Decode literals and recover from bad digits and escapes. |
| `syntax/rescan.blood` | Let a parser reinterpret a slash, template substitution or closing angle bracket in context. |
| `syntax/ast.blood` | Define half-open spans and the current statement and expression subset. |
| `syntax/parser.blood` | Consume tokens through EOF. Reject any unsupported suffix. |
| `diagnostics.blood` | Keep unsupported syntax distinct from source diagnostics. Convert byte offsets to one-based lines and UTF-16 columns. |
| `emitter.blood` | Borrow the source and syntax tree to print JS. |
| `binder.blood`, `checker.blood` | Reserved for symbol resolution and type checking. Both are stubs. |

Keep the CLI as the [effect boundary](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/effects.md).
The core borrows source strings and stores byte ranges so it can reuse text without
copying every token. For multi-file work, introduce a program that owns source
files and indexes them by file ID. Keep per-file nodes in vectors with stable
indices. Store symbol and type information separately so checking never needs
to mutate syntax. Add a filesystem service for module resolution when imports
arrive and exercise it with Blood's in-memory filesystem.

## Scanner contract

`scan(mut scanner, source)` reads one token, with byte offsets into the same
borrowed UTF-8 source throughout a scan. A token's value holds its decoded
identifier, keyword or punctuation. String code units live in a reusable buffer
on the scanner so unpaired UTF-16 surrogates survive. Read them before scanning
the next string. Numeric values are computed from the token span on demand.
Malformed input records diagnostics and advances the cursor. EOF is stable.

The ordinary token stream leaves `>` separate and treats `/` as punctuation.
The parser can request a rescan when it recognizes a shift, a regular expression
or a template continuation. The current parser does not yet consume these forms.
Regex pattern validation, JSX modes and JSDoc-specific tokenization are pending.
The Unicode 17.0 identifier tables can be regenerated with `node tools/unicode.mjs`
using a Node build with Unicode 17.0 data.

## Next milestones

1. **Declarations and recovery.** Extend simple initialized `var` statements
   with `let`, `const`, declaration lists, type annotations and expression nodes.
   Recover at statement boundaries and guarantee progress on invalid input.
   Test missing declarators and trailing commas.
2. **A typed program.** Bind local names, check primitive assignments and erase
   annotations during emit. The upstream
   [simpleTestSingleFile.ts](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/testdata/tests/cases/compiler/simpleTestSingleFile.ts)
   should produce TS2322 at line 1, column 7 and still emit JS. Pair it with a
   valid assignment and a reference to the declared name.
3. **Programs.** Add virtual files, compiler options and module resolution
   together. Expand the runner to model these before counting project cases.
