Downlevel ES2020 optional chaining (`?.`) and nullish coalescing (`??`) when targeting `es2019` or earlier, preserving short-circuiting across optional chain tails, `this`-binding on optional method and `super` calls, `delete` chain semantics, temp variable hoisting across concise arrows and default parameters, and Source Map v3 mappings.

```ts
// Input (target: es2019)
const label = user?.profile?.getName?.() ?? "guest";

// Output
var _a, _b, _c;
const label = (_c = (_b = (_a = user === null || user === void 0 ? void 0 : user.profile) === null || _a === void 0 ? void 0 : _a.getName) === null || _b === void 0 ? void 0 : _b.call(_a)) !== null && _c !== void 0 ? _c : "guest";
```
