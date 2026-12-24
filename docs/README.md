# tsb Documentation

Documentation for `tsb`, a small, fast TypeScript compiler written in Blood
targeting Microsoft TypeScript 7.1.2 (`tsgo`) compatibility.

## Contents

1. [Getting Started](01_getting_started.md) — Installing `tsb`, setting up a project, everyday commands, and diagnosing issues.
2. [Configuring Projects & Modules](02_configuration.md) — Module resolution (`nodenext`, `bundler`), `extends` and `${configDir}`, `paths`, libraries, and JSDoc checking.
3. [Emitting JavaScript, JSX & Declarations](03_emitting.md) — Targets and downlevel transforms, JSX runtimes, `.d.ts` publishing, source maps, and atomic output writes.
4. [Projects, Monorepos & CI](04_projects.md) — Incremental caching, project references (`-b`), native watch mode, response files, and CI pipelines.
5. [Migrating from `tsc` and `tsgo`](05_migration.md) — Switching an existing codebase to `tsb`, TypeScript 7.0 changes, and intentional differences.
6. [How `tsb` Works](06_design.md) — A tour of the compiler pipeline, standard library indexing, and what makes `tsb` fast.
7. [Security & Safety](07_security.md) — Threat model, capability bounds, output containment, cache recovery, and resource limits.
8. [CLI & `tsconfig.json` Reference](08_reference.md) — Supported compiler options, CLI flags, exit codes, and environment variables.
9. [Blood API & Versioning](09_api_stability.md) — Semantic versioning policy and public Blood embedding APIs.
10. [Verification & Compatibility](10_testing.md) — Differential testing against TypeScript 7.1.2 and verification targets.

---

See also: [Project Overview](../README.md) · [Development Guide](../DEVELOPMENT.md) · [Benchmarks](../bench/README.md) · [Roadmap](../roadmap.md)
