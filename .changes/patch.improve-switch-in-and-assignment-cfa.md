Improve control-flow analysis and narrowing across `switch` statements, `in` guards, nullish assignments, and `any`-indexed collections:

- `switch` statements with a `default` clause or exhaustive literal cases now mark locals assigned on all non-exiting paths as definitely assigned, strip `undefined` from evolving local variables, and preserve post-switch subject narrowing when non-matching branches return or throw.
- `switch (typeof value)` now narrows `unknown`, union types, fallthrough cases, `default` clauses, and property accesses without false TS18046 diagnostics.
- The `in` operator now narrows unique-symbol and well-known symbol property checks as well as generic type parameters constrained to unions or intersections.
- Assignment and nullish assignment (`??=`) now recurse through nested union type aliases (such as `Nullable<Arrayable<T>>`) to strip `null` and `undefined`.
- Indexing arrays, tuples, numeric index signatures, and intersections containing an array or tuple with an `any`-typed key no longer reports a false TS7053 error.

```ts
function format(value: unknown, array?: (string | string[]) | null): string[] {
    let label: string;
    switch (typeof value) {
        case "number":
        case "bigint":
            label = value.toString();
            break;
        default:
            label = "other";
            break;
    }
    array ??= [];
    return Array.isArray(array) ? array : [array, label];
}
```
