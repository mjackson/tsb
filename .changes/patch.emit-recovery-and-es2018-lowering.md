Emit recovered JavaScript when files contain non-fatal syntax errors and `noEmitOnError` is disabled, matching TypeScript's default emit behavior while preserving `noEmitOnError: true` suppression and valid Source Map v3 output.

Downlevel ES2018 object rest destructuring (`__rest`), async generators (`async function*`), and `for await` loops (`__await`, `__asyncValues`, `__asyncDelegator`, `__asyncGenerator`) when targeting ECMAScript versions earlier than ES2018, with full support for `importHelpers`, `noEmitHelpers`, and Source Map v3 composition.

Fix emit parity for erased control-flow bodies (emitting `;` when a `const enum` or type-only declaration is removed from an `if`/`while`/`for` body), parenthesized type assertions, trailing commas in call arguments and parameter lists, generator `*` spacing, and single-parameter `async` arrow functions.
