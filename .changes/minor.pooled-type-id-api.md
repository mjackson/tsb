BREAKING CHANGE: Narrow public semantic and session type IDs from `u64` to `u32` and replace `semantic_type` with zero-copy borrowed type accessors backed by a pooled type arena.

This affects Blood library callers using `src/semantic.blood` or `src/session.blood` (CLI users are unaffected). Intrinsic constants `TYPE_BAD` through `TYPE_OBJECT`, `Field.ty`, `SemanticObservation.ty`, `SemanticFile.expression_types` and `SemanticFile.symbol_types` values, and all `semantic_*` and `session_*` type query parameters and return values now use `u32` instead of `u64`.

`semantic_type(sem, id) -> Option<Type>` has been removed so callers no longer clone internal arena records. Use the new zero-copy borrowed accessors `semantic_type_form`, `semantic_type_parts`, `semantic_type_fields`, `semantic_type_params`, and `semantic_type_return` on `SemanticProgram`, or the matching `session_type_form`, `session_type_parts`, `session_type_fields`, `session_type_params`, and `session_type_return` helpers on `Session`. `semantic_type_generics`, `semantic_type_arguments`, and `semantic_type_bases` now return borrowed `[u32] from { sem }` slices instead of owned `Vec<u64>`.

```rust
// Before
let ty: u64 = tsb.semantic_symbol_type(sem, file_id, sym) ?? tsb.TYPE_BAD
if tsb.semantic_type(sem, ty) is .Some(t) {
    let form = t.form
    let params = t.parameters
    let ret = t.base
}

// After
let ty: u32 = tsb.semantic_symbol_type(sem, file_id, sym) ?? tsb.TYPE_BAD
if tsb.semantic_type_form(sem, ty) is .Some(form) {
    let params = tsb.semantic_type_params(sem, ty)
    let ret = tsb.semantic_type_return(sem, ty)
}
```
