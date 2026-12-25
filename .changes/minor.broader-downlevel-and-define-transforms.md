Add broader JavaScript downlevel transforms and compile-time `define` constant substitution to `EmitOptions` and `DownlevelOptions`.

Older ES targets now lower exponentiation (`**`, `**=` for targets below ES2016), object spread and rest destructuring (`{ ...a }` and `const { a, ...rest } = obj` using nested `Object.assign` and `__rest` for targets below ES2018), optional chaining (`?.`, `?.[]`, `?.()`, and `delete a?.b` with single evaluation and `this`-binding preservation for targets below ES2020), nullish coalescing (`??` for targets below ES2020), and short-circuiting logical assignment (`??=`, `&&=`, `||=` for targets below ES2021). Use `downlevel_options_for_target(target)` to populate all target-gated flags automatically, or toggle individual fields on `DownlevelOptions`. Source maps cover the code inside lowered expressions. Lowering `**` refuses operands written with BigInt literals, because `Math.pow` cannot take them.

`EmitOptions.define` accepts a `Map<str, str>` of compile-time replacements for identifiers and dotted member chains such as `process.env.NODE_ENV`, `__DEV__`, or `import.meta.env.MODE`, looking past casts and parentheses. Substitution prefers the longest matching prefix, parenthesizes complex replacement values safely, and leaves declaration sites, property keys, assignment targets, and shadowed local bindings untouched.

```rust
let define: Map<str, str> = Map.new()
define.insert("process.env.NODE_ENV", "\"production\"")
define.insert("__DEV__", "false")

let out = tsb.transpile(source, tsb.EmitOptions {
    downlevel: tsb.downlevel_options_for_target("es2015"),
    define,
    source_map: true,
})?
```
