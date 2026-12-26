BREAKING CHANGE: Remove the duplicated `SemanticProgram.arena` field in favor of zero-clone `semantic_type` and `semantic_type_count` accessors, and add mutable `Program` helpers alongside a pure incremental `Session` API.

`SemanticProgram` now reads types directly from its owned checker arena instead of cloning the full type arena after every semantic check. Embedders that previously indexed `sem.arena[id]` or checked `sem.arena.len()` should migrate to `semantic_type(sem, id)` and `semantic_type_count(sem)`.

```diff
- let count = sem.arena.len()
- let ty = sem.arena[id]
+ let count = tsb.semantic_type_count(sem)
+ let ty = tsb.semantic_type(sem, id)
```

New public Blood APIs add in-place `Program` mutation (`update_source` and `remove_source`) and a pure, path-keyed incremental `Session` (`new_session`, `session_add_library`, `session_add_package_json`, `session_update_file`, `session_remove_file`, `session_check`, `session_check_semantic`, `session_file_id`, `session_used_selective`, `session_snapshot_count`, `session_diagnostics`, `session_checked`, `session_file_dependencies`, `session_type_at`, `session_type_of_node`, `session_symbol_type`, `session_type_name`, `session_widen_type`, `session_is_assignable`, `session_same_type`, and `session_field_of`). `Session` caches pre-parsed `.d.ts` dependency stubs for selective body-only re-checking, drops checkers immediately in `session_check` mode, and evicts unreferenced generation snapshots automatically in `session_check_semantic` mode.

```rust
let s = tsb.new_session()
let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b; }\n")?
let _ = tsb.session_update_file(mut s, "/app/index.ts", "import { add } from './math';\nexport const sum = add(1, 2);\n")?
tsb.session_check_semantic(mut s)

let _ = tsb.session_update_file(mut s, "/app/math.ts", "export function add(a: number, b: number): number { return a + b + 0; }\n")?
tsb.session_check_semantic(mut s)
assert tsb.session_used_selective(s)
```
