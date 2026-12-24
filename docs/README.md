# tsb Documentation

Documentation for `tsb`, a native TypeScript compiler written in Blood
targeting Microsoft TypeScript 7.1.2 (`tsgo`) compatibility.

## Chapters

1. [Chapter 1: Getting Started](getting-started.md) — Installing `tsb`, setting up a project, everyday commands, and diagnosing issues.
2. [Chapter 2: Configuring Projects & Modules](configuration.md) — Module resolution (`nodenext`, `bundler`), `extends` and `${configDir}`, `paths`, libraries, and JSDoc checking.
3. [Chapter 3: Emitting JavaScript, JSX & Declarations](emitting.md) — Targets and downlevel transforms, JSX runtimes, `.d.ts` publishing, source maps, and atomic output writes.
4. [Chapter 4: Projects, Monorepos & CI](projects.md) — Incremental caching, project references (`-b`), native watch mode, response files, and CI pipelines.
5. [Chapter 5: Migrating from `tsc` and `tsgo`](migration.md) — Switching an existing codebase to `tsb`, TypeScript 7.0 changes, and intentional differences.
6. [Chapter 6: How `tsb` Works](design.md) — A tour of the compiler pipeline, standard library indexing, and what makes `tsb` fast.
7. [Chapter 7: Security & Safety](security.md) — Threat model, capability bounds, output containment, cache recovery, and resource limits.

## Appendices

- [Appendix A: CLI & `tsconfig.json` Reference](reference.md) — Supported compiler options, CLI flags, exit codes, and environment variables.
- [Appendix B: Blood API & Versioning](api-stability.md) — Semantic versioning policy and public Blood embedding APIs.
- [Appendix C: Verification & Compatibility](testing.md) — Differential testing against TypeScript 7.1.2 and verification targets.
