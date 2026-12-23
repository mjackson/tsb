# tsb

A TypeScript compiler written from scratch in [Blood](https://github.com/anomalyco/blood).
The scanner, parser and binder can run independently on TypeScript source. The parser
builds a syntax tree for declarations, types, expressions and statements, and
recovers from syntax errors. The binder collects declarations, merges symbols
and resolves lexical references within a file. The JS emitter accepts a smaller
subset covering literals, addition, unary minus and simple `var` declarations.
Cross-file linking and type checking are still ahead.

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
./tsb "$example/input.ts"
```

The CLI takes one UTF-8 file, writes JS to stdout and reports errors on stderr.
Exit 0 means success, 1 means a usage or I/O problem, and 3 means unsupported
syntax. Exit 2 means the compiler emitted JS with TypeScript diagnostics.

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
make conformance   # compare compiler diagnostics and emitted JavaScript
make oracle        # use npm to verify the same cases against tsc 7.1.2
```

The first run fetches a shallow bare copy of Microsoft/TypeScript in
`.cache/typescript.git` and checks its commit. Only `make oracle` needs npm.
The scanner, parser and binder comparisons also need tar and Go with
toolchain 1.27 available or automatic toolchain downloads enabled. The Go reference runs only in tests. The runners
never execute emitted JavaScript.

- [Compiler design and first milestones](docs/design.md)
- [Compiler survey, fixture selection and adding cases](docs/testing.md)
