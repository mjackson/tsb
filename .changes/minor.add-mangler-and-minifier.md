Add a pure Blood scope-safe identifier mangler and JavaScript minifier (`mangle`, `mangle_parsed`, `MangleOptions`, `minify`, and `MinifyOptions`) along with the `--minify` CLI flag for project builds and single-file `--transpile` output.

The mangler frequency-ranks local value bindings per lexical scope while preserving exports, property keys, reserved words, unresolved globals, and scopes tainted by direct `eval` or `with`, and expands shorthand object literals, destructuring patterns, and named imports as needed. The minifier adds pure constant folding, hoisting-safe dead-branch and unreachable-statement elimination, whitespace and non-license comment stripping, and Source Map v3 VLQ mapping output.

```rust
let out = tsb.minify(js_source, tsb.MinifyOptions {
    mangle: true,
    compress: true,
    source_map: true,
})?
```
