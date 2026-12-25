# CLI & `tsconfig.json` Reference

This reference lists the CLI commands, supported `tsconfig.json` options, exit
codes, and environment variables accepted by `tsb`.

## CLI modes

```sh
tsb [options]                              # compile using ./tsconfig.json
tsb -p, --project <path> [options]         # compile project at <path>
tsb -b, --build [projects...] [options]    # build composite project references
tsb lint [options] [files...]              # run the type-aware linter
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

### Linting (`tsb lint`)
- `tsb lint [options] [files...]` — run type-aware, binder-aware, and syntax lint rules over a project (`-p tsconfig.json` or auto-discovered `tsconfig.json`) or explicit source files
- `--fix` — apply non-overlapping autofixes to disk (writing through symlinks) and re-lint to report any remaining diagnostics. Only edits that keep behavior are applied: `eqeqeq` is rewritten only when an operand is a `typeof` expression or both are literals of the same type, a `debugger` statement becomes `;` (`{}` as the body of an `if`), and the type-aware rules never rewrite code. Comments are always kept. Each file is replaced in one step and keeps its mode, but a hard link to it keeps the old text. Read-only files are not changed
- `--format <pretty|compact|json|sarif>`, `--diagnosticsFormat <pretty|compact|json|sarif>` — choose human-readable output on stderr or structured JSON / SARIF 2.1.0 on stdout
- `--pretty [true|false]` — toggle ANSI colors in `pretty` mode (honors `NO_COLOR`)
- `--rule <name>=<off|warn|error>` — override the severity of individual rules (repeatable)
- `-p` / `--project <path>`, `--lib <name,...>`, `--libDir <dir>`, `--noLib`, `--skipLibCheck`
- Starter rules: `no-floating-promises`, `await-thenable`, `no-unnecessary-condition`, `no-unsafe-return`, `eqeqeq`, `no-debugger`, `no-unused-vars`, `prefer-const`
- `eqeqeq` allows `== null` and `!= null`; `no-unused-vars` ignores `_`-prefixed names, parameters before the last used one, and the classic JSX factory import; `no-floating-promises` checks `Promise` and its subtypes, not other thenables
- `prefer-const` can narrow the type of a variable to its literal (`let n = 1` is a `number`, `const n = 1` is `1`), so check the types again after `--fix`. A direct call of `eval` can assign variables without `tsb` seeing it: `prefer-const` still reports in such files, but does not rewrite them
- `no-floating-promises` reports a call when it names an `async` function, wherever that is declared, or when every signature of the callee is known to return a promise
- `no-unnecessary-condition` allows `true` and `1` as loop conditions
- `-p` lints `.tsx` files even when the project does not set `jsx`
- `await-thenable`, `no-unnecessary-condition`, and `no-unsafe-return` judge declared types and stay silent where a type depends on control flow or could not be inferred
- `no-unsafe-return` reports `any` that the source states (an annotation, an assertion, or a declared member or signature such as `JSON.parse`), from functions with and without a return type. It reports `any[]` when the function has no return type or returns an array of another type
- Known gaps, where these three rules report less than their typescript-eslint counterparts:
  - results of functions without a return type annotation, and of overloaded or generic calls (except calls that always return `any`)
  - optional chains, comparisons, and the operands of `!`, `&&`, and `||` as conditions
  - class members without a type annotation, variables imported from another file, array destructuring, destructuring with defaults, destructured properties that are not certain to be there, and callback parameters outside a direct call
  - for `no-unsafe-return`: values that a `typeof`, `instanceof`, or type guard test anywhere in the file may narrow, generators, `any` nested in type arguments such as `Set<any>`, callbacks whose expected return type is `any` or `void`, and `any` that comes from an operand: `x + 1`, `[x]`, and `new x()` where `x` is `any`, or an untyped `this`
  - for `no-floating-promises`: arrays of promises, overloaded callees where only some signatures return a promise, and callees whose promise is only inferred, such as a function without a return type that is not `async` but returns a promise
- A file with a construct that `--check` does not support is linted as far as possible, with a warning and exit code `3`. A fix that cannot be written is reported with exit code `1`
- Declaration files (`.d.ts`) and `.json` files are not linted. Naming one on the command line prints a note and does not change the exit code
- Files with syntax errors report `syntax-error` diagnostics (exit code `2`), cannot be suppressed, and are never rewritten by `--fix`
- Inline suppression: `// tsb-disable-next-line [rule1, rule2] [-- reason]` (or `/* tsb-disable-next-line ... */`) suppresses listed rules (or all rules when omitted) on the following line

## Options removed in TypeScript 7.0

`tsb` reports a diagnostic for legacy options removed in TypeScript 7.0:
`baseUrl`, `target: "es3"`, `moduleResolution: "classic"`, `outFile`, `out`,
`charset`, `keyofStringsOnly`, `noImplicitUseStrict`,
`suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`,
`importsNotUsedAsValues`, `preserveValueImports`, and `prepend`.

## Exit codes

| Exit code | Meaning |
| ---: | --- |
| `0` | Compilation or lint succeeded with no errors (warnings only still exit `0`) |
| `1` | CLI usage error, invalid configuration, or I/O failure |
| `2` | TypeScript syntax, semantic, or lint errors reported |
| `3` | Safety nesting limit exceeded or unsupported construct encountered |

## Environment variables & library path

| Setting | Purpose |
| --- | --- |
| `TSB_LIB_DIR` / `--libDir <dir>` | Override the bundled standard library directory (defaults to `../lib/tsb` relative to the `tsb` binary) |

---

← Previous: [Security & Safety](07_security.md) · [Table of Contents](README.md) · Next: [Blood API & Versioning](09_api_stability.md) →
