Downlevel ES2021 logical assignment operators (`&&=`, `||=`, and `??=`) when targeting `es2020` or earlier, preserving single evaluation of non-simple receivers and computed keys, temp variable hoisting across concise arrows and default parameters, directive prologues, and Source Map v3 mappings.

```ts
// Input (target: es2020)
getObj().prop ??= fallback;

// Output
var _a;
(_a = getObj()).prop ?? (_a.prop = fallback);
```
