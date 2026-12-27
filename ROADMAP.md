# tsb Roadmap

`tsb` is a tiny (~4 MB), zero-dependency native TypeScript 7.1.2 (`tsgo`)
compiler and unified JS/TS toolchain written in
[Blood](https://github.com/anomalyco/blood).

Our goal is **not** a marginally faster clone of `tsc` or `tsgo` — it is a
**step-change improvement** in speed, memory footprint, architectural
simplicity, and developer workflow:

1. **Do less work at every layer — O(used declarations), not O(installed code):**
   Option-independent, on-disk sidecar `.tsb-index` / binary AST+binding slabs
   skip lexing, parsing, and binding unreferenced `lib.*.d.ts` and
   `node_modules` `.d.ts` declarations — with zero `bin/tsb` bloat and full
   soundness across `CheckOptions`, peer dependencies, and declaration merging.
2. **Memoized lazy type algebra & unified two-tier arenas (zero N-way duplication):**
   Cycle-safe subtype/assignability/identity memoization, pooled `Map`-free
   substitution, lazy concrete mapped-type shells, and one unified
   `SharedTypeArena` + disposable per-file `BodyArena` pipeline (for both 1 and
   N cores) eliminate exponential generic blowups, `tsgo`'s N-way worker
   duplication, and cross-file nondeterminism.
3. **Sub-10ms warm checks everywhere:** A 4-primitive filesystem observation
   recorder (`Read`, `Probe`, `Canon`, `Dir`) over existing incremental &
   selective checking makes repeat CLI checks (`tsb --noEmit`), watch mode, git
   hooks, CI caches, and coding-agent loops check only changed bodies in
   milliseconds — with zero repository pollution.
4. **One ~4 MB binary for type-powered CLI & agent workflows:** Type-checking,
   zero-IPC type-aware linting (`tsb lint` / `--lint`), and single-pass `.js` +
   rolled-up `.d.ts` bundling (`tsb bundle --dts`) share one pure in-memory
   `Program` and `Type` arena — built first for CLI, CI, and coding-agent loops
   (with `tsb fmt` deferred behind the type-powered tools and LSP intentionally
   out of scope until demand warrants it).

---

## What `tsb` Ships Today

Already implemented, tested, and verified on `main` (see
[docs/06_design.md](docs/06_design.md) and
[docs/09_api_stability.md](docs/09_api_stability.md)):

- **Front end & flat AST:** SIMD-accelerated UTF-8 scanner, TS/TSX/JSDoc parser
  backed by flat contiguous `NodeId(u32)` / `NodeData` arenas
  (`src/syntax/ast.blood`, `src/syntax/query.blood`), read-only lexical binder,
  standalone `FsResolver` & `extends`-aware `tsconfig` loader, and `.tsb-index`
  lazy standard library indexing (`src/program/library_index.blood`).
- **Pull-based checker, pooled `TypeId(u32)` arena & persistent `Session`:**
  Three-tier `Checker` state (`LinkedProgram` / `TypeArena` / `BodyCheckCtx`),
  demand-driven `get_type_of_symbol`, two-tier parallel body checking
  (`SharedTypeArena` + disposable `BodyArena`), pure `Session` API
  (`src/session.blood`) with generation-evicted semantic snapshots, persistent
  single-project watch (`tsb -w`), and persistent monorepo solution watch
  (`tsb -b -w`).
- **Emit, minification & source maps:** JS/JSX/CJS/ES2017–ES2018 downlevel emit,
  `.d.ts` declaration emit, AST printer (`print_ast` in `src/emit/codegen.blood`),
  scope-safe mangler & minifier (`--minify`), Source Map v3 encoder/decoder/remapper,
  and pretty/compact/JSON/SARIF diagnostic formatters.

---

## Agent & Contributor Guide

Before picking up an item from this roadmap:

1. **Respect phase sequencing:**
   - **Phase 0 (Decomposition & Hygiene) splits monoliths by directory**
     (`src/checker/`, `src/emit/`, `src/program/`, `src/syntax/`, `docs/`) so
     Items 0.1–0.3 and 0.5 can run in parallel across disjoint directories,
     followed by Item 0.4 (accessor seam hygiene) on `main`.
   - **Phase 1 & Phase 1.5 reshape core AST and `Checker` representations
     across `src/syntax/*`, `src/program*`, and `src/checker/*`.** Execute
     Phase 1.5 items **strictly sequentially (one PR at a time on `main`)** —
     do not run parallel compatibility waves touching `src/checker/` until
     Phase 1.5 lands (fixing timeouts and 5–8× RSS blowups first makes Phase 3
     an order of magnitude faster to iterate on).
   - **Phases 2, 3, and 4 are designed for parallel execution** across
     independent module boundaries once Phase 1.5 lands.
2. **Follow [AGENTS.md](AGENTS.md):** Keep core compiler APIs pure (no
   `needs { ... }` host capabilities; isolate I/O in `src/main.blood`,
   `src/driver*`, and `src/project/*`), add unit tests (`src/*_tests.blood`),
   update [docs/09_api_stability.md](docs/09_api_stability.md) for public Blood
   APIs (and [docs/08_reference.md](docs/08_reference.md) for CLI flags), and
   add a `.changes/` entry for user-facing changes (see
   [.agents/skills/make-changes/SKILL.md](.agents/skills/make-changes/SKILL.md)).
   Never include AI/agent attribution in commits, PRs, or `.changes/`.
3. **Static analysis (`make bandage`):** If a new `pub` Blood library symbol is
   only called from unit tests and not `src/main.blood`, place immediately above
   `pub`:
   `// bandage-ignore-next-line test-only-definition -- public Blood API`
4. **Verify before finishing:**
   - Fast loop: `make test && make bandage && make changes-validate && make changes-preview`
   - Full CI gate: `make verify` (plus `make realworld-ci` / `make realworld`
     for checker and emit changes)

---

## Phase 0: Codebase Decomposition & Pre-Arena Hygiene *(Prerequisite to Phase 1)*

Several core files have grown into 2,000–6,300 line monoliths, and non-test
`src/` files currently contain ~5,500 direct `n.children[...]` accesses. Doing
pure, zero-behavior-change file splits and accessor hygiene **first** keeps
every module under ~1,000 lines, makes Phase 1 diffs small and reviewable, and
prevents merge conflicts once parallel waves resume.

*(Items 0.1, 0.2, 0.3, and 0.5 touch disjoint directories under `namespace tsb`
and can be executed in parallel; run Item 0.4 afterward before starting Phase 1.)*

### 0.1 Decompose `src/checker/` monoliths into focused modules
- [x] **Goal:** Break the seven largest checker files into cohesive,
  single-responsibility modules (~300–900 lines each) with zero behavioral
  changes.
- **Scope:**
  - [src/checker/relations.blood](src/checker/relations.blood) (6,333 lines) →
    split out subtype/assignability core, signature & overload comparability,
    mapped/conditional/template relations, variance computation, and excess
    property / weak-type diagnostics.
  - [src/checker/declarations.blood](src/checker/declarations.blood) (3,306
    lines) → split block/statement declaration passes, class/interface member
    declarations, and variable/destructuring declarations.
  - [src/checker/model.blood](src/checker/model.blood) (3,135 lines) → split
    `Type`/`Field` definitions & arena storage, interning/relation caches,
    `Checker`/`FrozenChecker` lifecycle, and type stringification/describing.
  - [src/checker/calls.blood](src/checker/calls.blood) (2,820 lines) → split
    generic type-argument inference, contextual argument typing, and call/`new`
    resolution.
  - [src/checker.blood](src/checker.blood) (2,196 lines),
    [src/checker/type_operators.blood](src/checker/type_operators.blood) (1,827
    lines), and
    [src/checker/advanced_tests.blood](src/checker/advanced_tests.blood) (1,830
    lines) → extract statement/emit-fact passes, indexed/conditional/mapped
    evaluators, and domain-grouped unit test files.
- **Done when:** Pure file move/split with zero semantic changes; every new
  `src/checker/` file is <1,200 lines and `make test && make bandage` pass.

### 0.2 Decompose `src/emit/` monoliths
- [x] **Goal:** Split the three 2,300–2,850 line emitter files into focused
  passes so two-path emit and bundler work have clean boundaries.
- **Scope:**
  - [src/emit/declarations.blood](src/emit/declarations.blood) (2,852 lines) →
    split `.d.ts` statement/member printing, import pruning & cross-file
    `import()` qualifier synthesis, and unique-symbol naming.
  - [src/emit/class_fields.blood](src/emit/class_fields.blood) (2,670 lines) →
    split ES2022 private fields/methods `WeakMap` lowering, static blocks &
    field initializers, and ES5/downlevel class transforms.
  - [src/emit/codegen.blood](src/emit/codegen.blood) (2,309 lines) → split
    expression/operator precedence printing, statement/declaration printing, and
    JSX printing.
- **Done when:** Pure structural split; every new `src/emit/` file is <1,200
  lines and `make test && make bandage && make emit && make declarations` pass.

### 0.3 Decompose `src/program/` & `src/syntax/` monoliths
- [x] **Goal:** Break apart large program, test, and JSDoc files before Phase 1
  rewires AST storage and program pass scheduling.
- **Scope:**
  - [src/program/program_tests.blood](src/program/program_tests.blood) (3,971
    lines) → split by domain (`resolution_tests.blood`, `linking_tests.blood`,
    `declaration_emit_tests.blood`, `library_pruning_tests.blood`).
  - [src/program.blood](src/program.blood) (1,559 lines) &
    [src/program/modules.blood](src/program/modules.blood) (1,468 lines) →
    separate `Program`/`SourceFile` management, pass scheduling, parallel leaf
    execution, and re-export/barrel linking.
  - [src/syntax/jsdoc.blood](src/syntax/jsdoc.blood) (1,419 lines) → split JSDoc
    tag scanning, JSDoc type-expression parsing, and host attachment/reparsing.
- **Done when:** Pure structural split; `make test && make bandage && make corpus`
  pass cleanly.

### 0.4 Pre-arena AST & `Type` accessor seam hygiene
- [x] **Goal:** Encapsulate raw `Node.children` and `Type` slice-vector accesses
  behind thin `@inline(always)` helpers so Phase 1.2 (`NodeId(u32)` + pooled
  `Type` slices) becomes a small, localized arena change rather than a
  5,500-call-site mega-diff.
- **Scope:**
  - Audit direct `n.children[...]` indexing across `src/checker/`, `src/emit/`,
    and `src/program/` (~5,500 sites) and route common node shapes through
    `@inline(always)` child-slice / typed query helpers in
    [src/syntax/query.blood](src/syntax/query.blood) and
    [src/syntax/ast.blood](src/syntax/ast.blood).
  - Route direct reads/mutations of `Type.parts`, `Type.fields`, and
    `Type.parameters` through `@inline(always)` arena view helpers
    (`type_parts`, `type_fields`, `type_params`) matching the borrowed slice
    shapes exposed publicly in Phase 1.2, confining the `(offset: u32, len: u32)`
    pool swap to the arena module.
- **Done when:** Zero benchmark regressions (`make verify-bench`) and
  `make test && make bandage && make verify` pass.

### 0.5 Documentation sync & repository hygiene
- [x] **Goal:** Bring developer docs, architecture diagrams, and workspace state
  fully in sync with `main` before starting Phase 1.
- **Scope:**
  - Update [DEVELOPMENT.md](DEVELOPMENT.md),
    [docs/06_design.md](docs/06_design.md), and
    [docs/10_testing.md](docs/10_testing.md) to remove stale references to
    retired Make targets/manifests (`make parser`, `make binder`, `make checker`,
    `make semantics`, `tests/checker-passing.txt`, `tests/semantics-pending.json`)
    and document `Session`, `watch_session.blood`, and `solution_watch.blood`.
  - Clean up stray root scratch files, prune merged/obsolete local `tmp/*`,
    `backup/*`, `batch/*`, and `compat/*` branches/worktrees, and enforce a soft
    <1,200-line guideline for new `.blood` source files in [DEVELOPMENT.md](DEVELOPMENT.md).
- **Done when:** All documented `make` commands and file paths exist and pass
  `make changes-validate`.

---

## Phase 1: Foundational Core Architecture *(Execute Sequentially)*

Replace `tsb`'s remaining multi-pass push bottlenecks and heap-heavy AST/`Type`
nodes with a compact, pull-based, two-tier parallel architecture. Landing Phase
1 **before** grinding the remaining compatibility tail eliminates brittle
deferral queues and makes downstream conformance and tooling work dramatically
simpler.

### 1.1 Three-tier `Checker` state decomposition
- [x] **Goal:** Break apart monolithic checker state so program data, shared
  types, and per-file body checking have clean, explicit ownership boundaries
  before changing arena layouts or symbol evaluation.
- **Scope:**
  - Separate `Checker` + `FileState` fields (in the newly modularized
    `src/checker/` state modules from Item 0.1) into three explicit structs:
    1. **`LinkedProgram` (immutable post-link):** parsed `SourceFile`s,
       `Bindings`, cross-file import/export symbol links, and `.tsb-index`
       descriptors — read-only with zero `exchange_file` mutability swaps.
    2. **`TypeArena`:** `Type` storage, canonical structural interning tables
       (`instances*`, unions/intersections, literals), variance cache, and
       resolved symbol types.
    3. **`BodyCheckCtx` (per-file transient):** forward control-flow value log
       (`values`, `changes`, `loops`), active inference state, and per-file
       diagnostics/`EmitFacts` — created per file and dropped immediately on
       completion.
  - Eliminate the 12 duplicated field-by-field constructor blocks (`new_checker`
    / `new_leaf_checker` / `freeze_checker` `bandage-ignore` blocks in
    [src/checker/model.blood](src/checker/model.blood)) via clean sub-struct
    grouping.
- **Starting points:** [src/checker/model.blood](src/checker/model.blood),
  [src/checker/relations.blood](src/checker/relations.blood),
  [src/program.blood](src/program.blood) (`FileState`, `exchange_file`).
- **Done when:** Pure structural refactor with zero behavioral or benchmark
  regressions; `make test && make bandage && make verify` pass cleanly.

### 1.2 Flat `NodeId(u32)` AST & pooled `u32` `Type` arena
- [x] **Goal:** Cut AST and `Type` memory footprint by 2–3×, make tree/arena
  teardown O(1), and drop `large-2048` and `zod`/`valibot` peak RSS below both
  `tsgo` and `tsrs`.
- **Scope:**
  - Replace recursive `Node { children: Vec<Node> }` in
    [src/syntax/ast.blood](src/syntax/ast.blood) with per-file contiguous pools:
    `nodes: Vec<NodeData>` + `children: Vec<NodeId>` (`NodeId`: `@derive(Copy, Eq)`
    `u32` handle with `NODE_NONE`, `u32` byte spans, ~16–20 bytes/node, two
    allocations per file instead of thousands).
  - **Public `NodeId` API:** Expose zero-copy borrowed accessors on `Parsed`
    (`node_data`, `node_children -> [NodeId]`, `node_text`), update all
    accessors/visitors in [src/syntax/query.blood](src/syntax/query.blood) to
    take `(tree, id)` and return `NodeId` / `[NodeId]` (never cloned subtrees),
    and update `print_ast` in [src/emit/codegen.blood](src/emit/codegen.blood)
    to take `(source, tree, root_id, options)` alongside a minimal `AstBuilder`
    (`push_node`) for constructed/mutated ASTs.
  - Index `SemanticFile.expression_types` directly by `NodeId` (dense
    `Vec<TypeId>` for O(1), unambiguous `semantic_type_of_node`), keeping
    `semantic_type_at(start, end)` as a span-lookup wrapper.
  - Narrow `TypeId` from `u64` to `u32` (preserving reserved intrinsic slots
    `TYPE_BAD = 0` .. `TYPE_OBJECT = 12`) and replace `Type`'s embedded
    `parts`/`fields`/`parameters` vectors with pooled `(offset: u32, len: u32)`
    handles, strengthening structural hash-consing for generics and unions.
  - **Public `TypeId` API (no leaked pool offsets or `Type.clone()`):** Expose
    zero-copy borrowed accessors on `SemanticProgram` and `Session` —
    `semantic_type_form`, `semantic_type_parts -> [TypeId]`,
    `semantic_type_fields -> [Field]`, `semantic_type_params -> [Field]`, and
    `semantic_type_return -> TypeId` — alongside `TypeId`-based relation,
    widening, and member queries.
  - Delete `clear_program_parallel`, `clear_states_parallel`,
    `clear_checker_parallel`, and `DeferredCheckDrop` (`defer_drop`) workarounds
    now that dropping arenas is O(1).
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/syntax/query.blood](src/syntax/query.blood),
  [src/semantic.blood](src/semantic.blood),
  [src/checker/model.blood](src/checker/model.blood),
  [src/driver.blood](src/driver.blood).
- **Done when:** `large-2048` peak RSS drops to or below `tsrs` (~45 MB),
  generic-heavy peak RSS drops substantially, parallel teardown workarounds are
  deleted, [docs/09_api_stability.md](docs/09_api_stability.md),
  `src/api_tests.blood`, and a `.changes/minor.*.md` `BREAKING CHANGE:`
  migration note are updated in the same PR, and `make verify && make realworld-ci`
  pass with zero regressions.

### 1.3 Demand-driven symbol resolution (`get_type_of_symbol`)
- [x] **Goal:** Replace the 5 eager global passes (`Declare` → `Prepare` →
  `AmbientGlobals` → `Publish` → `Check`) and ad-hoc fixup queues with lazy,
  pull-based symbol resolution matching TypeScript's evaluation model.
- **Scope:**
  - Implement on-demand `get_declared_type_of_symbol(sym)` and
    `get_type_of_symbol(sym)` resolving across imports/re-exports, type aliases,
    class/interface heritage, `typeof` type queries, function overloads, merged
    namespaces, and lazy `.tsb-index` interface bodies upon first read.
  - Maintain an explicit `ResolutionStack` (`(SymbolId, ResolutionKind)`) for
    deterministic circularity detection and exact `tsgo` cycle diagnostics.
  - Delete `ProgramPass` (`Declare`, `Prepare`, `AmbientGlobals`, `Publish`),
    `pending_fn_queries`, `fn_query_aliases`, `cross_file_retry_aliases`,
    `pending_var_queries`, `forward` (`ForwardValue`), `TF_WAITING` /
    `TF_UNSETTLED`, and whole-program `demand_miss` replay loops.
- **Starting points:** [src/program.blood](src/program.blood),
  [src/checker.blood](src/checker.blood),
  [src/checker/declarations.blood](src/checker/declarations.blood),
  [src/checker/annotations.blood](src/checker/annotations.blood).
- **Done when:** Multi-pass scheduling and retry queues are deleted, `make verify`
  and `make realworld-ci` pass with zero regressions, and circular/out-of-order
  cross-file cases resolve in a single pass.

### 1.4 Two-tier parallel checking (frozen shared exports + disposable body workers)
- [x] **Goal:** Scale checking across all CPU cores on unannotated real-world
  TypeScript **without** `FrozenChecker` hash-map overlays and **without**
  `tsgo`'s 4–8× duplicated type instantiation across isolated checkers.
- **Scope:**
  - **Tier 1 (shared, frozen before body checking):** Resolve cross-module
    exported symbol signatures, shared heritage/aliases, and reachable
    `.tsb-index` library types into a **read-only `SharedTypeArena`** so shared
    schemas (`zod`, `react`, shared models) are computed once rather than
    re-instantiated per thread.
  - **Tier 2 (disposable per-worker bump overlay):** Check all source files in
    parallel across worker threads using lightweight **thread-local
    `BodyCheckCtx` + local `BodyArena`s** whose `TypeId`s start at
    `shared.len()`. Lookups below `shared.len()` read lock-free from
    `SharedTypeArena`; body-only generic instantiations, expression types, and
    local relation caches allocate in `BodyArena` and reset immediately after
    each file, bounding peak memory by worker count rather than file count.
  - **Guardrail (no concurrent shared-arena writes):** Do **not** add mutexes or
    sharded locks to mutate `SharedTypeArena` from body workers — locking on
    interning/subtype hot paths kills scaling and risks non-deterministic
    `TypeId` ordering across worker counts.
  - **Guardrail (semantic query retention):** Diagnostics/emit mode
    (`check_program` / `session_check`) resets each worker's `BodyArena` after
    every file, while semantic query mode (`check_program_semantic` /
    `session_check_semantic`) must retain per-file `BodyArena` slices (or intern
    observed expression types into the retained semantic arena) so
    `semantic_type_of_node` and `semantic_type_*` queries never see dangling
    `TypeId`s.
  - Delete `FrozenChecker`, `arena_overlay*` / `values_overlay*` /
    `decls_overlay*`, and `find_parallel_files` settled-export heuristics.
- **Starting points:** [src/program.blood](src/program.blood),
  [src/checker/model.blood](src/checker/model.blood),
  [src/program/interface_bodies.blood](src/program/interface_bodies.blood).
- **Done when:** `large-2048` and unannotated multi-file benchmarks beat both
  `tsgo` and `tsrs` on wall time and peak RSS, `FrozenChecker` is deleted,
  diagnostics are verified 100% identical between single-threaded and multi-core
  runs, and `make verify` passes.

---

## Phase 1.5: Memoized Relations, Lazy Mapped Types & Arena Hygiene *(Execute Sequentially)*

Phase 1 made `tsb`'s frontend **1.5–2.2× faster than `tsgo`** on Load/Parse/Bind,
but empirical profiling on real-world generic-heavy repos (`kysely` 2.6s vs
94ms, `zod` >15s timeout vs 385ms, `trpc`/`react-hook-form` ~800 MB RSS vs
93–151 MB) shows the checker still performs orders of magnitude of redundant
work. Land these three focused, sequential PRs **before** Phase 2 and Phase 3.1
so `tsb` beats `tsgo` on cold generic-heavy checks and unblocks fast conformance
iteration.

### 1.5.1 Cycle-safe relation memoization & canonical union/intersection interning
- [x] **Goal:** Eliminate exponential re-traversal of structural subtype,
  assignability, and identity graphs (`compatible` / `identical_types`) and
  ensure canonical unions, intersections, and arrays share one `TypeId`.
- **Scope:**
  - Add a **3-state cycle-safe relation cache** (`True | False | Maybe`) for
    `compatible` ([src/checker/relations.blood](src/checker/relations.blood))
    and `identical_types`
    ([src/checker/relations_identity.blood](src/checker/relations_identity.blood))
    with explicit `mut` cache plumbing (leaving immutable public queries like
    `semantic_is_assignable` / `session_is_assignable` backed by a tiny scratch
    cache) — frozen read-only in `SharedTypeArena` with a per-file table in
    `BodyArena`.
  - **Soundness contract (mandatory key & taint rules):**
    - Encode `(base_relation, restrictive, method_callback, strict_arity)` in
      the cache key (or bypass on rare `method_callback || strict_arity`).
    - **Hard bypass (skip both read and write)** whenever
      `has_binder_entry(path)` is true (active `PATH_BIND_*` /
      `PATH_SWAP_SIDES` implicit substitution environment).
    - Track a per-recursion `min_dep_depth` / `unsettled` watermark so active
      coinductive cycle hits, `depth > 64`, heuristic cutoffs (`origin_hits` /
      `large_depth`), `demand_miss`, negated sub-checks (`!compatible(...)`),
      and unsettled/shell/incomplete types never poison the cache.
    - Guard reads of `SharedTypeArena`'s frozen relation cache against worker
      COW-shadowed `TypeId`s (`shadow_type_mask`), retain `cache_epoch` for
      genuine in-place structural mutations (`heritage.blood`, `resolve.blood`,
      `this_properties.blood`, `declarations_signatures.blood`), and replace
      `cache_epoch != epoch` materialization sentinels in
      [src/checker/relations.blood](src/checker/relations.blood) with an
      explicit `materialized_count`.
  - Strengthen **canonical structural hash-consing** for non-fresh **Unions,
    Intersections, and Arrays** (replacing the 2048-slot direct-mapped
    `recent_unions` cache while preserving `tsgo` alias/display/function-order
    semantics).
- **Starting points:** [src/checker/relations.blood](src/checker/relations.blood),
  [src/checker/relations_identity.blood](src/checker/relations_identity.blood),
  [src/checker/unions.blood](src/checker/unions.blood),
  [src/checker/model_arena.blood](src/checker/model_arena.blood),
  [src/checker/model_lifecycle.blood](src/checker/model_lifecycle.blood).
- **Done when:** `kysely`, `zod`, and `type-fest` no longer suffer exponential
  relation blowups, 1-vs-N worker diagnostics remain 100% identical, and
  `make verify && make realworld-ci` pass with zero diagnostic regressions.

### 1.5.2 Pooled `Map`-free `TypeMapper` & lazy concrete mapped-type shells
- [x] **Goal:** Stop allocating fresh `Map<u32, u32>` environments per
  substitution/key and stop eagerly materializing every property of concrete
  mapped types (`Partial<T>`, `Pick<T, K>`, `Omit<T, K>`, recursive mapped
  schemas) when callers only inspect a subset of members.
- **Scope:**
  - Replace per-call `Map<u32, u32>` and `Set<u32>` allocations in
    `generic_env`, `substitute`, `instantiate`, and `mapped_result`
    ([src/checker/relations_instantiation.blood](src/checker/relations_instantiation.blood),
    [src/checker/type_operators_mapped.blood](src/checker/type_operators_mapped.blood))
    with a compact pooled flat-slice `TypeMapper` (typically 1–4 entries).
  - Extend the existing `TF_IS_SHELL` / `shell_member` pattern to concrete
    object-shaped `mapped_result` types
    ([src/checker/type_operators_mapped.blood](src/checker/type_operators_mapped.blood))
    with strict TypeScript 7.1.2 guardrails:
    - **Eager outer form, lazy inner members:** resolve union distribution,
      primitives, arrays, tuples, `any`/`never`/`unknown`, `as` key-remapping
      clauses, and generic aliases eagerly; only keep concrete non-`as`
      object-shaped mapped/instantiated records lazy.
    - **Canonical `(origin, mapper_key)` interning** (including captured outer
      params for `TF_CAPTURES_OUTER`, rebinding polymorphic `self_id`, and
      preserving shadowed method type-parameter alpha-renaming) so recursive
      types like `DeepPartial<Node>` always return one `TypeId` for cycle
      detection.
    - **Observationally pure on-demand member lookup:** resolve individual
      properties via a `(thunk_id, name) -> Field` cache replicating exact
      modifiers and `strictNullChecks` / `exactOptionalPropertyTypes` stripping
      (never exposing an unmaterialized shell as an empty `{}` record).
    - Keep homomorphic `M<A> <: M<B>` short-circuits strictly limited to
      identity-projection / proven-covariant non-`as` templates over
      non-distributing operands (building on existing
      [src/checker/relations_mapped.blood](src/checker/relations_mapped.blood)
      and
      [src/checker/relations_variance.blood](src/checker/relations_variance.blood)).
- **Starting points:** [src/checker/type_operators_mapped.blood](src/checker/type_operators_mapped.blood),
  [src/checker/relations_instantiation.blood](src/checker/relations_instantiation.blood),
  [src/checker/relations_mapped.blood](src/checker/relations_mapped.blood),
  [src/checker/relations_objects.blood](src/checker/relations_objects.blood).
- **Done when:** `zod`, `kysely`, `trpc-server`, and `react-hook-form` beat
  `tsgo` on cold `--noEmit` wall time with dramatic RSS reductions, and
  `make verify && make realworld-ci` pass with zero regressions.

### 1.5.3 Arena reclamation, pool-leak fixes & hot lookup hygiene
- [x] **Goal:** Fix permanent `TypeArena` pool leaks and single-threaded memory
  retention, eliminate catastrophic `demand_miss` full retries, and remove hot
  string-cloning and `TypeId`-order determinism hazards.
- **Scope:**
  - **Unify 1-worker and N-worker checking:** Route `workers == 1` through
    `freeze_shared_arena` + disposable per-file `BodyArena` (removing the
    `if workers <= 1` bypass in
    [src/program/parallel_check.blood](src/program/parallel_check.blood)) so
    single-threaded checks reclaim body types O(1) per file and share 100%
    identical code paths and diagnostics with multi-core runs. Keep
    deterministic per-file `reset_body_for_file` (never carry `BodyArena`
    shadows, `TS2589` step counts, or `unique symbol` state across files).
  - **Fix permanent pool & slot leaks:** Eliminate `O(N²)` dead-slice copies in
    `pool_append_field`, `pool_append_id`, and `set_type_fields`
    ([src/checker/model_arena.blood](src/checker/model_arena.blood)), and stop
    `instantiate`
    ([src/checker/relations_instantiation.blood](src/checker/relations_instantiation.blood))
    from pre-allocating orphaned dummy `TypeData` slots before unwrap/tuple
    checks.
  - **Trim Tier 1 & replace full `demand_miss` retries:** Restrict
    `collect_tier1_symbols`
    ([src/program/parallel_check.blood](src/program/parallel_check.blood)) to
    settle only cross-file-referenced exports (skipping dead barrel
    re-exports), and replace `check_pass_parallel`'s full `lazy = false`
    whole-program retry with targeted loading of only the missed symbols.
  - **Hot lookup hygiene & strict determinism:** Finish migrating hot
    `field_of` (`Field.clone()`) callers to existing `@derive(Copy) FieldMeta`
    (`field_meta_of`); pack `completed_records` and `merged_origins` into
    unused `TypeData.flags` bits (`21`, `22`); and remove raw
    `TypeId`/`arena_len`-dependent sorting in
    [src/checker/model_describe.blood](src/checker/model_describe.blood) and
    [src/checker/enums.blood](src/checker/enums.blood). *(Profile-gated: only
    if post-1.5.2 profiles still show field lookups or the ~4 hot `u32`-keyed
    maps above 5%, attach an optional sorted field-index side slice for >16-field
    records — keeping `type_fields` strictly in source declaration order — or
    convert those hot maps to dense vectors.)*
- **Starting points:** [src/program/parallel_check.blood](src/program/parallel_check.blood),
  [src/checker/model_arena.blood](src/checker/model_arena.blood),
  [src/checker/model_lifecycle.blood](src/checker/model_lifecycle.blood),
  [src/checker/relations_objects.blood](src/checker/relations_objects.blood),
  [src/checker/model_describe.blood](src/checker/model_describe.blood).
- **Done when:** Peak RSS on `trpc-server`, `react-hook-form`, `kysely`, and
  `zod` drops into ~1–1.2× of `tsgo` on both 1 core and N cores, parallel check
  is strictly faster than single-threaded check with 100% identical diagnostics,
  and `make verify && make realworld-ci` pass.

---

## Phase 2: Algorithmic Speed Multipliers *(Beyond `tsgo` & `tsrs`)*

Exploit `tsb`'s pure architecture to skip orders of magnitude of work that
`tsgo` is forced to repeat on every build — using **100% option-independent,
merge-safe representations** that never bloat `bin/tsb` or fight Phase 3's
conformance work.

### 2.1 Option-independent sidecar `.tsb-index` & binary AST+binding slabs (`lib.*.d.ts` & `node_modules`)
- [x] **Goal:** Turn cold project checking from **O(all installed `node_modules`
  `.d.ts` code + disk UTF-8 lib re-parsing)** into **O(declarations your
  project actually imports)** — with zero `bin/tsb` binary bloat and 100%
  soundness across `CheckOptions`, peer dependencies, and declaration merging.
- **Scope:**
  - **On-demand binary AST+binding slabs for `lib.*.d.ts`:** Leverage
    Phase 1.2's flat `NodeData` / `NodeId(u32)` pools to generate compact
    columnar/delta-encoded binary AST + binding + symbol-index slabs (`.tsb-slab`)
    on demand under the shared user cache (`$XDG_CACHE_HOME/tsb/slabs/v1`,
    keyed by full BLAKE3 content hash and validated by `xxh64` of the `.d.ts`
    bytes) — **adding 0 bytes to `bin/tsb` and shipping no pre-baked sidecars
    in `lib/tsb/`**, while preserving `--libDir`, `TSB_LIB_DIR`,
    `libReplacement`, `--noCache`, and watch edits cleanly.
  - **Auto-cached `node_modules` `.d.ts` package indexes:** Generalize
    [src/program/library_index.blood](src/program/library_index.blood) and
    [src/program/interface_bodies.blood](src/program/interface_bodies.blood)
    from global `lib.*.d.ts` files to external `.d.ts` packages in
    `node_modules` when `skipLibCheck` is active, caching option-independent
    symbol/export/span indexes (`.tsb-index`) under the same
    `$XDG_CACHE_HOME/tsb/slabs/v1` cache keyed by package manifest + `.d.ts`
    tree digest.
  - **Guardrail (never bake checked `TypeData` into package/lib slabs):**
    Because `strictNullChecks`, `exactOptionalPropertyTypes`,
    `strictBuiltinIteratorReturn`, `noUncheckedIndexedAccess`, peer
    dependencies, and cross-file declaration merging (`Array<T>`, `Window`,
    `declare module`) alter resolved types, keep Phase 2.1 slabs strictly at the
    **AST + Bindings + Symbol/Export Index** level.
  - **Guardrail (never skip augmentations or side-effect directives):** Package
    indexes **must** scan and record every `declare global { ... }`,
    `declare module "..." { ... }` module augmentation, `/// <reference ... />`
    directive, and side-effect-only `import "./..."` across the package's
    `.d.ts` tree, and eagerly activate them whenever any file in that package is
    reached (critical for `@types/*`, `vite/client`, `hono`, `vitest`,
    `express`, and `zustand`).
  - Lazily materialize only the exported declarations, interface members, and
    active augmentations transitively reached from user code, skipping untouched
    `.d.ts` files and unreferenced declarations completely.
- **Starting points:** [src/program/library_index.blood](src/program/library_index.blood),
  [src/program/interface_bodies.blood](src/program/interface_bodies.blood),
  [src/driver/libraries.blood](src/driver/libraries.blood),
  [src/driver/loader.blood](src/driver/loader.blood),
  [tools/package.mjs](tools/package.mjs).
- **Done when:** Cold `tsb --noEmit` on `node_modules`-heavy, augmentation-heavy,
  and deep-barrel repos (`hono`, `vite`, `zustand`, `date-fns-core`, `zod`,
  `tanstack-query-core`) skips >80% of unreferenced `.d.ts` parsing with **zero**
  diagnostic differences against unindexed runs, `bin/tsb` stays ~4.4 MB, and
  `make verify` passes.

### 2.2 Zero-config sub-10ms warm checks for `tsb --noEmit`
- [x] **Goal:** Deliver persistent-`Session` incremental speed (<10 ms) on
  ordinary stateless `tsb --noEmit` CLI runs, git hooks, CI caches, and coding
  agent loops — with zero `tsconfig.json` changes required.
- **Scope:**
  - **Build directly on existing incremental & selective infrastructure:**
    Extend [src/project/incremental.blood](src/project/incremental.blood)
    (`tsb-build-3` + racy-ctime-safe `stat_file_stamp`) and lift the
    `config.no_emit` guard in
    [src/driver/selective.blood](src/driver/selective.blood) so stateless
    `tsb --noEmit` runs reuse cached diagnostics and `.d.ts` dependency
    summaries automatically (preserving `const enum` inlining, `type_only`
    elision, `private`/`protected` class APIs, and `CheckOptions` soundness
    without introducing a fragile binary Type-IR format ahead of Phase 3).
  - **4-primitive filesystem observation recorder:** Record every filesystem
    query made during a check as one of four primitives:
    1. `Read(path)` → `BLAKE3@stat_sig` (with settled `mtime`/`ctime` guard to
       avoid racy same-second edits, falling back to full content hashing)
    2. `Probe(path)` → missing / dir / file+size (soundly invalidates negative
       module-resolution lookups when a new file shadows a fallback path)
    3. `Canon(path)` → resolved `realpath` (soundly handles symlinks and `pnpm`
       store target swaps)
    4. `Dir(path)` → sorted directory listing + entry-kind digest (soundly
       invalidates `tsconfig.json` `include` globs on file add/delete)
    Plus an `uncacheable` tripwire if any observed file changes mid-check.
  - **Lock-free, two-level content-addressed store:** Map project/config keys
    to multi-candidate manifest files (`m/<key>` holding up to 8 candidate
    observation lists, avoiding cache thrashing across branch switches or flag
    toggles) pointing to immutable result blobs (`r/<result_hash>`) containing
    diagnostics and compact module interface summaries (`api_hash`, resolved
    dependency digests, and pre-indexed `.d.ts` stubs), with `--noCache` /
    `TSB_NO_CACHE=1` opt-out.
  - **Guardrails (zero repo pollution, fail closed, lock-free):** Store caches
    outside the repo (`$XDG_CACHE_HOME/tsb` / `~/Library/Caches/tsb`,
    overridable via `TSB_CACHE_DIR`, with `CACHEDIR.TAG`, memoized compiler
    `build_id` under `id/`, and bounded LRU eviction via `TSB_CACHE_SIZE`), key
    on compiler `build_id` + cache schema + full resolved `tsconfig.json`
    `extends` chain + CLI flag fingerprint + full observation log, write via
    temp file + atomic rename, and fall back cleanly to a full cold check on
    any mismatch or corruption.
- **Starting points:** [src/project/incremental.blood](src/project/incremental.blood),
  [src/driver/selective.blood](src/driver/selective.blood),
  [src/session.blood](src/session.blood).
- **Done when:** Unchanged repeat `tsb --noEmit` and body-only CLI edits on
  `app-512` and `large-2048` finish in <10 ms with verified diagnostic
  equivalence to cold `--noCache` checks, and integration tests cover
  `tsconfig` `extends` edits, negative probe shadowing, glob additions,
  symlink/`pnpm` updates, branch switches, and concurrent invocations.

### 2.3 Automated upstream TypeScript diff radar (`tools/upstream-diff.mjs`)
- [x] **Goal:** Make keeping up with future TypeScript `7.x+` releases fast,
  mechanical, and regression-locked.
- **Scope:**
  - Build `tools/upstream-diff.mjs` operating on `.cache/typescript.git` between
    any two upstream tags/commits (e.g. `v7.1.2..v7.2.0`):
    - Lists added/modified fixtures under `tsc/testdata/tests/cases/` and runs
      `tsb` differentially on just those delta cases.
    - Summarizes upstream changes under
      `tsc/internal/{scanner,parser,binder,checker,transformers}` grouped by
      subsystem so contributors and agents can port behavioral deltas directly.
  - Document the upstream bump workflow in [DEVELOPMENT.md](DEVELOPMENT.md).
- **Starting points:** [tests/upstream.mjs](tests/upstream.mjs),
  [DEVELOPMENT.md](DEVELOPMENT.md).
- **Done when:** `node tools/upstream-diff.mjs <old> <new>` produces a clean,
  reproducible delta report and runs differential checks on changed fixtures.

---

## Phase 3: TypeScript 7.1.2 Compatibility & Two-Path Emit *(Parallelizable)*

With Phase 1 and Phase 1.5's lazy, memoized checker in place, burn down
remaining TypeScript 7.1.2 conformance and real-world discrepancies cleanly
under monotonic regression ledgers.

### 3.1 Real-world zero-discrepancy gate (`make realworld`: 17/17 repos)
- [ ] **Goal:** Reach **0 diagnostic discrepancies** against `tsgo` 7.1.2 across
  all pinned open-source packages in
  [tests/realworld-repos.json](tests/realworld-repos.json) (tracked in
  [tests/realworld-pending.json](tests/realworld-pending.json)) while tracking
  head-to-head wall time and peak RSS against `tsgo`.
- **Priority order & shipping gate:**
  1. **Tier 1 & near-zero packages:** `marked`, `vitest-utils`, `hono`,
     `date-fns-core`, `zustand`, `vite`.
  2. **Generic-builder, router & ORM packages:** `kysely`, `react-hook-form`,
     `trpc-server`, `tanstack-query-core`, `valibot`, `zod`.
     *(Reaching parity across Priorities 1–2 — all 16 real application/library
     repos — is the trust gate that unblocks Phase 4.)*
  3. **Type-level stress suite (`type-fest`):** Burn down remaining pure
     type-operator edge cases continuously, **without** letting `type-fest`
     block Phase 4 (`tsb lint` / `tsb bundle --dts`).
- **Done when:** Priorities 1–2 (16/17 real-world libraries) match `tsgo` 7.1.2
  diagnostics, pass injected `TS2322` fault detection, pass `tsgo` `.d.ts`
  consumer checks, and report tracked wall-time + RSS numbers vs. `tsgo` (with
  `type-fest` tracked to zero as Priority 3).

### 3.2 Upstream corpus syntax & semantic parity (`make corpus`, `make corpus-semantics`)
- [ ] **Goal:** Drive `make corpus` (278 pending in
  [tests/corpus-pending.json](tests/corpus-pending.json)) to ~100% and
  `make corpus-semantics` (5,143 pending in
  [tests/corpus-semantics-pending.json](tests/corpus-semantics-pending.json))
  past **92%+** across upstream `conformance/` and `compiler/` suites.
- **Focus areas:** Contextual typing & generic callback inference, conditional &
  mapped type assignability, JSDoc/JavaScript (`salsa`) inference, control-flow
  narrowing joins, and exact diagnostic codes/spans.

### 3.3 Clean two-path JS emit & 100% `.d.ts` parity (`make emit`, `make declarations`)
- [ ] **Goal:** Keep modern TS type erasure zero-copy fast while eliminating
  overlapping byte-patch complexity for downlevel transforms, and drive `.d.ts`
  emit to 100% `tsgo` consumer acceptance.
- **Architectural rule for JS emit:**
  - **Fast path (type erasure + simple local rewrites):** Keep zero-allocation
    byte-span `Transform` edits in
    [src/emit/transform.blood](src/emit/transform.blood) for the common modern-JS
    case.
  - **AST lowering path (structural transforms):** Route `?.`, `??`,
    `??=`/`&&=`/`||=`, `--define` constant replacement, and compound downlevel
    rewrites through clean AST-to-AST passes emitted via `print_ast`
    ([src/emit/codegen.blood](src/emit/codegen.blood)) + Source Map v3
    composition ([src/emit/source_map_decode.blood](src/emit/source_map_decode.blood))
    rather than stacking overlapping byte-offset patches.
- **Conformance targets:** Burn down remaining pending fixtures in
  [tests/emit-pending.json](tests/emit-pending.json) (386 pending, verified by
  Node runtime execution parity, including differential unminified vs.
  `--minify` and fast-path vs. AST-lowering equivalence checks) and
  [tests/declarations-pending.json](tests/declarations-pending.json) (446
  pending, verified by `tsgo` consumer checks).

---

## Phase 4: Unified Single-Binary Toolchain *(Type-Powered Tools First)*

`tsgo` is scoped strictly to `tsc`, forcing TypeScript teams to run separate
processes for checking, type-aware linting, JS bundling, and `.d.ts` rollups.
`tsb` prioritizes the workflows that directly leverage its in-memory type
checker (`4.1` and `4.2`) and pure Blood embedding (`4.3`) before tackling
non-type-aware syntax tooling (`4.4`).

### 4.1 Zero-IPC type-aware linter, compiler auto-fixes & coding-agent UX (`tsb lint`, `--fix`, `docs/agents.md`)
- [ ] **Goal:** Deliver instant **type-aware linting** and safe **auto-fixes**
  directly over `tsb`'s live `Program` and `TypeArena` — with zero external
  process spawning or JSON IPC serialization — alongside first-class structured
  diagnostics for coding agents.
- **User-facing API & CLI:**
  - **Structured `fixits` on core diagnostics (`src/diagnostics.blood`):**
    Extend both core compiler `Diagnostic`s and `LintDiagnostic`s with optional
    byte-span `SourceEdit` fix-its carrying an explicit confidence flag
    (`applies: true|false`) so unambiguous mechanical fixes (typo suggestions,
    missing `import type` under `verbatimModuleSyntax`, missing `override` /
    `async`, unused imports, and safe lint fixes) can be applied directly via
    `tsb --fix` (with `--fix-dry-run` printing a diff) while ambiguous
    suggestions remain visible in JSONL output without auto-mutating code.
  - **High-signal diagnostics & agent ergonomics:**
    - Support human/agent-friendly **library-frame collapsing** and
      **closeness-ranked overload explanations** for deep generic libraries
      (`zod`, `trpc`, `kysely`) while keeping exact `tsgo` diagnostic formatting
      intact for conformance mode.
    - Ship a concise, high-signal `docs/agents.md` documenting invocations,
      JSONL diagnostic/fix-it schema, and a strict exit-code contract (`0`
      success, `1` source/lint errors, `2` invalid CLI/config, `4` internal
      compiler error).
  - Pure Blood API: `LintOptions`, `LintRule`, `LintDiagnostic` (with optional
    autofix `Vec<SourceEdit>`), `lint_program`, and `apply_lint_fixes`.
  - Suppression comments (`// tsb-disable-next-line <rule>`).
  - High-signal starter rule set combining syntax, scope, import-graph, and
    type queries: `no-floating-promises`, `await-thenable`,
    `no-misused-promises`, `no-unnecessary-condition`, `no-unsafe-return`,
    `no-unused-imports`, `eqeqeq`, `no-debugger`, `no-unused-vars`, and
    `prefer-const`.
  - CLI: `tsb lint [--fix] [--fix-dry-run] [--format ...]` plus `--lint` and
    `--fix` flags to run rules/fixes in the same pass as `tsb --noEmit` at
    near-zero extra wall time.
- **Starting points:** [src/diagnostics.blood](src/diagnostics.blood),
  [src/diagnostic_format.blood](src/diagnostic_format.blood),
  [src/semantic.blood](src/semantic.blood),
  [src/session.blood](src/session.blood),
  [src/checker/directives.blood](src/checker/directives.blood),
  [src/emit/source_map.blood](src/emit/source_map.blood).
- **Done when:** Every rule and compiler fix-it has positive, negative,
  suppression, `--fix-dry-run`, and autofix tests, `docs/agents.md` and exit
  codes are documented and tested, runs both in-memory and via CLI, and passes
  `make test && make bandage`.

### 4.2 Single-pass type-checked bundler, `.d.ts` rollup & compiler `--facts` (`tsb bundle`)
- [ ] **Goal:** Replace multi-tool `tsc` + `esbuild`/`rolldown` +
  `rollup-plugin-dts` build pipelines with a single-pass bundler that checks
  types, tree-shakes JS, emits rolled-up `.d.ts` declarations, and explains its
  decisions from one in-memory graph.
- **Step A — Core JS/TS Bundler (`tsb bundle` & `bundle_program`):**
  - Type-checking enabled by default (`--no-check` escape hatch) with automatic
    `tsconfig.json` discovery.
  - Dual-edge resolution: type edges (`.d.ts` / `@types/*`) for checking and
    runtime edges (`exports`/`imports` conditions, `browser`/`module`/`main`,
    `require()`, dynamic `import()`) for bundling, plus `--external` and
    `--packages=external`.
  - Formats & transforms: `--format esm|cjs|iife`, `--platform browser|node|neutral`,
    scope-hoisted ESM statement/export tree-shaking (`"sideEffects"` &
    `/* @__PURE__ */`), safe `__commonJS` wrapping, JSON/text/binary loaders,
    `--define K=V`, `--drop debugger|console`, `--minify`, remapped Source Map
    v3 output, `--metafile`, and structured `--facts=<file>` JSON introspection
    explaining *why* compiler/bundler decisions happened (exact file:line
    side-effect witnesses keeping a module/export alive, top generic
    instantiation hotspots, and selective-check fallback reasons).
- **Step B — Bundled `.d.ts` Rollups, Code Splitting & Watch (`--dts`, `--splitting`, `-w`):**
  - `--dts`: emit clean, self-contained `.d.ts` declaration bundles directly
    from the linked symbol/type graph alongside JS outputs, verified by `tsgo`
    consumer type-checking.
  - `--splitting`: multi-entry shared chunks and dynamic `import()` chunking
    with content-hashed filenames.
  - `tsb bundle -w`: sub-20ms incremental watch rebundling powered by `Session`.
- **Verification gates:** Rollup `test/function` & `test/chunking-form` suites,
  esbuild bundler scenarios, Node runtime equivalence across `realworld` repos,
  and head-to-head wall-time/size benchmarks vs. `esbuild` and `rolldown`.

### 4.3 Capability-free `tsb_core` Blood library package split
- [ ] **Goal:** Separate the pure, capability-free compiler/linter/bundler
  library (`caps: []`) from the CLI/OS driver (`src/main.blood`, `src/driver*`,
  `src/project/*`) so downstream Blood applications — and fused native-speed
  plugins (custom lint rules, schema/data validators, and type-checked code
  generators running directly over `Program` and `TypeArena` with zero IPC or
  AST serialization overhead) — can embed `tsb_core` without declaring host
  filesystem/process capabilities.
- **Starting points:** [package.blood](package.blood),
  [docs/09_api_stability.md](docs/09_api_stability.md).
- **Done when:** A downstream Blood package with `caps: []` compiles and runs
  against `tsb_core`, and `make build`, `make verify`, and `make package` pass.

### 4.4 Deterministic code formatter (`tsb fmt` & Blood API) *(Lower priority — after 4.1–4.3)*
- [ ] **Goal:** Provide a fast, idempotent, Prettier-style formatter for
  JS/TS/JSX/TSX in the same binary and pure Blood API once the type-powered
  tools (`4.1`–`4.3`) have shipped.
- **Priority guardrail:** Formatting does not leverage `tsb`'s type checker and
  carries high aesthetic edge-case churn; do **not** start `4.4` ahead of `4.1`
  (`tsb lint`) or `4.2` (`tsb bundle --dts`).
- **User-facing API & CLI:**
  - Pure Blood API: `FormatOptions` (`print_width`, `tab_width`, `use_tabs`,
    `semi`, `single_quote`, `trailing_comma`) and `format_source(source, options)`
    built on a Wadler-Lindig Doc IR in `src/format/`.
  - CLI: `tsb fmt [--check] [--write] [paths...]`.
- **Starting points:** [src/syntax/ast.blood](src/syntax/ast.blood),
  [src/syntax/scanner.blood](src/syntax/scanner.blood) (`Parsed.comments`).
- **Done when:** Formatting is strictly idempotent (`format(format(x)) == format(x)`),
  preserves comments and AST semantics (`parse` equivalence), and passes
  property tests plus `make test && make bandage`.

---

## Explicit Non-Goals (For Now)

- **LSP server (`tsb --lsp`):** Intentionally deferred. `tsb` targets CLI, CI,
  build pipelines, and coding-agent verification loops first; `Session`,
  `NodeId(u32)`, and demand-driven checking keep adding an LSP straightforward
  later if real demand emerges. Do not start LSP work unprompted.
- **Parallel Tier 1 (SCC-DAG) & Binary Type-IR module summaries (`.tsb-mod`):**
  Intentionally deferred until **after** Phase 1.5 benchmarks and Phase 3's
  conformance work stabilize `TypeData`. Keep `SharedTypeArena` strictly
  single-freeze and keep Phase 2.1/2.2 on option-independent AST+binding slabs
  and `.d.ts` summaries unless post-Phase-1.5 profiles prove serial Tier 1 or
  stub parsing exceeds ~15% of runtime.

---

## Verification Reference

```sh
make test                 # blood check + blood lint + unit/property tests
make bandage              # static analysis (must be 0 findings)
make changes-validate     # validate .changes/ release notes
make changes-preview      # preview next version and CHANGELOG entry
make verify               # full CI verification suite
make realworld-ci         # fast Tier 1 open-source repo gate
make realworld            # all 17 pinned open-source repos vs tsgo 7.1.2
make bench                # in-memory phase & Session benchmarks vs tsgo
make bench-all            # CLI benchmarks across tsb, tsgo, and tsrs
```

Inspect differential mismatches with `--details` and lock in reviewed new passes
with `--record` (monotonic — refuses to drop existing passes):

```sh
node tests/corpus.mjs --details
node tests/corpus-semantics.mjs --details
node tests/emit.mjs --details
node tests/declarations.mjs --details
```

See [docs/10_testing.md](docs/10_testing.md) for harness architecture and
regression ledger formats.
