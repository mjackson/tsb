# tsb

A TypeScript compiler written from scratch in [Blood](https://github.com/anomalyco/blood).
The scanner, parser, binder and checker can run independently on TypeScript source. The parser
builds a syntax tree for declarations, types, expressions and statements, and
recovers from syntax errors. The binder collects declarations, merges symbols
and resolves lexical references within a file. The checker supports a subset
of TypeScript across multiple source files. The JS emitter handles a smaller subset including
literals, addition, unary minus and simple typed `var`, `let` and `const`
declarations. The checker resolves relative TypeScript imports. Package
resolution and full compatibility are still ahead.

## Start here

Use [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19) with
its matching `std-store` and [platform prerequisites](https://github.com/anomalyco/blood/blob/v0.0.19/README.md#get-started).
The Makefile looks for `.cache/blood` first, then `blood` on PATH.
Override with `make BLOOD=/path/to/blood test` if needed.

```sh
make test          # Blood check, lint and unit tests
make build         # produces ./tsb
example=$(mktemp -d)
printf '12+30\n' > "$example/input.ts"
./tsb --scan "$example/input.ts"
printf 'const id = <T>(x: T) => x;\n' > "$example/identity.ts"
./tsb --parse "$example/identity.ts"
./tsb --bind "$example/identity.ts"
./tsb --check "$example/identity.ts"
printf 'const answer = 42;\n' > "$example/value.ts"
./tsb --types "$example/value.ts"
./tsb "$example/input.ts"
```

The emitter takes one UTF-8 file, writes JS to stdout and reports errors on stderr.
Exit 0 means success, 1 means a usage or I/O problem, 2 means diagnostics
and 3 means an unsupported operation or incomplete check. The default mode
can emit JS even when the checker reports errors.

`--check` reports errors without emitting JS. `--types` prints diagnostic
codes and types of named variables with UTF-8 byte ranges. Both accept multiple
files, for example `tsb --check model.ts app.ts`. Scripts share global declarations.
Modules keep their own scopes. The CLI follows relative static imports and
re-exports from each root. It tries TypeScript source and declaration files,
including `.js` to `.ts` substitution and directory indexes. With multiple
loaded files, each group of `--types` records starts with `file` followed
by a JSON-quoted path. Strict nulls,
implicit-any diagnostics and property initialization checks default to on.
To disable individual checks, use `--strictNullChecks=false`,
`--noImplicitAny=false` or `--strictPropertyInitialization=false` before
the filename. The checker can still miss errors on unsupported language
features. Use `tsc` for authoritative results.

To use real standard library declarations, run `make libraries` once and
select the desired libraries when checking a file.

```sh
./tsb --check --lib es2015,dom --skipLibCheck src/app.ts
```

`--lib` follows library references in the selected files. Use `--libDir DIR`
or `TSB_LIB_DIR` to override the default `.cache/tsb-lib` directory. Without
`--lib`, tsb uses its small built-in library. The full declaration checker
can still report errors inside valid upstream libraries. `--skipLibCheck`
omits semantic diagnostics in declaration files while preserving errors in
application source, parser errors and incomplete-check status.

`--scan` prints tokens and lexical errors. `--parse` prints the tree in preorder
with depth, syntax kind, start and end byte offsets, and selected operators.
Parser errors follow the tree with a TS code and byte range. `--bind` prints
local, member and export symbol tables followed by binding diagnostics.
All three inspection modes exit 0 on a completed traversal, including for invalid source. The
parser returns 3 if it reaches its nesting limit.

## Compatibility

The test tools use Git and Node.js (tested with Node 24). The compiler has no
Node dependency.

```sh
make scanner       # compare token streams with the pinned Go scanner
make parser        # compare syntax trees and parse errors against TypeScript
make binder        # compare symbol tables and binder errors against TypeScript
make checker       # compare diagnostics and variable types with TypeScript
make libraries     # prepare and test the pinned standard libraries
make program       # compare multi-file checks against a single tsgo program
make conformance   # compare compiler diagnostics and emitted JavaScript
make oracle        # use npm to verify the same cases against tsc 7.1.2
```

The first run fetches a shallow bare copy of Microsoft/TypeScript in
`.cache/typescript.git` and checks its commit. Only `make oracle` needs npm.
The scanner, parser, binder and checker comparisons also need tar and Go with
toolchain 1.27 available or automatic toolchain downloads enabled. The Go reference runs only in tests. The runners
never execute emitted JavaScript.

- [Compiler design and first milestones](docs/design.md)
- [Compiler survey, fixture selection and adding cases](docs/testing.md)
