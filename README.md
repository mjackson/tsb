# tsb

`tsb` is a native TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [Microsoft TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
It compiles TypeScript projects to JavaScript, declaration files, and source
maps as a standalone native binary with no Node.js or Go runtime dependencies.

## Quick Start

Install a prebuilt archive on `darwin-arm64`, `linux-x64`, or `linux-arm64`:

```sh
sh packaging/install.sh
```

Or build from source with [Blood 0.0.22](https://github.com/anomalyco/blood/releases/tag/v0.0.22):

```sh
make build         # builds native ./tsb binary
make build-pgo     # builds PGO-optimized native ./tsb binary
make libraries     # extracts and indexes bundled TypeScript 7.1.2 libraries
```

Then compile or type-check a project:

```sh
tsb --init         # create a tsconfig.json
tsb --noEmit       # type-check the project
tsb                # emit JavaScript, declarations, and source maps
tsb -w             # watch for changes using native OS notifications
tsb -b             # build a project-reference monorepo in parallel
```

## Table of Contents

1. [Chapter 1: Getting Started](docs/getting-started.md) — Installing `tsb`, setting up a project, everyday commands, and diagnosing issues.
2. [Chapter 2: Configuring Projects & Modules](docs/configuration.md) — Module resolution (`nodenext`, `bundler`), `extends` and `${configDir}`, `paths`, libraries, and JSDoc checking.
3. [Chapter 3: Emitting JavaScript, JSX & Declarations](docs/emitting.md) — Targets and downlevel transforms, JSX runtimes, `.d.ts` publishing, source maps, and atomic output writes.
4. [Chapter 4: Projects, Monorepos & CI](docs/projects.md) — Incremental caching, project references (`-b`), native watch mode, response files, and CI pipelines.
5. [Chapter 5: Migrating from `tsc` and `tsgo`](docs/migration.md) — Switching an existing codebase to `tsb`, TypeScript 7.0 changes, and intentional differences.
6. [Chapter 6: How `tsb` Works](docs/design.md) — A tour of the compiler pipeline, standard library indexing, and what makes `tsb` fast.
7. [Chapter 7: Security & Safety](docs/security.md) — Threat model, capability bounds, output containment, cache recovery, and resource limits.

### Appendices

- [Appendix A: CLI & `tsconfig.json` Reference](docs/reference.md) — Supported compiler options, CLI flags, exit codes, and environment variables.
- [Appendix B: Blood API & Versioning](docs/api-stability.md) — Semantic versioning policy and public Blood embedding APIs.
- [Appendix C: Verification & Compatibility](docs/testing.md) — Differential testing against TypeScript 7.1.2 and verification targets.

---

See [bench/README.md](bench/README.md) for benchmarks and
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for third-party licenses and
notices.
