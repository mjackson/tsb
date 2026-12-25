# Emitting JavaScript, JSX & Declarations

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

`tsb` rewrites the following syntax when `target` is older than the edition in
parentheses:

- **Operators:** `**` and `**=` (ES2016), `?.` and `??` (ES2020), and `??=`,
  `&&=` and `||=` (ES2021).
- **Object spread and rest:** `{ ...a }` and `const { a, ...rest } = b`
  (ES2018).
- **Classes & private members:** Class fields (respecting
  `useDefineForClassFields`), `#private` fields and methods, and `static {}`
  blocks (ES2022).
- **Explicit resource management:** `using` declarations (`esnext`).
- **Decorators:** Both TC39 Stage 3 decorators and legacy
  `experimentalDecorators` (including `emitDecoratorMetadata`).
- **Helpers:** Set `"importHelpers": true` to import shared runtime helpers
  from `tslib` instead of duplicating them in every file (or
  `"noEmitHelpers": true` if you supply your own).

### Syntax that is not downleveled

`tsb` emits everything else as written, **without a warning**, so your runtime
or another tool has to support it:

| Syntax | Needs |
| --- | --- |
| `async` functions and `await` | ES2017 |
| Async generators and `for await` | ES2018 |
| Regular expression flags (`s`, `d`, `v`), named groups, and lookbehind | ES2018 and later |
| `catch { }` without a binding | ES2019 |
| BigInt literals such as `1n` | ES2020 |
| Numeric separators such as `1_000` | ES2021 |
| Class fields, private members, `static {}` blocks, and `using` in `.js` files | ES2022 / `esnext` |

`tsb` also never adds library polyfills such as `Promise` or `Array.prototype.at`.

Below ES2016, `a ** b` becomes `Math.pow(a, b)`, which **throws for BigInt
values**. `tsb` refuses to emit a file where an operand is written with a BigInt
literal, such as `x ** 2n`, but it does not notice a variable or a `BigInt(x)`
call. Set `target` to `es2016` or later if you raise BigInts to a power.

Some downleveled syntax has known limits, also **without a warning**:

- A file-level `using` or `await using` in a module with `export` statements
  produces code that does not parse. Keep `target` at `esnext` for these.
- With `experimentalDecorators` and an ES2022 or later target, a decorator that
  uses a private name of its own class produces code that does not parse, because
  decorators run outside the class body.
- Stage 3 decorators on a field, getter, setter, or accessor always receive
  `undefined`, and what they return is ignored. `addInitializer` callbacks of a
  member run when the class is defined, on the prototype for an instance member.
- With an ES2022 or later target, a Stage 3 decorator that uses a private name of its own
  class is evaluated after the decorators that do not.
- When a class decorator returns a replacement, uses of the class name inside the
  class body still refer to the original class.
- Below ES2018, a destructuring assignment with a rest element, such as
  `({ [key()]: target().x, ...rest } = source)`, evaluates `target()` before
  `key()`.

### Compile-time constants

The Blood API takes a `define` map in `EmitOptions` that replaces identifiers
and dotted chains, such as `process.env.NODE_ENV`. A chain still matches when it
contains casts, `!`, or parentheses, as in `(process.env as any).NODE_ENV`.
Optional chains (`process.env?.NODE_ENV`) and bracket access
(`process.env["NODE_ENV"]`) are not replaced.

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

← Previous: [Configuring Projects & Modules](02_configuration.md) · [Table of Contents](README.md) · Next: [Projects, Monorepos & CI](04_projects.md) →
