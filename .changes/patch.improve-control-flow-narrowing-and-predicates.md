Improve control-flow analysis, type narrowing, reachability, class field initialization checks, and type predicate checking across TypeScript 7.1.2 semantics.

Aliased boolean conditions (including chained `const` guards and readonly property chains), boolean literal comparisons such as `isA(x) === false` and `x instanceof Error === false`, nested property chains like `this.tape.openSpan`, and discriminant property `typeof` and truthiness checks now narrow accurately without collapsing unions containing unresolved types to `never`.

Declared type predicates now materialize generic interface shells before checking TS2677 assignability, and inferred type predicates now recognize negated predicates, forwarded non-optional type-guard calls, aliased boolean variables, and sound truthiness checks (`!!x` and `!x` on non-falsy types).

Exhaustive `switch (typeof x)` statements on `any` and `unknown`, `for (;;)` definite assignment merges, and TS2729 checks for uninitialized instance and static fields (respecting prior `static {}` blocks and inherited instance properties) now match TypeScript behavior.
