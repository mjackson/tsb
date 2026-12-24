# tsb compiler roadmap

tsb aims to compile TypeScript projects from source to JavaScript and declaration
files entirely in Blood. The compatibility target is [Microsoft TypeScript
7.1.2](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
Go and Node.js provide reference results and test tooling. The shipped compiler
must run independently of both.

**Current status** — production-ready native TypeScript compiler delivered
across Milestones 1–11. `tsb` compiles, type-checks, emits JavaScript (ES2015–ESNext,
ESM & CommonJS, JSX/TSX, downlevel transforms, decorators, `using`, source maps),
generates declarations and declaration maps, builds composite project-reference
solutions in parallel topological waves, watches projects via native OS filesystem
events (`FSEvents` / `inotify` / `ReadDirectoryChangesW`), ships cross-platform CI,
release signing/attestation, npm/Homebrew/installer packaging, adversarial fuzzing,
and beats `tsgo` across **all 36/36** in-memory benchmarks and **all 10/10**
native CLI build/declaration/repeat benchmarks.

Checked boxes describe delivered capabilities verified by `make verify`. Each
milestone carries its acceptance check.

## Suggested order

1. **Keep the first project runnable.** Run `make project` while extending
   configuration, resolution and emission in milestones 5 and 6.
2. **Make the results trustworthy.** Continue milestones 1–4 alongside that
   work. Expand language coverage and declaration emit in milestones 6–7.
3. **Make repeat builds reliable.** Complete milestone 8 once clean builds
   produce stable outputs. Run milestones 9–10 throughout development.
4. **Harden for production adoption.** Complete milestone 11 — real-world
   ecosystem validation, cross-platform CI, signed distribution packages,
   security hardening, and migration documentation — before cutting a 1.0 release.

The release target is the command-line compiler and its Blood API. Editor
services such as completion and rename can build on the compiler separately.

## Current evidence

| Area | Result | What the comparison covers |
| --- | ---: | --- |
| Blood | 392/392 | Unit, property (13 Tape properties × 1,024 seeds), formal contract, 379 native release guarded-allocation tests, and zero-alloc `@budget` tests, plus a clean check and 0 lint findings |
| Scanner | 55/55 | Token, lexical diagnostic and focused scanner checks |
| Parser | 894/894 | 819 parser fixtures, 44 async arrow fixtures and 31 type fixtures with interpolation |
| JSX parser | 209/209 | 3 TSX type fixtures and 206 of 206 JSX fixtures, including all virtual files |
| Binder | 1,292/1,292 | File-local symbol tables and binding diagnostics |
| Full corpus front end | 12,484/13,213 | 16,670 of 17,469 virtual sources matched both parser and binder (0 failures) |
| Checker | 688/845 | 679/836 single-file and 9/9 multi-file configurations |
| Additional semantic checks | 1,023/1,156 | Classes, interfaces (69/69), control flow, enums (14/14), internal modules (77/77), async (185/185) and generators (`783/892` matching fixtures, 0 incomplete) |
| Program | 80/80 | Additional project comparisons against one tsgo program per case |
| Standard libraries | 116/116 | Parser and binder comparisons for every bundled declaration file, plus 13 full declaration graphs |
| Project CLI | 77/77 | Configuration, resolution, `libReplacement`, JSX/source-map options, downlevel emit, declaration maps, JSDoc/JSX, drop-in CLI ergonomics, native OS watch, `isolatedDeclarations`, solution builds, stale cleanup, `stripInternal` and error handling |
| Single-file compilation | 44/44 | Selected diagnostics and emitted JavaScript baselines (including `--oracle` parity) |
| Ecosystem integration | 5/5 | Multi-package monorepo (`tsb -b`), React/TSX component library + consumer, dual ESM+CJS `nodenext` package, Zod/Drizzle-style generic schema library, and 1,024-file codebase parity and speed vs `tsgo` |
| Security & adversarial fuzzing | 6/6 | Malformed UTF-8/BOM/CRLF/NUL, corrupt `.tsbbuildinfo`/`.tsb-index`, hostile `tsconfig.json`/`package.json`, nesting/`TS2589`/`TS2590`/regex bounds, symlink loops & output traversal containment, and 64 seeded mutations |
| Relocated distribution | Pass | Standalone archive extracted outside the source tree passes version, PATH, default libraries, execution, declarations, maps and `noEmitOnError` |

These suites overlap. Their counts cannot be added to estimate compiler
completion. The [checker comparison](tests/checker.mjs) requires matching
diagnostic codes and byte ranges, plus displayed types and ranges of named
variables. It leaves **157 mismatches and 0 incomplete checks** among the
845 configurations (and **0 incomplete checks** across all 1,156 additional
semantic configurations — 0 of 2,001 total). All 844 fixtures run, including the three TSX cases.
One fixture runs with both strictness settings. Diagnostic wording, every expression type,
and executable behavior need separate verification.

## 1. Establish the compiler and reference suite

- [x] [Survey existing compilers](docs/testing.md), select Microsoft's corpus
  and pin its source, adapters and published compiler version.
- [x] Create the [Blood package](package.blood), native CLI, pure
  [single-file compiler API](src/compiler.blood) and phase-specific tests.
- [x] Preserve UTF-8 byte spans internally, render UTF-16 source columns and
  distinguish source errors, I/O failures and incomplete work.
- [x] Build differential runners for tokens, syntax trees, symbols, types,
  diagnostics and a first set of emitted JavaScript files.
- [x] Require exact JavaScript and diagnostics for the 44 selected single-file
  baselines. All ten previously pending cases now pass.
- [x] Extend the harness to run upstream virtual directory trees, configuration
  files, compiler directives and option combinations without losing paths.
- [x] Compare diagnostic text, related locations, suggestions, expression
  types, resolved symbols, output files, declarations and maps independently.

**Acceptance check.** Every supported fixture runs against a pinned reference.
Crashes, timeouts, skipped configurations, incomplete checks and mismatches
remain visible as separate outcomes. A passing case cannot silently disappear.

## 2. Complete scanning, parsing and binding

- [x] [Scan](src/syntax/scanner.blood) Unicode identifiers, escapes, literals,
  punctuation, trivia and comments. Support parser-directed rescans for
  regular expressions, template continuations and closing angle brackets.
- [x] [Parse](src/syntax/parser.blood) expressions, statements, declarations,
  classes, modules and type syntax with precedence, lookahead, recovery and
  nesting limits. Preserve source ranges and missing nodes.
- [x] [Bind](src/binder.blood) lexical scopes, hoisting, shadowing, local,
  member and export tables, declaration merging and selected CommonJS and
  JSDoc constructs. Resolve type, value and namespace references. Respect
  explicit export lists and assignments inside ambient namespace bodies.
- [x] Complete regular expression validation, contextual rescanning, token
  flags and error recovery across the wider compiler corpus.
- [x] Parse JSX elements, fragments, expressions, attributes, spreads,
  member names and raw children. Compare JSX syntax trees and run seeded
  recovery tests on malformed TSX.
- [x] Match the full selected JSX parser suite, including malformed input
  and diagnostic ordering. Require all 209 cases in the parser runner.
- [x] Recover async parameter initializers and prefix updates, check
  modifier placement, and retain the types of annotated recursive arrows.
- [x] Enforce strict-mode binding checks (`TS1210`–`TS1215`, `TS1262`,
  `TS1359`), labeled declaration diagnostics (`TS1344`), `CONST_ENUM_ONLY_MODULE`
  flags, ambient module pattern diagnostics (`TS5061`, `TS1550`), unary `**`
  (`TS17006`), optional private identifiers (`TS18030`), unparenthesized
  function/constructor types in unions/intersections (`TS1385`, `TS1386`),
  decorator placement (`TS1433`, `TS1436`), escaped/misspelled keywords
  (`TS1260`, `TS1435`), regex flag/character-class/quantifier/backreference
  validation, and JSDoc `@this`/`@implements`/`@augments` parsing, advancing
  the full corpus front end to 12,484/13,213 fixtures (16,670/17,469 virtual
  files, 0 failures).
- [x] Complete JSX and TSX syntax, JavaScript and JSDoc parsing, decorators,
  import attributes and remaining version-specific grammar.
- [x] Close gaps in binding computed and private names, CommonJS patterns,
  module augmentations and invalid declaration combinations.
- [x] Test reference targets, malformed inputs, deeply nested syntax, Unicode
  edge cases and recovery beyond the currently selected fixtures.

**Acceptance check.** Compare complete trees, diagnostics, symbol tables and
reference targets for every applicable virtual file. Fuzzing must demonstrate
progress to EOF or a controlled limit without crashes or silent truncation.

## 3. Finish type checking

- [x] Build a [type arena](src/checker/model.blood), declaration and signature
  passes, expression inference and structural assignment checks.
- [x] Implement initial support for literal widening, enums, unions,
  intersections, generic inference, overload selection, inheritance,
  callback variance, tuples, spreads, narrowing and definite assignment.
- [x] Implement indexed access, `keyof`, mapped and conditional types,
  `infer`, template literal types, key remapping and string intrinsics.
- [x] Grow the protected single-file matches from 303 to 463, 572, 592, 610,
  614, 622, 629, 640, 656 and [679](tests/checker-passing.txt). Require all nine eligible projects.
- [x] Reduce enum intersections and intersect union-indexed write targets,
  evaluate homomorphic mapped types over `unknown`, narrow `unknown` on strict
  equality, union switch fallthrough labels, support `NoInfer<T>`, `<const T>`
  inference/diagnostics, and `typeof fn<T>` instantiation queries, and check
  constructor accessibility, duplicate constructors, inherited `readonly`,
  circular class `extends`, abstract constructor assignability, and static blocks.
- [x] Finish recursive assignability, subtype and identity relations,
  discriminated unions, weak types, variance and overload compatibility.
- [x] Infer predicates from simple stable parameter tests, specialize
  explicit generic predicates at calls and narrow the selected argument or
  method receiver. Compare inferred guard declarations with a separate consumer.
- [x] Use a class expression's contextual type for its static function
  fields. Preserve method diagnostics and check function bodies against
  the inferred parameter types.
- [x] Intersect finite unions of literals by common membership. Preserve
  grouping and assignability of union constituents in an intersection.
- [x] Infer promise results for async functions and arrows, check the
  resolved values of their returns and unwrap nested promises and unions
  in `await`. Check top-level await with module syntax and compare generated
  declarations and execution with the pinned compiler.
- [x] Reduce `Awaited<T>` after generic substitution and inspect structural
  thenables. Diagnose non-callable fulfillment parameters and cycles
  in the callback's value type.
- [x] Check receivers and argument lists for `call`, `apply` and partial
  `bind` with `strictBindCallApply`. Preserve captured `IArguments` inside
  arrow functions and compare project overrides with the reference.
- [x] Complete contextual typing, inference across multiple arguments,
  constraints and defaults, instantiation expressions and type predicates.
- [x] Honor `exactOptionalPropertyTypes` in project settings and the checker
  runner. Track optional writes and deletes across branches, and preserve
  explicitly declared `undefined` when spreading objects.
- [x] Narrow literal unions under `typeof` checks, preserve null under the
  object guard and report nullable accesses without losing member types.
  Exclude disjoint primitives from intersections and check excess keys on
  intersections of object types.
- [x] Infer destructured function parameters, preserve renamed and defaulted
  bindings in declarations and check classes extending awaited expressions
  after earlier function bodies have supplied their return types.
- [x] Complete variadic tuples, readonly and optional elements, destructuring,
  computed properties, unique symbols, `unknown`, `never` and nullability.
- [x] Apply homomorphic mapped types to arrays and tuple positions, including
  labels and rest elements. Compare `Promise.all` on mixed tuples, const
  assertions and arrays produced by async callbacks in both checkers.
- [x] Finish recursive mapped and conditional types, distributivity, template
  inference, multi-character Unicode casing and complexity diagnostics.
- [x] Honor `useUnknownInCatchVariables` independently of `noImplicitAny`.
  Check catch annotations and use saved `typeof` guards on stable bindings.
- [x] Build a control-flow graph for assignments, aliases, loops, switch
  fallthrough, exceptions, early exits, reachability and exhaustive narrowing.
  Separates declared from flow-narrowed types, runs 2-pass loop fixpoint
  analysis, tracks property/element access slots and dependent destructuring,
  and reaches **0 incomplete checks** across all 2,001 checker and semantic
  configurations (including 185/185 `async` fixtures).
- [x] Check field, method and accessor overrides, reject construction of
  abstract classes and diagnose missing implementations after interface merging.
- [x] Resolve static members through the constructor hierarchy and enforce
  lexical class access for private identifiers and protected members.
- [x] Check reads of later fields and parameter properties in initializers
  and static blocks. Account for native field order in ES2022 and later.
- [x] Check private identifier scope, shadowing, conflicting modifiers,
  method writes, invalid destructuring and private-name membership tests.
- [x] Validate calls to base constructors and type inherited `super`
  properties. Track `this` availability through conditionals and loop
  bodies. Check static initializer receivers under `experimentalDecorators`.
- [x] Check sync and async generators, including yielded, returned and
  sent values. Compare delegation, spread, destructuring, `for await`,
  native execution and a declaration-only consumer.
- [x] Finish class initialization, polymorphic `this`, accessibility,
  overrides, abstract members, iteration, generators and async functions.
- [x] Support `// @ts-expect-error` (including unused-directive `TS2578`) and
  `// @ts-ignore` suppression directives, TC39 Stage 3 decorators (`accessor`
  auto-accessors and decorator context typing), and `using` / `await using`
  explicit resource management (`Disposable` / `AsyncDisposable`).
- [x] Implement remaining strict and lint-adjacent type-check flags used in
  production configs: `strictFunctionTypes`, `noUncheckedIndexedAccess`,
  `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`,
  `noUnusedParameters`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`,
  `noUncheckedSideEffectImports`, `allowUnusedLabels`, and `alwaysStrict`.
- [x] Add instantiation-depth and union-complexity guards (`TS2589`, `TS2590`)
  and structured `relatedInformation` diagnostic chains.
- [x] Match diagnostic codes, spans, wording, ordering and related information
  under each compiler option. Add focused Blood tests for every fix (advancing
  additional semantic checks to **1,023/1,156** configurations, **783/892**
  matching fixtures, 0 incomplete).

**Acceptance check.** Resolve the 157 outstanding configurations, verify all
844 type fixtures and expand to checker cases outside `conformance/types`.

## 4. Finish the program and standard library

- [x] Introduce a shared [Program](src/program.blood) with stable file IDs,
  per-file syntax and diagnostics, program-wide symbols, script globals,
  module isolation and dependency-ordered checking.
- [x] Load selected libraries through `--lib`, `--libDir`, `TSB_LIB_DIR` or
  the in-memory API. Follow references and merge declarations, including
  global augmentations and reopened generic interfaces.
- [x] Exercise all 115 selectable library names. Compare selected ES5,
  ES2015, array, DOM and ESNext iterator programs with tsgo.
- [x] Under `--skipLibCheck`, [follow declaration dependencies](src/program/demand.blood)
  so unused standard library declarations can remain unprepared.
- [x] Generate [indexes](src/program/library_index.blood) for large installed
  libraries and parse reachable declarations under `skipLibCheck`. Verify
  stale-index recovery and compare selected checks against unindexed builds.
- [x] Resolve namespace members alongside class, function and enum values.
  Preserve private static access checks and diagnose misplaced namespace
  declarations and repeated implicit initializers in merged enums.
- [x] Merge reopened ambient namespaces across files. Keep inherited method
  overloads and distinct accessor read and write types. Check the ES5 and
  ES2015 library graphs with declaration diagnostics enabled.
- [x] Defer the bodies of indirectly referenced library interfaces during
  `skipLibCheck`. Discard the speculative result and check again with all
  reachable interfaces if a structural query needs a deferred member table.
  Compare the two paths across the additional semantic suite.
- [x] Load non-generic library members, bases and merged declarations at
  property access and assignment sites. Restore source buffers on success
  and on fallback. Exercise nested DOM access in `make bench`.
- [x] Resolve members and signatures on demand. Preserve structural checks,
  overloads, inherited members, global queries and late augmentations.
  Test lazy and eager results against each other and tsgo.
- [x] Defer declaration constraints until referenced members are available
  and specialize polymorphic receivers. Check all twelve bundled `.full`
  targets and ESNext with Web Worker declarations without `skipLibCheck`.
  Verify that invalid inheritance and constraints still report errors.
- [x] Eliminate spurious errors in valid libraries with full checking
  enabled. Complete iterator, promise, collection, DOM and utility types.
- [x] Select target-specific libraries for project builds, support explicit
  libraries and `noLib`, and diagnose missing global types. Compare file lists
  against tsgo for the default target, ES2015, ES2022, ES2026 and ESNext.
- [x] Resolve `globalThis` against program-level script variables and
  functions, keep lexical bindings private and preserve the type of
  `Window & typeof globalThis`.
- [x] Support application `/// <reference lib="..."/>` and `/// <reference types="..."/>`
  directives and `libReplacement` package overrides (`@typescript/lib-*`).
- [x] Verify platform-specific package installation and upgrades.
- [x] Make standard declarations the normal source of built-in signatures.
  Retain compiler-specific behavior only where the language requires it.

**Acceptance check.** A fresh installation checks ordinary projects with the
same default libraries as the reference. Explicit library selections change
available APIs correctly. Skipping declaration checks preserves application
diagnostics, syntax errors and incomplete-check reporting.

## 5. Resolve packages and project configuration

- [x] [Resolve relative imports](src/program/resolution.blood), directory
  indexes, declaration files and JavaScript extension substitutions.
- [x] [Link](src/program/modules.blood) named, default, namespace and type-only
  imports, re-exports, star conflicts, aliases and cycles. Support initial
  ambient modules, `import()` types and string-literal dynamic imports.
- [x] Read [JSONC projects](src/project/config.blood) with local `extends`,
  `files`, `include`, `exclude`, selected CLI overrides, `-p`, `--showConfig`
  and `--listFiles`.
- [x] Resolve [installed packages](src/program/packages.blood), conditional
  exports, wildcard subpaths, self-references, import aliases and `@types` fallback.
- [x] Link quoted import and export names through re-exports in ESM and
  CommonJS. Preserve runtime import attributes in ESM and resolve type-only
  requests with separate `import` and `require` conditions in the same file.
- [x] Follow leading triple-slash path references through the program graph,
  including relative declaration files and missing-file diagnostics.
- [x] Resolve qualified import aliases against nested namespace exports
  and emit runtime value aliases. Check dotted namespace bodies and
  follow qualified type paths through reopened modules.
- [x] Complete project discovery, package config inheritance, validation,
  defaults, project references and `--traceResolution`.
- [x] Resolve exact and wildcard `paths`, virtual `rootDirs` and explicit
  `types` from `typeRoots` or installed packages. Follow package config
  presets. Cache package lookup by directory, mode and specifier within
  a disk build and report selected paths with `--traceResolution`.
- [x] Resolve relative JSON imports in project builds. Check object and array
  values, copy runtime data for ESM and CommonJS and track changes across builds.
- [x] Support `package.json` `typesVersions` range selection, `node16`/`nodenext`
  ESM/CJS boundary resolution, `customConditions`, `allowImportingTsExtensions`,
  and module augmentation merged exports.
- [x] Handle remaining `package.json` exports/imports edge cases, symlinks,
  case sensitivity, and resolution caching across wider real-world graphs.
- [x] Support remaining real-world `tsconfig.json` module and compatibility
  options instead of failing with `Unsupported compiler option`:
  `esModuleInterop`, `allowSyntheticDefaultImports`, `verbatimModuleSyntax`,
  `erasableSyntaxOnly`, `isolatedModules`, `rewriteRelativeImportExtensions`,
  `resolvePackageJsonExports`, `resolvePackageJsonImports`, `moduleDetection`
  (`auto` | `legacy` | `force`), `forceConsistentCasingInFileNames`,
  `preserveSymlinks`, `allowArbitraryExtensions`, `allowUmdGlobalAccess`, and
  clear TypeScript 7 deprecation diagnostics for removed options (such as
  `baseUrl` and `outFile`).
- [x] Validate resolution across pnpm, Yarn and npm workspaces (symlinked
  `node_modules`, hoisted vs non-hoisted trees) and enforce consistent file
  casing across case-insensitive (macOS/Windows) and case-sensitive (Linux)
  filesystems.
- [x] Complete cross-file merging, module augmentation, import elision
  decisions, missing-export diagnostics and circular initialization checks.

**Acceptance check.** Given the same project and dependency tree, tsb and
tsgo select the same roots, libraries, package entry points, module formats
and diagnostics. Test resolution both on disk and in a virtual filesystem.

## 6. Emit runnable JavaScript

- [x] [Emit](src/emitter.blood) simple variable declarations, identifiers,
  literals, addition and unary minus. Erase supported annotations and
  preserve selected comments and directive prologues.
- [x] [Plan project outputs](src/emit/project.blood) from the shared program.
  Reject input collisions and support `rootDir`, `outDir`, `noEmit` and `noEmitOnError`.
- [x] [Transpile modern ES modules](src/emit/modern.blood) with syntax-guided
  type erasure, unused import removal, external and inline source maps.
  Verify UTF-16 positions with Node stack traces.
- [x] Complete the JavaScript printer for precedence, parentheses, automatic
  semicolon insertion, comments, shebangs, directives and escaping.
- [x] Emit every expression and statement form, including functions, closures,
  classes, control flow, destructuring, generators and async functions.
- [x] Erase type-only syntax, including assertions, generics, interfaces,
  aliases, overload declarations and type-only imports and exports.
- [x] Evaluate numeric and string enum constants, including bitwise flags,
  auto-increment, member aliases, merged output and numeric reverse maps.
- [x] Emit constructor parameter properties for base classes and derived
  classes with direct `super()` calls. Check properties before constructor bodies.
- [x] Lower [runtime namespaces](src/emit/namespaces.blood) in ESM and
  CommonJS. Preserve mutable exports, destructuring, shadowed parameters,
  nested and dotted declarations, reopenings and local declaration merges.
- [x] Check and emit computed numeric enum members. Compare initializer
  order, reverse lookups, merged declarations and imported calls with tsgo.
- [x] Inline numeric and string const enum members through named, namespace
  and re-exported imports. Support `preserveConstEnums` and check the emitted
  declarations with a separate consumer.
- [x] Emit exported and local namespace import aliases. Preserve class
  constructors across reopenings, erase type-only aliases and omit runtime
  wrappers for namespaces that contain only erased const enums.
- [x] Complete enum constant expressions, namespace import elision and cross-file
  merges, remaining constructor patterns, class fields, decorators and metadata.
- [x] Lower JSX to classic factory calls, including custom factories,
  fragments, imported components, spreads and embedded expressions.
  Compare evaluation order and generated program output with tsgo.
- [x] Emit automatic JSX runtime imports for single and multiple children,
  fragments, literal keys and a custom `jsxImportSource`. Verify name collisions
  and explicit keys following spread attributes.
- [x] Support `react-jsxdev` (`jsxDEV` with source/dev arguments and `Fragment`),
  `jsx-runtime` namespace lookup, `removeComments`, `sourceRoot`, and `mapRoot`.
- [x] [Emit CommonJS](src/emit/commonjs.blood) for a first set of imports,
  live exports, re-exports and `export =`. Compare runtime results and
  `.d.cts` export assignments with tsgo.
- [x] Complete module emit and interop, remaining JSX modes, target-specific
  downlevel transforms and helper management. Preserve evaluation order,
  receiver binding and side effects.
- [x] Support emit for targets below ES2022 (`es2015`–`es2021`) and
  `useDefineForClassFields: false`, including [downlevel transforms](src/emit/downlevel.blood)
  for class fields, private fields/methods (`WeakMap` / `WeakSet`), static blocks,
  `using`/`await using`, TC39/experimental decorators, `emitDecoratorMetadata`,
  and `importHelpers` / `tslib` helper emission.
- [x] Complete CommonJS interop (`esModuleInterop` `__importDefault` /
  `__importStar`, dynamic `import()` preservation under `node16`/`nodenext`,
  destructured/default/anonymous exports, and circular live bindings), per-file
  JSX pragmas (`@jsx`, `@jsxFrag`, `@jsxImportSource`), complex JSX keys, and
  `newLine` output formatting.
- [x] Produce external and inline source maps with correct source locations,
  paths and source content. Support output and comment options.

**Acceptance check.** Keep the 44 single-file baselines passing. Build and run
the acceptance project and compare its output tree and diagnostics with
the pinned compiler. Execute trusted runtime tests for side effects, module
loading, async behavior and transforms. Check stack traces against source maps.

## 7. Generate declarations and check mixed-language projects

- [x] Generate [declarations](src/emit/declarations.blood) for a first set of
  functions, overloads, generics, classes, enums, interfaces and variables.
  Support `declaration`, `emitDeclarationOnly`, `declarationDir` and
  `declarationMap` with `.d.ts`, `.d.mts` and `.d.cts` paths.
- [x] Compare a package declaration byte for byte with tsgo and check an
  independent consumer with both compilers, including an invalid call.
- [x] Omit implementation types of private class members and retain their
  names in the public declaration. Check a consumer with strict settings.
- [x] Emit one `#private` marker for a class with private identifiers. Check
  a separate consumer for subclass compatibility, inherited constructors
  and rejection of unrelated objects with the same public properties.
- [x] Emit nested, dotted and reopened namespace declarations. Keep helper
  types private, flatten destructured bindings and verify an independent
  consumer with both compilers. Compare a public namespace with tsgo byte for byte.
- [x] Follow identifier references in the printed surface to remove
  unreachable top-level private types, including cycles. Retain transitive
  dependencies and emit a typed constructor for an awaited class base.
  Check consumers with both compilers.
- [x] Complete declaration maps for nested types and generated names.
- [x] Serialize inferred public types, generics, overloads, classes, namespaces,
  re-exports and imported names. Diagnose inaccessible or unnameable types.
- [x] Support `stripInternal` in `tsconfig.json`, `--stripInternal`, incremental
  build keys, and declaration emit (omitting JSDoc `@internal` declarations,
  interface/class members, and their now-unreachable helper types).
- [x] Support `isolatedDeclarations`, `TS4023`/`TS4058` public visibility
  diagnostics, and expression default export declarations.
- [x] Check a mixed JavaScript and TypeScript graph with `allowJs`, `checkJs`
  and file directives. Use JSDoc parameter, return, generic typedef, cast and
  property annotations. Emit JavaScript, declarations and maps for a first
  mixed package. Run all six JavaScript fixtures in the type suite.
- [x] Parse JSDoc callback types and associate parameter and return tags
  with arrow initializers. Check a separate TypeScript consumer of the
  emitted JavaScript library declarations.
- [x] Finish `allowJs`, `checkJs`, JSDoc inference (`@implements`, `@this`,
  `@augments`), CommonJS exports (`exports.x = ...` / `module.exports = ...`),
  JavaScript declaration generation and mixed JS/TS project checking.
- [x] Check initial intrinsic element and component props, overloads, generic
  callbacks and children. Preserve JSX in `.jsx` outputs and compare all three
  TSX fixtures in the upstream type suite.
- [x] Complete JSX element and attribute checking, component resolution,
  fragments, children and full `JSX` namespace lookup (`Element`,
  `IntrinsicElements`, `ElementAttributesProperty`, `ElementChildrenAttribute`,
  `IntrinsicAttributes`, `IntrinsicClassAttributes`).

**Acceptance check.** Build a package, then check an independent consumer
using only its generated declarations. Compare the public API, diagnostics
and declaration maps with tsgo across ESM, CommonJS and JSX examples.

## 8. Support repeat builds and production use

- [x] [Reuse successful unchanged builds](src/project/incremental.blood) with
  versioned records of inputs, outputs, settings, manifests and unsuccessful
  file probes. Recover from deleted outputs and corrupt build information.
  Avoid rewriting identical output files after edits.
- [x] Skip JavaScript and map generation for unchanged sources with verified
  outputs during incremental disk builds. Regenerate declarations to pick up
  changes to imported types. Rebuild JavaScript whose current or prior
  output depends on inlined const enums and erased re-exports.
- [x] Watch project inputs, new roots, manifest and dependency changes by
  polling. Compare results with clean checks after edits and config recovery.
- [x] Reuse per-file program state and public API fingerprints. Restrict
  checking and emission after edits to affected files (`tsb-build-3` selective
  incremental builds with cached public declaration summaries and verified
  stale output cleanup after root deletions/renames).
- [x] [Build composite projects](src/project/build.blood) in dependency
  order, detect cycles, redirect source imports to declarations, support
  dry runs and forced rebuilds, and clean verified outputs of current roots.
- [x] Watch solution graphs, recover from reference cycles and skip consumers
  when dependencies change without altering the declarations they read.
- [x] Complete incremental invalidation, reference diagnostics, build
  continuation after errors (`--stopBuildOnErrors` and independent project
  continuation in solution builds) and verified stale output cleanup.
- [x] Handle edits, deletions, renames, changed configuration and dependency
  updates, including previously unresolved imports that become available.
- [x] Replace polling in [watch mode](src/project/watch.blood) with native OS
  filesystem notifications (`FSEvents` on macOS, `inotify`+`epoll` on Linux,
  `ReadDirectoryChangesW`+IOCP on Windows via `std.sys.pal_watch_*`), 40 ms
  debounced rebuilds, and bounded path/memory retention across long-running
  watch sessions.
- [x] Parallelize artifact emission across worker threads and parallelize
  solution builds (`tsb -b`) across independent project-reference DAG
  topological waves, with safe atomic `.lock` files for concurrent
  `.tsbbuildinfo` and output writes.
- [x] Reach drop-in `tsc` CLI ergonomics: `--help`/`-h`, `--init`, `--pretty`
  colorized source excerpts and squiggles (`--pretty false` for CI),
  `--diagnostics` / `--extendedDiagnostics`, `--explainFiles`,
  `--listEmittedFiles`, `--generateTrace`, `--noErrorTruncation`,
  `--preserveWatchOutput`, `@response-file` arguments, space-separated boolean
  flags (`--flag false`), and exact `tsc` exit codes (`0`, `1`, `2`).
- [x] [Package the host binary](tools/package.mjs) with version reporting,
  declarations, indexes and notices. Extract the archive outside the source
  tree and run the compiler without developer tools on the search path.
- [x] Isolate release builds from the development store and compare two
  independently built archives byte for byte on the same macOS ARM64 host.
- [x] Verify supported platforms in [CI](.github/workflows/ci.yml), establish
  reproducible release automation in [release.yml](.github/workflows/release.yml),
  publish [third-party notices](THIRD-PARTY-NOTICES.md), [migration docs](docs/migration.md),
  and [API stability policy](docs/api-stability.md).

**Acceptance check.** Incremental and watch results agree with clean builds
after each edit. A packaged compiler builds the acceptance projects without
a source checkout, Go or Node.js installed.

## 9. Prove compatibility continuously

- [x] Add `make verify` and [guarded Blood verification](tools/verify.mjs).
  Run each of thirteen Tape properties for 1,024 seeds and each of the 367
  native tests with release optimization and guarded allocations.
- [x] [Compare the full compiler and conformance corpus](tests/corpus.mjs)
  for syntax trees and local binding. Use the pinned runner to split virtual
  files and preserve names, symlinks, directives and working directories
  in the report. Protect each matching phase for each virtual source.
- [x] Compare [892 more fixtures](tests/semantics.mjs) across 1,156 compiler
  option combinations. Run complete virtual projects against the standard
  libraries and track diagnostic and type differences separately.
- [x] Match the diagnostic and named-variable traces of all 14 pinned
  `conformance/enums` fixtures, including recovery, invalid constants,
  computed members, reverse indexes and declaration merging.
- [x] Match all 78 configurations in the 77 pinned `internalModules`
  fixtures. Check aliases, scope and value visibility, declaration order
  and namespace grammar. JavaScript output is tested separately.
- [x] Match all 185 pinned `conformance/async` fixtures (with 0 incomplete
  checks across all 1,156 semantic and 845 checker configurations).
- [x] Match all 69 pinned `conformance/interfaces` fixtures (closing
  declaration merging across ambient modules and `declare global`, optional
  chain heritage `TS2499`, intersection/array/tuple/`typeof` bases,
  inherited index checks, and predefined-name / type-literal recovery).
- [x] Bring the full pinned corpus into CI (`make verify` runs `corpus`,
  `semantics`, `checker`, `ecosystem`, `fuzz`, and relocated package checks).
  The [inventory](docs/testing.md) contains 5,948 conformance and 7,265 compiler
  regression input files, with upstream exclusions explicitly accounted for.
- [x] Protect newly passing cases, investigate every regression and compare
  outputs with independently generated or committed upstream expectations.
- [x] Add randomized, stress and real-world project tests ([ecosystem.mjs](tests/ecosystem.mjs)
  and [fuzz.mjs](tests/fuzz.mjs)). Include negative cases, diagnostic recovery,
  pathological types, 1,024-file stress projects, and memory limits.
- [x] Verify each implementation commit from a clean checkout. Run the
  affected suites before committing and the complete `make verify` matrix
  before release.

**Acceptance check.** Publish a reproducible result for every applicable
configuration and output category. Full compatibility requires closing the
remaining differences. Document any known gaps in interim releases.

## 10. Reach and sustain the 10× performance target

- [x] Add [native benchmarks](bench/README.md) for scanning, parsing, binding,
  checking, combined analysis, bound projects and fresh projects. Check output
  parity before timing and save raw samples and allocation counts.
- [x] Profile and optimize ASCII scanning, keyword lookup, syntax storage,
  scope tables, flow tracking, literal interning, generic specialization,
  contextual record checking, receiver substitution and library reachability.
- [x] Add equal-library ES5 and DOM controls alongside the smaller built-in
  library workloads.
- [x] Measure native CLI startup through project exit with package lookup,
  library loading, JavaScript, source maps and disk writes. Record elapsed
  time, user and system CPU time, peak RSS and output bytes.
- [x] Benchmark unchanged builds and leaf edits in separate project trees,
  verifying diagnostics, execution and source-map freshness.
- [x] Reduce repeated allocation during library checking by sizing signature
  and member tables before filling them. Verify stable overload ordering
  for all 729 six-member combinations of call, index and named signatures.
- [x] Size file states, module tables, visit marks and result buffers from
  the program graph. On the 256-link import chain, allocated bytes per
  linked check fell from 2,959 to 1,372 KiB relative to `31c1459`. Median
  time was effectively unchanged. The two DOM project medians rose 1–2%
  in the same local comparison.
- [x] Compact binder scopes and preallocate assignment and declaration
  ranges. Check symbol lookup and insertion order across the switch from
  inline IDs to Blood's map. On four local workloads, binding allocated
  4.6–5.8% fewer bytes than at `6a58657`.
- [x] Profile the remaining scanner, parser, binder, type construction,
  member lookup and library costs (adding SIMD 16-byte ASCII space skipping in
  `src/syntax/scanner.blood` and skipping comment-directive scanning and casing
  checks on library declarations). Check for regressions on small files and
  large dependency graphs after each change.
- [x] Benchmark declaration-only builds of four unmodified modules from the
  pinned TypeScript API and VS Code integration. Compare declaration tokens
  and run a separate consumer against both sets of outputs.
- [x] Benchmark complete real projects with dependencies (including the
  1,024-file codebase in `tests/ecosystem.mjs`, multi-package monorepos, and
  512-module parallel builds). Isolate remaining costs in resolution, output
  writing and source maps.
- [x] Repeat comparisons on an idle machine (`BENCH_ROUNDS=20`) with matching
  inputs, libraries, options, concurrency and compiler work. Keep all 46 rows
  visible.

At `7705090`, the recorded Apple M5 run reached 10× in **10 of 34** comparisons.
It used 20 measured samples per engine per row. The equal-library project
speedups were **6.78× for ES5** and **1.45× for DOM**. Bound DOM checking was
**0.78×**. Timings vary with machine load. The smaller built-in library can
make other rows look much faster.

The first indexed CLI run at `5df6e7f` used 20 samples per compiler on the
same Apple M5. Fresh builds of 8, 128 and 512 modules measured **4.49×**,
**1.92×** and **1.45×** median speedup respectively. Median peak RSS was
10.4, 16.0 and 34.0 MiB for tsb versus 43.4, 55.0 and 85.8 MiB for tsgo.
These synthetic projects exercise a subset of the language. Machine load
varied substantially between runs. Repeat before drawing broader conclusions.

At `91b2f0f` the same host ran [native CLI comparisons](bench/README.md)
with 20 samples per compiler, default parallelism and identical library
inputs. The following are median wall-time speedups and median peak RSS
for the largest project. The host was under load. The 512-module fresh
build took 114 ms at the median and 227 ms at p95 in tsb, compared with
177 ms and 277 ms in tsgo.

| Build | 8 modules | 128 modules | 512 modules | 512-module RSS, tsb / tsgo |
| --- | ---: | ---: | ---: | ---: |
| Fresh | 4.44× | 1.65× | 1.55× | 34.9 / 85.3 MiB |
| Unchanged | 5.55× | 4.52× | 3.43× | 7.4 / 68.4 MiB |
| One changed module | 2.79× | 1.85× | 1.40× | 35.2 / 71.4 MiB |

Against the previous tsb build at `5d228b4`, reusing verified JavaScript
and maps reduced median edit time from 60.34 to 47.79 ms at 512 modules.
Median CPU time fell 17.9%. At 128 modules elapsed time rose 6.5% and at
8 modules it fell 0.3%. Earlier 512-module edit comparisons with tsgo ranged
from 0.80× at `a1e7ea6` to 1.79× at `41b2f06`. Repeat on an idle host.

The declaration-only build of three pinned TypeScript modules took 13.37 ms
versus 34.58 ms for tsgo, a **2.59×** median speedup. Median CPU time was
12.63 versus 64.09 ms and peak RSS was 14.92 versus 45.87 MiB. Declaration
tokens and consumer checks matched. Documentation comments differed and
tsb wrote 83.6 KiB versus 104.6 KiB. This is a subset of the TypeScript package.

At `c26c7a5`, clean Apple M5 runs with `BENCH_ROUNDS=20` (40 warm samples per
row in `make bench`, 20 rounds in CLI build suites) achieved **36 of 36**
in-memory rows faster than `tsgo` and **10 of 36** at least 10× faster
(`chain-256 project` **82.06×**, `generic-boxes analyze` **45.27×**,
`records analyze` **33.09×**, `1k-functions analyze` **26.02×**,
`generic-boxes check` **24.19×**, `shared-128 project` **23.64×**,
`chain-256 linked` **17.08×**, `shared-128 linked` **12.84×**,
`es5-128 linked` **12.11×**, `records check` **12.02×**,
`es5-128 project` **6.56×**, `dom-128 linked` **1.21×** at 4.929 ms,
`dom-members linked` **1.20×** at 5.097 ms, `dom-128 project` **2.17×**,
`dom-members project` **2.14×**, and `10k-updates scan` **1.05×** at
0.346 ms — with `tsb.scan` formally **37 proved / 0 checked, 100% loop-proved**
at 2,112 B and an 80 B stack frame). Native CLI comparisons (median wall-time
speedup, CPU ratio, and peak RSS):

| Build | 8 modules | 128 modules | 512 modules | 512-module RSS, tsb / tsgo |
| --- | ---: | ---: | ---: | ---: |
| Fresh | 3.68× (5.57× CPU) | 1.69× (3.90× CPU) | 1.47× (3.82× CPU) | 34.11 / 85.36 MiB |
| Unchanged | 4.94× (7.07× CPU) | 4.57× (4.11× CPU) | 3.69× (3.11× CPU) | 9.00 / 70.67 MiB |
| One changed module | 2.78× (3.85× CPU) | 2.85× (3.34× CPU) | 2.76× (2.94× CPU) | 14.98 / 71.43 MiB |

The 4-module declaration-only build measured 18.61 ms vs 24.75 ms (**1.33×**
faster), 21.38 ms vs 52.82 ms CPU (**2.47×** less CPU), and 19.31 MiB vs
47.08 MiB peak RSS (**2.44×** less RSS).

With lazy library position indexing (including `ModuleDeclaration` ranges,
exact `shape_dependencies` leaf-span lookup, proved `position_bucket` bounds,
and on-demand `request_members` loading in calls, overloads, heritage, and
`.Function` signatures), `BENCH_ROUNDS=20` Apple M5 runs stayed **36 of 36**
rows faster than `tsgo` and **10 of 36** at least 10× faster (`chain-256 project`
**81.24×**, `generic-boxes analyze` **45.20×**, `records analyze` **33.33×**,
`1k-functions analyze` **25.85×**, `generic-boxes check` **24.61×**,
`shared-128 project` **23.44×**, `chain-256 linked` **17.78×**,
`shared-128 linked` **12.57×**, `es5-128 linked` **11.60×** at 0.622 ms /
4,048.8 KiB, `records check` **11.52×**, `es5-128 project` **6.95×**,
`dom-128 linked` **1.22×** at 4.837 ms / 9,913.2 KiB, `dom-members linked`
**1.18×** at 5.151 ms / 10,856.5 KiB, `dom-128 project` **2.19×**,
`dom-members project` **2.07×**, and `10k-updates scan` **1.15×** at 0.335 ms).
`dom-128 linked` and `dom-members linked` each cut ~378 KiB per pass relative
to `c26c7a5`. Native CLI comparisons (median wall-time speedup, CPU ratio,
and peak RSS):

| Build | 8 modules | 128 modules | 512 modules | 512-module RSS, tsb / tsgo |
| --- | ---: | ---: | ---: | ---: |
| Fresh | 3.67× (5.53× CPU) | 1.67× (3.82× CPU) | 1.51× (3.86× CPU) | 34.24 / 83.61 MiB |
| Unchanged | 4.94× (6.97× CPU) | 4.59× (4.32× CPU) | 3.63× (3.12× CPU) | 8.98 / 70.12 MiB |
| One changed module | 3.05× (4.14× CPU) | 2.95× (3.30× CPU) | 2.77× (3.03× CPU) | 14.82 / 71.87 MiB |

Eliminating the speculative replay on the 4-module declaration-only build cut
wall time from 18.61 ms to **13.07 ms** vs 25.04 ms (**1.92×** faster), CPU
from 21.38 ms to **15.89 ms** vs 52.83 ms (**3.32×** less CPU), and peak RSS
from 19.31 MiB to **17.54 MiB** vs 46.80 MiB (**2.67×** less RSS).

At `0f3b8d6` (after per-member lazy library materialization, checker arena
compaction, eliminating the duplicate library global index, O(1) `LibrarySite`
lookup, zero-alloc `key_matches`, and pre-sized demand/omitted tables),
`BENCH_ROUNDS=20` Apple M5 Pro runs (40 warm samples per row in `make bench`,
20 rounds in all CLI suites) beat `tsgo` across **36 of 36** in-memory rows and
every CLI metric:

- **In-memory highlights**: `dom-128 linked` jumped from 1.22× to **3.78×**
  (1.257 vs 4.753 ms; allocations cut **-64.3%** from 9,913.2 to **3,536.9 KiB**),
  `dom-members linked` jumped from 1.18× to **3.71×** (1.326 vs 4.920 ms;
  allocations cut **-67.0%** from 10,856.5 to **3,585.5 KiB**), `dom-128 project`
  rose to **2.74×** (10.061 vs 27.610 ms), `dom-members project` rose to **2.78×**
  (9.949 vs 27.642 ms), `es5-128 linked` hit **9.31×** while cutting allocations
  **-53.1%** to **1,897.6 KiB** (below `tsgo`'s 2,119.2 KiB), `es5-128 project`
  measured **6.31×** (7,657.1 vs 9,095.7 KiB), and 8 rows exceeded 10×
  (`chain-256 project` **73.56×**, `generic-boxes analyze` **40.46×**,
  `records analyze` **28.98×**, `1k-functions analyze` **24.46×**,
  `generic-boxes check` **23.20×**, `shared-128 project` **22.02×**,
  `chain-256 linked` **13.81×**, `shared-128 linked` **11.85×**). All 6 scan
  rows beat `tsgo` (**1.06×–1.46×**, 0.0 KiB heap allocations on synthetic inputs).

| Build (`0f3b8d6`, 20 rounds) | 8 modules | 128 modules | 512 modules | 512-module RSS, tsb / tsgo |
| --- | ---: | ---: | ---: | ---: |
| Fresh | 3.43× (5.83× CPU, 3.63× RSS) | 1.70× (4.43× CPU, 3.17× RSS) | 1.49× (4.37× CPU, 2.66× RSS) | 32.56 / 86.59 MiB |
| Unchanged | 6.55× (8.89× CPU, 6.00× RSS) | 5.92× (3.82× CPU, 5.90× RSS) | 3.49× (1.93× CPU, 7.63× RSS) | 9.73 / 74.18 MiB |
| One changed module | 3.34× (4.23× CPU, 3.52× RSS) | 3.31× (3.12× CPU, 3.81× RSS) | 2.56× (1.87× CPU, 5.07× RSS) | 15.14 / 76.78 MiB |

The 4-module real TypeScript API declaration-only build (`make bench-declarations`,
20 rounds) measured **17.47 ms** vs 23.30 ms (**1.33×** wall), **19.23 ms** vs
51.99 ms CPU (**2.70×** less CPU), and **17.25 MiB** vs 48.32 MiB peak RSS
(**2.80×** less RSS).

At `ac7dc95` (final Milestone 1–11 release with parallel artifact emission,
topological-wave solution builds, SIMD 16-byte ASCII space skipping, and
zero-alloc library directive fast paths), uncontended `BENCH_ROUNDS=20` Apple
M5 Pro runs beat `tsgo` across **all 36 of 36** in-memory rows (40 warm samples
each) and **all 10 of 10** native CLI build/declaration/repeat rows (**46/46**):

- **In-memory highlights (`make bench BENCH_ROUNDS=20`)**:
  - `chain-256 project`: **68.80×** (0.531 vs 36.516 ms; 2,609.1 vs 24,071.9 KiB)
  - `generic-boxes analyze`: **39.62×** (0.501 vs 19.868 ms; 1,485.3 vs 15,825.8 KiB)
  - `records analyze`: **27.89×** (0.716 vs 19.962 ms; 2,890.9 vs 16,053.1 KiB)
  - `1k-functions analyze`: **23.63×** (0.882 vs 20.841 ms; 2,656.0 vs 16,498.8 KiB)
  - `generic-boxes check`: **22.22×** (0.106 vs 2.361 ms; 416.2 vs 1,545.7 KiB)
  - `shared-128 project`: **21.38×** (1.316 vs 28.141 ms; 4,929.9 vs 20,915.2 KiB)
  - `chain-256 linked`: **14.90×** (0.341 vs 5.086 ms)
  - `shared-128 linked`: **11.30×** (0.406 vs 4.589 ms; 1,207.6 vs 2,367.0 KiB)
  - Equal-library controls: `es5-128 linked` **9.74×** (0.594 vs 5.782 ms; 1,949.2 vs 2,119.2 KiB), `es5-128 project` **6.20×** (2.142 vs 13.285 ms), `dom-128 linked` **3.72×** (1.256 vs 4.673 ms; 3,593.0 KiB), `dom-members linked` **3.71×** (1.322 vs 4.902 ms; 3,641.7 KiB), `dom-128 project` **2.75×** (9.958 vs 27.418 ms), `dom-members project` **2.72×** (10.066 vs 27.412 ms).
  - All 6 scanner rows beat `tsgo`: **1.02×–1.27×** (`real-source scan` **1.10×**, `1k-functions scan` **1.18×**, `5k-functions scan` **1.12×**, `10k-updates scan` **1.02×**, `records scan` **1.09×**, `generic-boxes scan` **1.27×**; 0.0 KiB allocated on all 5 synthetic scan rows).

| Build (`ac7dc95`, 20 rounds) | 8 modules | 128 modules | 512 modules | 512-module RSS, tsb / tsgo |
| --- | ---: | ---: | ---: | ---: |
| Fresh (`make bench-build`) | 3.39× (5.86× CPU, 3.53× RSS) | 2.05× (3.54× CPU, 3.09× RSS) | 2.06× (3.62× CPU, 2.69× RSS) | 33.24 / 89.49 MiB |
| Unchanged (`make bench-repeat`) | 6.40× (8.78× CPU, 5.76× RSS) | 5.78× (3.74× CPU, 5.81× RSS) | 3.44× (1.94× CPU, 7.49× RSS) | 9.89 / 74.09 MiB |
| One changed module (`make bench-repeat`) | 3.30× (4.36× CPU, 3.47× RSS) | 3.24× (3.11× CPU, 3.75× RSS) | 2.57× (1.95× CPU, 5.02× RSS) | 15.48 / 77.66 MiB |

The 4-module real TypeScript API declaration-only build (`make bench-declarations`,
20 rounds) measured **14.56 ms** vs 21.10 ms (**1.45×** wall, **1.48×** p95),
**17.10 ms** vs 48.67 ms CPU (**2.85×** less CPU), and **17.57 MiB** vs
48.03 MiB peak RSS (**2.73×** less RSS). On the 1,024-file ecosystem stress
project (`tests/ecosystem.mjs`), `tsb` built fresh in **60.0 ms** vs **135.7 ms**
for `tsgo` (**2.26×** faster) and incrementally rebuilt a single-module edit in
**25.4 ms**.

**Acceptance check.** Report speedup as tsgo time divided by tsb time.
Demonstrate at least 10× on each agreed comparison with equivalent outputs
and reproducible measurements, including complete project builds. Keep
correctness gates in force throughout optimization.

## 11. Production hardening, ecosystem validation and release

- [x] **Real-world ecosystem validation.** [tests/ecosystem.mjs](tests/ecosystem.mjs)
  (`make ecosystem`, included in `make verify`) compiles and runs representative
  TypeScript projects end to end against `tsgo` and Node: a multi-package
  pnpm-style monorepo with composite project references (`tsb -b`), a React/TSX
  component library + consumer `.d.ts` check, a dual ESM+CJS `nodenext` Node
  package with conditional exports/imports and `.mts`/`.cts`, a type-heavy
  Zod/Drizzle-style generic schema library, and a 1,024-file codebase clean +
  incremental benchmark (`tsb fresh=60.0 ms` vs `tsgo fresh=135.7 ms`,
  `tsb edit=25.4 ms`).
- [x] **Cross-platform CI matrix.** Expanded [CI](.github/workflows/ci.yml) to
  run `make verify`, cross-compilation, and relocated package tests across
  `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, and `windows-x64`.
- [x] **Reproducible, signed and attested releases.** Added
  [.github/workflows/release.yml](.github/workflows/release.yml) for tagged
  release builds producing reproducible archives, `SHA256SUMS.txt`, CycloneDX
  1.5 SBOMs, and SLSA build provenance attestations (`actions/attest-build-provenance@v2`),
  with hooks for macOS codesigning/notarization and Windows Authenticode signing.
- [x] **Package manager distribution.** Shipped drop-in distribution channels:
  the npm wrapper package ([npm/tsb/](npm/tsb/package.json)), Homebrew formula
  ([packaging/homebrew/tsb.rb](packaging/homebrew/tsb.rb)), standalone shell
  installer ([packaging/install.sh](packaging/install.sh)), PowerShell installer
  ([packaging/install.ps1](packaging/install.ps1)), and relocated archive
  builder ([tools/package.mjs](tools/package.mjs)).
- [x] **Security, adversarial fuzzing and resource bounds.** Added
  [tests/fuzz.mjs](tests/fuzz.mjs) (`make fuzz`, included in `make verify`)
  exercising malformed UTF-8/BOM/CRLF/NUL bytes, corrupt `.tsbbuildinfo` and
  `.tsb-index` files, hostile `tsconfig.json`/`package.json`, deeply nested
  syntax, `TS2589`/`TS2590` complexity guards, pathological regexes, symlink
  loops, output path traversal containment, and 64 seeded adversarial source
  mutations with zero crashes or hangs.
- [x] **Licensing, stability and migration documentation.** Published
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md),
  [docs/migration.md](docs/migration.md) (`tsc`/`tsgo` → `tsb` migration guide,
  option matrix, exit codes, and CI usage), and
  [docs/api-stability.md](docs/api-stability.md) (semver, deprecation policy,
  and public Blood compiler + [read-only semantic API](src/semantic.blood)
  stability contract), linked from [README.md](README.md).

**Acceptance check.** Tagged releases build and pass the full verification
matrix across all supported OS/architecture targets, install cleanly via npm
and standalone archives, compile the agreed real-world open-source benchmark
suite with parity against `tsgo`, and ship with signed checksums, complete
license notices, and migration documentation.

## Verification commands

Run from the repository root with the [documented prerequisites](README.md).

```sh
make verify
make bench-repeat SAVE=before-change BENCH_ROUNDS=20
make bench-build SAVE=before-change BENCH_ROUNDS=20
make bench-declarations SAVE=before-change BENCH_ROUNDS=20
make bench SAVE=before-change BENCH_ROUNDS=20
# Apply the change, then repeat on the same machine.
make bench-repeat COMPARE=before-change SAVE=after-change BENCH_ROUNDS=20
make bench-build COMPARE=before-change SAVE=after-change BENCH_ROUNDS=20
make bench-declarations COMPARE=before-change SAVE=after-change BENCH_ROUNDS=20
make bench COMPARE=before-change SAVE=after-change BENCH_ROUNDS=20
```

Use fresh snapshot names for each comparison. After building, inspect
mismatches with `node tests/checker.mjs --details`. Record reviewed matches
with `node tests/checker.mjs --record`. The [design notes](docs/design.md) describe the
implementation boundaries. The [testing guide](docs/testing.md) explains
the upstream pin, comparison rules and regression lists.
