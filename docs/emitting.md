# Chapter 3: Emitting JavaScript, JSX & Declarations

Beyond type-checking, `tsb` emits modern or downleveled JavaScript, JSX,
declaration files (`.d.ts`), and Source Map v3 files directly from the checked
syntax tree.

## Targets & JavaScript transforms

Set `target` to the oldest JavaScript runtime you need to support (`es2015`
through `es2026`, or `esnext`):

```json
{
  "compilerOptions": {
    "target": "es2022",
    "rootDir": "src",
    "outDir": "dist"
  }
}
```

When your source uses syntax newer than `target`, `tsb` downlevels it
automatically:

- **Classes & private members:** Class fields (respecting
  `useDefineForClassFields`), `#private` fields and methods, and `static {}`
  blocks.
- **Explicit resource management:** `using` and `await using` declarations.
- **Decorators:** Both TC39 Stage 3 decorators and legacy
  `experimentalDecorators` (including `emitDecoratorMetadata`).
- **Helpers:** Set `"importHelpers": true` to import shared runtime helpers
  from `tslib` instead of duplicating them in every file (or
  `"noEmitHelpers": true` if you supply your own).

## JSX & TSX

Configure `jsx` to match your UI framework:

| Setting | Output | Typical use |
| --- | --- | --- |
| `react-jsx` | Automatic runtime (`_jsx` / `_jsxs`) | Modern React, Preact, Solid, Hono JSX |
| `react-jsxdev` | Development automatic runtime (`_jsxDEV`) | Local development with source info |
| `react` | Classic `React.createElement(...)` | Legacy React codebases |
| `preserve` | Keeps JSX syntax in `.jsx` output | Downstream bundler transforms |

Customize the runtime globally with `jsxImportSource`, `jsxFactory`, and
`jsxFragmentFactory`, or override it per file using leading pragmas:

```tsx
/** @jsxImportSource preact */
export function Badge({ label }: { label: string }) {
  return <span class="badge">{label}</span>;
}
```

## Publishing libraries with `.d.ts` files

To publish a typed npm package, enable declaration output alongside your
JavaScript (or use `emitDeclarationOnly` when another tool bundles your JS):

```json
{
  "compilerOptions": {
    "declaration": true,
    "declarationMap": true,
    "declarationDir": "dist/types",
    "stripInternal": true
  }
}
```

- **`declarationMap: true`** generates `.d.ts.map` files so "Go to Definition"
  in editors jumps to your original `.ts` source rather than generated `.d.ts`.
- **`stripInternal: true`** omits declarations and members tagged with
  `/** @internal */` from emitted `.d.ts` files.
- **`isolatedDeclarations: true`** enforces explicit annotations on exported
  signatures so `.d.ts` files can be generated without cross-file type
  inference.
- **`preserveConstEnums: true`** keeps `const enum` objects in emitted JS when
  consumers may reference them at runtime.

## Source maps & error protection

Enable `"sourceMap": true` to write `.js.map` files (or `"inlineSourceMap":
true` to embed them in `.js`), and add `"inlineSources": true` to bundle
original TypeScript source inside the map for seamless Node.js stack traces
(`node --enable-source-maps dist/main.js`).

Add `"noEmitOnError": true` so a failed build never overwrites previously
emitted files.

## Safe atomic output publishing

Before writing the first file, `tsb` plans every destination path and verifies
that no two outputs collide and no output escapes `outDir` or `declarationDir`.
When emitting into a fresh `outDir`, `tsb` writes the full tree into a sibling
staging directory and publishes it with a single rename. When updating an
existing `outDir`, each output file is replaced atomically while unrelated
files are left untouched.

---

← Previous: [Chapter 2: Configuring Projects & Modules](configuration.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Chapter 4: Projects, Monorepos & CI](projects.md) →
