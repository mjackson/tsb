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
| `syntax/ast.blood` | Define syntax kinds, half-open byte spans and ordered child nodes. |
| `syntax/parser.blood` | Drive parsing, lookahead and recovery through EOF. |
| `syntax/expressions.blood`, `operators.blood` | Parse unary, postfix, binary, conditional and assignment expressions by precedence. |
| `syntax/declarations.blood`, `statements.blood` | Parse declarations, members, blocks, control flow and modules. |
| `syntax/types.blood` | Parse references, generics, type operators, unions, intersections and signatures. |
| `diagnostics.blood` | Keep unsupported syntax distinct from source diagnostics. Convert byte offsets to one-based lines and UTF-16 columns. |
| `emitter.blood` | Borrow the source and syntax tree to print JS. |
| `binder.blood`, `checker.blood` | Reserved for symbol resolution and type checking. Both are stubs. |

Keep the CLI as the [effect boundary](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/effects.md).
The parser owns one source copy during parsing. The returned tree stores byte
ranges into the original input. For multi-file work, introduce a program that owns source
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
or a template continuation.
Regex pattern validation, JSX modes and JSDoc-specific tokenization are pending.
The Unicode 17.0 identifier tables can be regenerated with `node tools/unicode.mjs`
using a Node build with Unicode 17.0 data.

## Parser contract

`parse(source)` returns an owned tree, comment spans and syntax diagnostics.
Each node spans its leading trivia through the last token consumed. The
`start` field points at the first token for source slicing. Missing nodes have
zero-width spans. An explicit EOF node owns trailing trivia. Ordinary syntax
errors allow the parser to continue to the next statement or list element.
A progress check consumes an unexpected token if recovery stalls.

Recursive descent handles statements, declarations and types. Expression
precedence separates comma expressions from argument and initializer lists.
Separate lookahead scanners resolve ambiguous prefixes without adding
speculative errors to the result. Parsing is guarded at 96 recursive production
levels and 512 steps in left-nested chains. The parser reports a limit instead
of returning a truncated tree.

JavaScript parse inspection reads basic leading JSDoc `@type` annotations
on variable declarations. Full JSDoc parsing and JSX are still pending.
The compiler performs empty declaration list and trailing comma checks
after parsing. Emit rejects syntax outside its supported subset.

## Next milestones

1. **Binding.** Assign local symbols and resolve names across nested scopes.
2. **A typed program.** Bind local names, check primitive assignments and erase
   annotations during emit. The upstream
   [simpleTestSingleFile.ts](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/testdata/tests/cases/compiler/simpleTestSingleFile.ts)
   should produce TS2322 at line 1, column 7 and still emit JS. Pair it with a
   valid assignment and a reference to the declared name.
3. **Programs.** Add virtual files, compiler options and module resolution
   together. Expand the runner to model these before counting project cases.
