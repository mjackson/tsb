# CLI & `tsconfig.json` Reference

This reference lists the CLI commands, supported `tsconfig.json` options, exit
codes, and environment variables accepted by `tsb`.

## CLI modes

```sh
tsb [options]                              # compile using ./tsconfig.json
tsb -p, --project <path> [options]         # compile project at <path>
tsb -b, --build [projects...] [options]    # build composite project references
tsb fmt [options] <files-or-dirs...>       # format JS/TS/JSX/TSX source files
tsb --init                                 # create a starter tsconfig.json
tsb @<file>                                # read CLI arguments from a response file
tsb -v, --version                          # print version
tsb -h, --help                             # print CLI help
```

Boolean CLI flags accept `--flag`, `--flag=true`, `--flag=false`,
`--flag true`, or `--flag false`.

## Supported `tsconfig.json` options

### Modules & resolution
- `module`: `esnext`, `es2022`, `es2020`, `es2015`, `commonjs`, `node16`, `node18`, `node20`, `nodenext`, `preserve`
- `moduleResolution`: `bundler`, `node16`, `nodenext`, `node` / `node10`
- `resolvePackageJsonExports`, `resolvePackageJsonImports`, `customConditions`, `typesVersions`, `paths`, `rootDirs`, `typeRoots`, `types`
- `esModuleInterop`, `allowSyntheticDefaultImports`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `isolatedModules`, `moduleDetection` (`auto` | `legacy` | `force`)
- `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `resolveJsonModule`, `allowArbitraryExtensions`, `allowUmdGlobalAccess`, `preserveSymlinks`, `forceConsistentCasingInFileNames`

### Targets & emit
- `target`: `es2015` through `es2026`, `esnext`
- `useDefineForClassFields` (`true` | `false`), class fields, `#private` fields and methods, static blocks, `using` / `await using`, TC39 Stage 3 and `experimentalDecorators`, `emitDecoratorMetadata`, `importHelpers` (`tslib`), `downlevelIteration`, `noEmitHelpers`
- `jsx`: `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev`, plus `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, and per-file `@jsx`, `@jsxFrag`, `@jsxImportSource`, `@jsxRuntime` pragmas
- `declaration` (`-d`), `declarationMap`, `emitDeclarationOnly`, `declarationDir`, `isolatedDeclarations`, `stripInternal`, `preserveConstEnums`
- `outDir`, `rootDir`, `sourceMap`, `inlineSourceMap`, `inlineSources`, `sourceRoot`, `mapRoot`, `removeComments`, `newLine` (`lf` | `crlf`), `noEmit`, `noEmitOnError`
- `--minify [true|false]` — minify emitted JavaScript (constant folding, dead-code elimination, scope-safe identifier mangling, and whitespace/comment stripping; works in project mode and with `--transpile --minify <file>`; local functions and classes are renamed too, so code that reads `Function.prototype.name` or `toString()` sees the short names; `.jsx` output is left unminified)

### Type checking & strictness
- `strict`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitAny`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict`, `exactOptionalPropertyTypes`
- `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noUncheckedSideEffectImports`, `allowUnusedLabels`, `allowUnreachableCode`
- `allowJs`, `checkJs`, `// @ts-check`, `// @ts-nocheck`, `// @ts-ignore`, `// @ts-expect-error` (`TS2578`)
- `lib`, `noLib`, `libReplacement`, `skipLibCheck`, `skipDefaultLibCheck`

### Diagnostics & inspection
- `--pretty [true|false]` — ANSI colorized excerpts and squiggles (defaults to plain when piped)
- `--diagnosticsFormat <pretty|compact|json|sarif>`, `--format <pretty|compact|json|sarif>` — select human-readable (`pretty` / `compact`) or structured machine-readable (`json` / `sarif` 2.1.0, written to stdout) diagnostic output
- `--diagnostics`, `--extendedDiagnostics` — performance counts and per-phase timings
- `--explainFiles`, `--listFiles`, `--listEmittedFiles` — file inclusion and emit lists
- `--generateTrace <dir>` — Chrome Trace Event JSON profiling output
- `--showConfig` — resolved effective `tsconfig.json`
- `--traceResolution` — step-by-step module resolution log
- `--noErrorTruncation`, `--preserveWatchOutput`

### Incremental, watch & solution builds
- `incremental`, `composite`, `tsBuildInfoFile` (defaults to `.tsbbuildinfo`)
- `-b` / `--build`: `--force`, `--verbose`, `--dry`, `--clean`, `--stopBuildOnErrors`, `-w` / `--watch`
- `-w` / `--watch`: native OS file watching (macOS FSEvents, Linux `inotify` + `epoll`)

### Code formatting (`tsb fmt`)
- `-c`, `--check` — check formatting without modifying files; print each unformatted file path and exit `1` if any differ, or exit `0` when all files are formatted
- `-w`, `--write` — rewrite modified files in place
- `--print-width <N>` — preferred maximum line width (default: `80`)
- `--tab-width <N>` — columns per indentation level (default: `2`)
- `--use-tabs` — indent with tabs instead of spaces
- `--semi` / `--no-semi` — emit semicolons (default) or omit them with ASI-safe leading semicolons
- `--single-quote` — prefer single quotes for string literals
- `--trailing-comma <none|es5|all>` — trailing comma style (default: `all`)

Without `--check` or `--write`, passing a single file prints formatted output to
stdout without modifying the file; passing multiple files requires `--check` or
`--write`. Directory arguments recursively discover `.ts`, `.tsx`, `.mts`,
`.cts`, `.js`, `.jsx`, `.mjs`, and `.cjs` files while skipping `node_modules`
and `.git`. JSX parsing is enabled automatically for `.tsx` files and for every
JavaScript file. Files containing syntax errors, or nested too deeply to
format, are left unchanged and named on stderr, with the line and column of the
first syntax error. The command then exits `2` for a syntax error or `3` for the
nesting limit, in every mode. A modifier or decorator in front of something that
cannot have one, such as `declare if (x) {}`, counts as a syntax error.

When the last argument of a call is a function, object or array, the rest of the
call stays on one line with it if it fits, as in `it("name", () => {`. The same
goes for a function followed by one short argument, as in
`useEffect(() => {...}, [deps])`. Otherwise each argument gets its own line.

The braces of an only parameter open beside its parenthesis, as in
`function Card({`, and those of its type break with them. The body of an `if`,
`else` or loop without braces goes on its own line when it does not fit.

JSX is laid out as Prettier does it. An element that needs several lines goes in
parentheses on lines of its own after `return`, `=>`, `=`, `&&`, `?` and `:`, and
one that fits on a line has none. Attributes get a line each only when the
opening tag does not fit, and text is filled to the print width. A space that a
line break would remove is written as `{" "}`. Text with several spaces in a row,
or with Unicode spaces beside a possible line break, is kept as written.

A file or directory that cannot be read, a file that cannot be written, and a
file with another extension are reported on stderr, and the command exits `1`.
None of these problems stops the remaining files from being processed, and the
highest exit code applies. A path that does not exist ends the command before it
changes anything.

Each changed file is replaced as a whole, so an interrupted run never leaves a
partly written file. Writing through a symbolic link changes the file it points
to, but a hard link is separated from its other names. Output uses `\n` line
endings and keeps a leading byte order mark. With a very small `--print-width`,
a file with comments in the middle of expressions can need a second run to
settle.

A `// @ts-ignore` or `// @ts-expect-error` comment covers only the next line. When
the formatter breaks that line, the error can move out from under the comment, so
rerun the type checker after formatting code that uses them.

## Options removed in TypeScript 7.0

`tsb` reports a diagnostic for legacy options removed in TypeScript 7.0:
`baseUrl`, `target: "es3"`, `moduleResolution: "classic"`, `outFile`, `out`,
`charset`, `keyofStringsOnly`, `noImplicitUseStrict`,
`suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`,
`importsNotUsedAsValues`, `preserveValueImports`, and `prepend`.

## Exit codes

| Exit code | Meaning |
| ---: | --- |
| `0` | Compilation succeeded with no diagnostics |
| `1` | CLI usage error, invalid configuration, or I/O failure |
| `2` | TypeScript syntax or semantic diagnostics reported, or `tsb fmt` skipped a file with syntax errors |
| `3` | Safety nesting limit exceeded or unsupported construct encountered |

## Environment variables & library path

| Setting | Purpose |
| --- | --- |
| `TSB_LIB_DIR` / `--libDir <dir>` | Override the bundled standard library directory (defaults to `../lib/tsb` relative to the `tsb` binary) |

---

← Previous: [Security & Safety](07_security.md) · [Table of Contents](README.md) · Next: [Blood API & Versioning](09_api_stability.md) →
