# Chapter 1: Migration & CLI Reference

`tsb` is a drop-in CLI replacement for `tsc` and `tsgo` across single projects,
project-reference monorepos (`-b`), watch workflows (`-w`), and CI pipelines,
with no Node.js or Go runtime required.

## Quick start

Replace `tsc` or `tsgo` in `package.json` scripts or CI:

```sh
tsb --noEmit
tsb -p tsconfig.json
tsb -b
tsb -w
```

Run `tsb --init` to scaffold a modern `tsconfig.json`, or `tsb --help` to list
all supported flags.

## Supported `tsconfig.json` and CLI options

### Modules & resolution
- `module`: `esnext`, `es2022`, `es2020`, `es2015`, `commonjs`, `node16`, `node18`, `node20`, `nodenext`, `preserve`
- `moduleResolution`: `bundler`, `node16`, `nodenext`, `node` / `node10`
- `resolvePackageJsonExports`, `resolvePackageJsonImports`, `customConditions`, `typesVersions`, `paths`, `rootDirs`, `typeRoots`, `types`
- `esModuleInterop`, `allowSyntheticDefaultImports`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `isolatedModules`, `moduleDetection` (`auto` | `legacy` | `force`)
- `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `resolveJsonModule`, `allowArbitraryExtensions`, `allowUmdGlobalAccess`, `preserveSymlinks`, `forceConsistentCasingInFileNames`

### Targets & emit
- `target`: `es2015` through `es2026`, `esnext`
- `useDefineForClassFields` (`true` and `false`), class fields, `#private` fields and methods, static blocks, `using` / `await using`, TC39 Stage 3 and `experimentalDecorators`, `emitDecoratorMetadata`, `importHelpers` (`tslib`), `noEmitHelpers`
- `jsx`: `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev`, plus `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, and per-file `@jsx`, `@jsxFrag`, `@jsxImportSource`, `@jsxRuntime` pragmas
- `declaration`, `declarationMap`, `emitDeclarationOnly`, `declarationDir`, `isolatedDeclarations`, `stripInternal`, `preserveConstEnums`
- `sourceMap`, `inlineSourceMap`, `inlineSources`, `sourceRoot`, `mapRoot`, `removeComments`, `newLine` (`lf` | `crlf`), `noEmit`, `noEmitOnError`

### Type checking & strictness
- `strict`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitAny`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict`, `exactOptionalPropertyTypes`
- `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noUncheckedSideEffectImports`, `allowUnusedLabels`, `allowUnreachableCode`
- `allowJs`, `checkJs`, `// @ts-check`, `// @ts-nocheck`, `// @ts-ignore`, `// @ts-expect-error` (`TS2578`)
- `lib`, `noLib`, `libReplacement`, `skipLibCheck`, `skipDefaultLibCheck`

### Diagnostics & CLI ergonomics
- `-h` / `--help`, `-v` / `--version`, `--init`
- `@response-file` argument files and space-separated boolean flags (`--strict false`, `--pretty false`)
- `--pretty` (ANSI colorized source excerpts and squiggles) and `--pretty false` (plain output)
- `--diagnostics`, `--extendedDiagnostics`, `--explainFiles`, `--listFiles`, `--listEmittedFiles`, `--generateTrace <dir>`, `--showConfig`, `--traceResolution`, `--noErrorTruncation`, `--preserveWatchOutput`

### Incremental, watch & solution builds
- `--incremental`, `composite`, `tsBuildInfoFile` (`.tsbbuildinfo` or `.tsbuildinfo`)
- `-b` / `--build` with parallel topological-wave execution, `--force`, `--verbose`, `--dry`, `--clean`, `--stopBuildOnErrors`, `--watch`
- `-w` / `--watch` backed by native OS file notifications (macOS FSEvents, Linux `inotify` + `epoll`) with debounced rebuilds

## Options removed in TypeScript 7.0

Matching TypeScript 7 (`tsgo`), `tsb` diagnoses options removed in TS 7.0:

- `baseUrl` — replace with relative entries in `paths`
- `target: "es3"` — use `es2015` or newer
- `moduleResolution: "classic"` — use `bundler`, `nodenext`, or `node16`
- `outFile`, `out`, `charset`, `keyofStringsOnly`, `noImplicitUseStrict`, `suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`, `importsNotUsedAsValues`, `preserveValueImports`, `prepend`

## Exit codes & intentional differences

| Exit code | Meaning |
| ---: | --- |
| `0` | Compilation succeeded with no diagnostics |
| `1` | CLI usage error, invalid configuration, or I/O failure |
| `2` | TypeScript syntax or semantic diagnostics reported |
| `3` | Nesting limit exceeded or unsupported construct encountered |

- **Build info format:** `tsb` uses its own versioned `tsb-build-3` cache format (defaulting to `.tsbbuildinfo`). Repositories running both `tsc` and `tsb` in the same directory can keep separate `tsBuildInfoFile` paths.
- **Plain vs. pretty output:** Piped output defaults to plain diagnostics for deterministic log parsing; pass `--pretty` (or `"pretty": true`) for colorized excerpts.
- **Standard library discovery:** Packaged binaries automatically locate bundled libraries in `../lib/tsb` relative to the executable. Override with `--libDir` or `TSB_LIB_DIR`.

## CI usage

```yaml
- name: Type-check & build
  run: tsb -b --pretty false --diagnostics
```

For multi-package monorepos, `tsb -b` builds independent project-reference DAG
branches in parallel and coordinates build metadata with atomic `.lock` files.

---

[Table of Contents](../README.md#table-of-contents) · Next: [Chapter 2: Compiler Architecture](design.md) →
