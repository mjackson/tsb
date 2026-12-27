Parallelize multi-file type-checking across all source modules — including files with unannotated exports, JSX, and inferred return types — using two-tier checking with a frozen shared export arena and lock-free worker-local body arenas. Cross-module exports and globals are settled once in Tier 1 before workers check file bodies in parallel with deterministic diagnostic and emit-fact output, reducing wall time and peak memory usage on medium and large projects.

The Blood library also adds `check_program_semantic_parallel` to retain unified, cross-file semantic types and flow-narrowed expression types across parallel body checks without dangling type IDs:

```blood
let sem = provide { std.tasks.PoolTasks } {
    check_program_semantic_parallel(mut program, CheckOptions {})
}
```
