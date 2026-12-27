Add repeatable `--define <K=V>` CLI support for scope-aware compile-time constant replacement, constant folding, and dead-branch pruning with Source Map v3, `--minify`, ES2020/ES2021 downleveling, and incremental build cache invalidation.

```sh
tsb --define process.env.NODE_ENV='"production"' --define __DEV__=false --minify
```

```ts
// Input
if (process.env.NODE_ENV === "development") {
  console.log("debug");
}
export const config = { __DEV__, env: process.env.NODE_ENV };

// Output
export const config = { __DEV__: false, env: "production" };
```
