# Chapter 2: Configuring Projects & Modules

Most `tsb` behavior is controlled through `tsconfig.json`. This chapter covers
how to configure module resolution, path aliases, standard libraries, and
JavaScript checking so your project resolves cleanly the first time.

## Choosing `module` and `moduleResolution`

Two settings cover almost every modern TypeScript project:

**Node.js packages (ESM or dual ESM/CJS):**
```json
{
  "compilerOptions": {
    "module": "nodenext",
    "moduleResolution": "nodenext"
  }
}
```
With `nodenext`, `tsb` respects `"type": "module"` in `package.json`, `.mts` /
`.cts` extensions, `exports` and `imports` maps, and requires explicit file
extensions on relative imports (for example `./utils.js`).

**Apps compiled by a bundler (Vite, esbuild, Rolldown, Webpack):**
```json
{
  "compilerOptions": {
    "module": "esnext",
    "moduleResolution": "bundler",
    "noEmit": true
  }
}
```
With `bundler`, extensionless relative imports and package `exports` work
together, and `tsb` focuses purely on type-checking while your bundler handles
output.

### Modern import hygiene

- **`verbatimModuleSyntax: true`** keeps value imports as written and requires
  `import type` for type-only imports — making emit predictable for both `tsb`
  and external transpilers.
- **`erasableSyntaxOnly: true`** rejects TypeScript constructs that require
  runtime code generation (such as enums and namespaces), useful when targeting
  Node.js native type-stripping.
- **`allowImportingTsExtensions: true`** lets you write `import "./foo.ts"`
  when using `--noEmit` or `rewriteRelativeImportExtensions: true`.

## Sharing configs with `extends` and `${configDir}`

Projects can inherit from local base configs or installed npm preset packages:

```json
{
  "extends": ["@acme/tsconfig/base.json", "./tsconfig.local.json"],
  "compilerOptions": {
    "outDir": "${configDir}/dist"
  }
}
```

Use `${configDir}` inside a shared base config whenever a path should resolve
relative to the extending project's directory rather than the base config's
directory.

## Path aliases & package resolution

Define path aliases relative to `tsconfig.json` (remembering that `baseUrl` was
removed in TypeScript 7.0):

```json
{
  "compilerOptions": {
    "paths": {
      "@/*": ["./src/*"],
      "@shared/*": ["../shared/src/*"]
    }
  }
}
```

Exact matches take priority over wildcards, and wildcard patterns prefer the
longest matching prefix. Because `paths` only affects compile-time resolution,
your runtime or bundler needs the same alias mapping.

`tsb` also supports `package.json` `exports`, `#imports`, self-referencing
imports, `customConditions`, `typesVersions`, `rootDirs`, `typeRoots`, and
`types`, falling back to `@types/*` automatically.

## Standard libraries & `skipLibCheck`

By default, `tsb` loads the bundled TypeScript 7.1.2 library matching your
`target`. Override this with `"lib"` when your runtime differs from your emit
target (for example, targeting `es2022` syntax in a Node-only package without
DOM types):

```json
{
  "compilerOptions": {
    "target": "es2022",
    "lib": ["es2022"]
  }
}
```

Keep `"skipLibCheck": true` enabled in most projects. With `skipLibCheck`,
`tsb` uses its pre-indexed `.tsb-index` files and on-demand interface loading
to parse only the standard library declarations your code actually uses.

## Type-checking JavaScript with JSDoc

You can mix JavaScript and TypeScript in the same project or type-check plain
JavaScript files using JSDoc annotations:

```json
{
  "compilerOptions": {
    "allowJs": true,
    "checkJs": true
  }
}
```

To opt individual `.js` files in without enabling `checkJs` project-wide, add
`// @ts-check` at the top of the file (or `// @ts-nocheck` to opt out). `tsb`
understands `@param`, `@returns`, `@type`, `@typedef`, `@property`,
`@template`, `@extends`, `@callback`, and `@import`.

## Debugging config and resolution

When an import resolves to the wrong file — or fails to resolve at all — let
`tsb` explain its decisions:

```sh
tsb --showConfig         # print the resolved tsconfig after extends & ${configDir}
tsb --explainFiles       # show every file in the program and why it was included
tsb --traceResolution    # log every candidate path tried for each import
```

---

← Previous: [Chapter 1: Getting Started](getting-started.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Chapter 3: Emitting JavaScript, JSX & Declarations](emitting.md) →
