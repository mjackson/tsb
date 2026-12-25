# CLI & `tsconfig.json` Reference

This reference lists the CLI commands, supported `tsconfig.json` options, exit
codes, and environment variables accepted by `tsb`.

## CLI modes

```sh
tsb [options]                              # compile using ./tsconfig.json
tsb -p, --project <path> [options]         # compile project at <path>
tsb -b, --build [projects...] [options]    # build composite project references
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
- `useDefineForClassFields` (`true` | `false`), class fields, `#private` fields and methods, static blocks, `using` / `await using`, TC39 Stage 3 and `experimentalDecorators`, `emitDecoratorMetadata`, `importHelpers` (`tslib`), `noEmitHelpers`
- `jsx`: `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev`, plus `jsxFactory`, `jsxFragmentFactory`, `reactNamespace`, `jsxImportSource`, and per-file `@jsx`, `@jsxFrag`, `@jsxImportSource`, `@jsxRuntime` pragmas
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

## Options removed in TypeScript 7.0

`tsb` reports `baseUrl`, `outFile`, and `downlevelIteration` as errors (TS5102)
and continues as if they were not set. It does not run with these options:
`target: "es3"`, `moduleResolution: "classic"`, `out`,
`charset`, `keyofStringsOnly`, `noImplicitUseStrict`,
`suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`,
`importsNotUsedAsValues`, `preserveValueImports`, and `prepend`.

## Options that contradict each other

`tsb` reports the same errors as `tsc` for options that cannot be combined. It
still writes output (unless `noEmitOnError` is set), exits with status 2, and
hides errors in files until the options are fixed. The most common are:

- `moduleResolution: "node16"` or `"nodenext"` needs a Node.js `module`, such as
  `nodenext` (TS5110).
- `moduleResolution: "bundler"` cannot be used with a Node.js `module` (TS5095,
  TS5109).
- `paths` values must be relative or absolute, such as `./src/*` (TS5090).
- `jsxFactory` and `jsxFragmentFactory` cannot be used with `jsx: "react-jsx"`
  (TS5089).
- `sourceMap` cannot be used with `inlineSourceMap` (TS5053).
- `declarationMap` and `emitDeclarationOnly` need `declaration` or `composite`
  (TS5069).

## `outDir` without `rootDir`

Output paths follow the inputs' paths below the directory of `tsconfig.json`.
Set `rootDir` when all inputs are in a subdirectory: with `outDir: "dist"`,
`src/main.ts` becomes `dist/main.js` with `rootDir: "src"` and
`dist/src/main.js` with `rootDir: "."`. Without it `tsb` reports TS5011, as
`tsc` does. Projects with `composite` do not need it.

## Outputs that would replace an input

An output that would replace an input file (TS5055), such as a `.js` file
compiled with `allowJs` and no `outDir`, or that two inputs would write (TS5056)
is an error. That output is not written; the others are.

## Exit codes

| Exit code | Meaning |
| ---: | --- |
| `0` | Compilation succeeded with no diagnostics |
| `1` | CLI usage error, invalid configuration, or I/O failure |
| `2` | TypeScript syntax or semantic diagnostics reported |
| `3` | Safety nesting limit exceeded or unsupported construct encountered |

## Environment variables & library path

| Setting | Purpose |
| --- | --- |
| `TSB_LIB_DIR` / `--libDir <dir>` | Override the bundled standard library directory (defaults to `../lib/tsb` relative to the `tsb` binary) |

---

← Previous: [Security & Safety](07_security.md) · [Table of Contents](README.md) · Next: [Blood API & Versioning](09_api_stability.md) →
