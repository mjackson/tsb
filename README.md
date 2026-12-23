# tsb

A TypeScript compiler written from scratch in [Blood](https://github.com/anomalyco/blood).
The scanner, parser, binder and checker can run independently on TypeScript source. The parser
builds a syntax tree for declarations, types, expressions and statements, and
recovers from syntax errors. The binder collects declarations, merges symbols
and resolves lexical references within a file. The checker supports a subset
of TypeScript across multiple source files. Project builds can resolve installed packages,
erase TypeScript syntax and emit modern ES modules with source maps.
See the [roadmap](roadmap.md) for verified coverage and remaining work.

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

## Build a standalone package

`make package` creates and tests a native archive for the build host and
writes it with a SHA-256 checksum in `.cache/dist`. Packaging needs Blood,
Git, Node.js and tar. Set `BLOOD_HOME` to the directory containing Blood's
`LICENSE` and `THIRD-PARTY-NOTICES.md` if they are stored separately from
the compiler. Extract the archive and keep `bin` and `lib` together. Run
`bin/tsb --version` or add its `bin` directory to your search path.

The package includes the pinned TypeScript declarations and their notices.
The compiler runs without Blood, Go or Node.js. Running the generated
JavaScript requires a suitable JavaScript runtime.

## Compile a project

```sh
make libraries
./tsb -p path/to/tsconfig.json --showConfig
./tsb -p path/to/tsconfig.json --noEmit --listFiles
./tsb -p path/to/tsconfig.json
```

For example, use this configuration for an ES module application with
explicit `.js` import extensions and `"type": "module"` in `package.json`.

```json
{
  "compilerOptions": {
    "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler",
    "rootDir": "src", "outDir": "dist", "noEmitOnError": true,
    "lib": ["es2015", "dom"], "skipLibCheck": true,
    "sourceMap": true, "inlineSources": true
  },
  "include": ["src/**/*.ts"]
}
```

Run `node path/to/dist/index.js` for a project with a `src/index.ts` entry.
The [project tests](tests/project.mjs) include a working application.
With no arguments, tsb reads `tsconfig.json` in the working directory.
Use `inlineSourceMap` in place of `sourceMap` for embedded maps.

Use `allowJs` to include JavaScript in a project and `checkJs` for JS
diagnostics. Set `outDir` to keep generated files separate from the inputs.
A leading `// @ts-check` or `// @ts-nocheck` overrides the file's JS checking
setting. Support for JSDoc and CommonJS conventions is partial.

For TSX, set `"jsx": "preserve"` to emit `.jsx` for a separate transform.
Use `"jsx": "react"` for JavaScript factory calls. The defaults are
`React.createElement` and `React.Fragment`. Override them with `jsxFactory`
and `jsxFragmentFactory`. `--transpile FILE.tsx` uses the classic defaults.
For automatic runtime imports use `"jsx": "react-jsx"` and optionally
`jsxImportSource`. The runtime package must be available when the emitted
code runs. Complex key expressions and the development runtime remain
unsupported.

For a package build, add `--declaration` to emit types alongside JavaScript.
To generate only declarations and their maps in a separate directory, run

```sh
./tsb -p path/to/tsconfig.json --declaration --emitDeclarationOnly --declarationMap --declarationDir types
```

The initial declaration emitter supports named functions, overloads,
interfaces, aliases, variables, classes and enums. It can miss dependencies
on private or imported types. Check a separate consumer before publishing.

Project builds use the standard library graph for the configured target.
The default target is ES2026. A source checkout needs `make libraries` once. Use `--lib` to override the graph or `--noLib` to
supply your own global definitions. Use `--traceResolution` to inspect imports.

For local JSON data, project builds support `resolveJsonModule`. It defaults
to true under bundler resolution. A default import carries the shape of the
JSON value. ESM output preserves `with {type: "json"}`. Builds with `outDir`
copy the data alongside the JavaScript, and declaration-only builds omit it.

Set `"module": "commonjs"` for CommonJS output. Explicit `.cts` files
produce `.cjs` and `.mts` files produce `.mjs`. Initial support covers
named, default and namespace imports, live exports, re-exports and
`import = require()` / `export =`. Cycles and interop need wider testing.

Class initialization checks use the target and `useDefineForClassFields`.
The compiler can check projects that use assignment-style fields with
`--noEmit`. JavaScript emission requires native class field semantics.

Project emit preserves modern JavaScript syntax. Target-specific lowering,
full module resolution modes and many compiler
options are still missing. Unknown compiler options produce an error.
Use `--transpile FILE.ts` for modern JavaScript on stdout without type checking.
The original single-file command `tsb FILE.ts` checks and prints a narrower
subset of expressions, control flow, variables, classes and enums for exact baseline comparisons.

## Repeat builds

Add `--incremental` to a project build to reuse a successful result when
the compiler, configuration, roots, dependencies and outputs are unchanged.
tsb stores a `.tsbbuildinfo` file in the output directory or next to the
project configuration. If you specify `tsBuildInfoFile`, use a separate
file for tsb and tsc. Their cache formats differ.

Changed projects get a full check. Incremental builds reuse JavaScript and
maps when the source digest, compiler settings and output stamps still match.
They regenerate declarations because imported types may have changed. Files
with identical generated contents keep their timestamps. Missing outputs or
damaged metadata cause a rebuild.
File listings, type traces and resolution traces always run the compiler.

Run `./tsb -p path/to/project --watch` to recheck after edits. The watcher
polls file metadata, root discovery and effective project options. It backs
off to one poll per second when idle. Interrupt it with Ctrl+C. Each change
currently triggers a fresh project check.

## Project references

Use `./tsb -b` for a solution with a top-level `references` array. Mark
dependencies with `"composite": true` to emit declarations and incremental
build information. Referenced source files resolve to their declaration
outputs. The build checks for cycles and stops at the first failed project.

```sh
./tsb -b path/to/solution --dry
./tsb -b path/to/solution --verbose
./tsb -b path/to/solution --force
./tsb -b path/to/solution --watch
./tsb -b path/to/solution --clean --dry
```

`--clean` removes matching generated files for current roots. It preserves
modified files, unrelated files and outputs missing from tsb's metadata.
Preview the paths first with `--dry`. Solution watch mode can skip a consumer
when an upstream implementation changes without altering the declaration
files the consumer reads.

## Diagnostics and inspection

Diagnostics go to stderr.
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
`--noImplicitAny=false`, `--useUnknownInCatchVariables=false` or
`--strictPropertyInitialization=false` before
the filename. The checker can still miss errors on unsupported language
features. Use `tsc` for authoritative results.

To use real standard library declarations, run `make libraries` once and
select the desired libraries when checking a file. This also builds optional
indexes that speed up `--skipLibCheck` for large libraries.

```sh
./tsb --check --lib es2015,dom --skipLibCheck src/app.ts
```

`--lib` follows library references in the selected files. Use `--libDir DIR`
or `TSB_LIB_DIR` to override library lookup. The compiler looks for packaged
libraries in `../lib/tsb` relative to its executable or `.cache/tsb-lib` in
a source checkout. The file-only `--check` and `--types` modes use a small
intrinsic library when `--lib` is omitted. `--skipLibCheck`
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
make verify        # run the full local compatibility and package checks
make verify-blood  # run seeded properties and guarded native release tests
make corpus        # compare syntax and symbols across the pinned corpus
make scanner       # compare token streams with the pinned Go scanner
make parser        # compare syntax trees and parse errors against TypeScript
make binder        # compare symbol tables and binder errors against TypeScript
make checker       # compare diagnostics and variable types with TypeScript
make semantics     # compare virtual class, interface and control-flow projects
make libraries     # prepare and test the pinned standard libraries
make project       # compare CLI builds, runtime results and source maps
make program       # compare multi-file checks against a single tsgo program
make conformance   # compare compiler diagnostics and emitted JavaScript
make bench-build   # compare fresh native project builds with tsgo
make bench-declarations # compare declaration builds on pinned TypeScript sources
make bench-repeat  # compare unchanged builds and single-file edits
make oracle        # use npm to verify the same cases against tsc 7.1.2
```

The first run fetches a shallow bare copy of Microsoft/TypeScript in
`.cache/typescript.git` and checks its commit. `make project`, `make bench-build`, `make bench-repeat`, `make bench-declarations` and `make oracle` need npm.
The scanner, parser, binder and checker comparisons also need tar and Go with
toolchain 1.27 available or automatic toolchain downloads enabled. The Go reference runs only in tests. Only locally authored test programs are executed.

- [Compiler design and first milestones](docs/design.md)
- [Compiler survey, fixture selection and adding cases](docs/testing.md)
