# Migrating from `tsc` / `tsgo` to `tsb`

`tsb` is a native TypeScript compiler written in Blood targeting Microsoft
TypeScript 7.1.2 (`tsgo`) compatibility. It is designed as a drop-in CLI
compiler for projects, monorepos (`-b`), watch workflows (`-w`), and CI
pipelines without requiring Node.js or Go at runtime.

## Quick start

Replace `tsc` or `tsgo` with `tsb` in `package.json` scripts or CI:

```sh
tsb --noEmit
tsb -p tsconfig.json
tsb -b
tsb -w
```

Run `tsb --init` to scaffold a modern `tsconfig.json`, or `tsb --help` to list
all supported CLI flags.

## Supported `tsconfig.json` and CLI options

### Module & resolution
- `module`: `esnext`, `es2022`, `es2020`, `es2015`, `commonjs`, `node16`, `node18`, `node20`, `nodenext`, `preserve`
- `moduleResolution`: `bundler`, `node16`, `nodenext`, `node` / `node10`
- `resolvePackageJsonExports`, `resolvePackageJsonImports`, `customConditions`, `typesVersions`, `paths`, `rootDirs`, `typeRoots`, `types`
- `esModuleInterop`, `allowSyntheticDefaultImports`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `isolatedModules`, `moduleDetection` (`auto` | `legacy` | `force`)
- `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `resolveJsonModule`, `allowArbitraryExtensions`, `allowUmdGlobalAccess`, `preserveSymlinks`, `forceConsistentCasingInFileNames`

### Targets & emit
- `target`: `es2015`, `es2016`, `es2017`, `es2018`, `es2019`, `es2020`, `es2021`, `es2022`, `es2023`, `es2024`, `es2025`, `es2026`, `esnext`
- `useDefineForClassFields` (`true` and `false`), class fields, `#private` fields/methods, static blocks, `using`/`await using`, TC39 Stage 3 & `experimentalDecorators`, `emitDecoratorMetadata`, `importHelpers` (`tslib`), `noEmitHelpers`
- `jsx`: `preserve`, `react`, `react-native`, `react-jsx`, `react-jsxdev`, plus `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, and per-file `@jsx`, `@jsxFrag`, `@jsxImportSource`, `@jsxRuntime` pragmas
- `declaration`, `declarationMap`, `emitDeclarationOnly`, `declarationDir`, `isolatedDeclarations`, `stripInternal`, `preserveConstEnums`
- `sourceMap`, `inlineSourceMap`, `inlineSources`, `sourceRoot`, `mapRoot`, `removeComments`, `newLine` (`lf` | `crlf`), `noEmit`, `noEmitOnError`

### Type checking & strictness
- `strict`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitAny`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict`, `exactOptionalPropertyTypes`
- `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noUncheckedSideEffectImports`, `allowUnusedLabels`, `allowUnreachableCode`
- `allowJs`, `checkJs`, `// @ts-check`, `// @ts-nocheck`, `// @ts-ignore`, `// @ts-expect-error` (`TS2578`)
- `lib`, `noLib`, `libReplacement`, `skipLibCheck`, `skipDefaultLibCheck`

### Ergonomics & diagnostics
- `-h` / `--help`, `-v` / `--version`, `--init`
- `@response-file` argument files and space-separated boolean flags (`--strict false`, `--pretty false`)
- `--pretty` (ANSI colorized source excerpts and squiggles) / `--pretty false` (CI-friendly plain output)
- `--diagnostics`, `--extendedDiagnostics`, `--explainFiles`, `--listFiles`, `--listEmittedFiles`, `--generateTrace <dir>`, `--showConfig`, `--traceResolution`, `--noErrorTruncation`, `--preserveWatchOutput`

### Incremental, watch & solution builds
- `--incremental`, `composite`, `tsBuildInfoFile` (`.tsbbuildinfo` or `.tsbuildinfo`)
- `-b` / `--build` with topological wave parallelism, `--force`, `--verbose`, `--dry`, `--clean`, `--stopBuildOnErrors`, `--watch`
- `-w` / `--watch` powered by native OS notifications (macOS FSEvents, Linux `inotify`+`epoll`, Windows IOCP `ReadDirectoryChangesW`) with debounced rebuilds

## TypeScript 7.0 removed options

Matching TypeScript 7 (`tsgo`), `tsb` diagnoses options removed in TS 7.0:
- `baseUrl` — replace with relative entries in `paths`
- `target: "es3"` — use `es2015` or newer
- `moduleResolution: "classic"` — use `bundler`, `nodenext`, or `node16`
- `outFile`, `out`, `charset`, `keyofStringsOnly`, `noImplicitUseStrict`, `suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`, `importsNotUsedAsValues`, `preserveValueImports`, `prepend`

## Intentional differences & exit codes

- **Exit codes:**
  - `0` — compilation succeeded with no diagnostics
  - `1` — CLI usage error, invalid configuration, or I/O failure
  - `2` — TypeScript syntax or type diagnostics reported
  - `3` — nesting limit exceeded or unsupported construct encountered
- **Build info format:** `tsb` uses its own versioned `tsb-build-3` incremental cache format. If a repository runs both `tsc` and `tsb` in the same directory, configure separate `tsBuildInfoFile` paths or keep `tsb`'s default `.tsbbuildinfo` file.
- **Plain vs pretty output:** `tsb` emits plain diagnostics by default when piped for deterministic log parsing; pass `--pretty` (or `"pretty": true`) to enable colorized excerpts and squiggles.
- **Standard library discovery:** Packaged binaries automatically locate bundled libraries in `../lib/tsb` relative to the `tsb` executable. Override with `--libDir` or `TSB_LIB_DIR`.

## CI usage

```yaml
- name: Type-check & build
  run: tsb -b --pretty false --diagnostics
```

For large monorepos, `tsb -b` automatically builds independent project-reference DAG branches in parallel with atomic `.lock` files around build metadata.
