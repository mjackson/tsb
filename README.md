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

Or build from source with [Blood 0.0.19](https://github.com/anomalyco/blood/releases/tag/v0.0.19):

```sh
make build         # builds native ./tsb binary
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
2. [Chapter 2: Migrating from `tsc` and `tsgo`](docs/migration.md) — Switching an existing codebase to `tsb`, TypeScript 7.0 changes, and intentional differences.
3. [Chapter 3: Projects, Monorepos & CI](docs/projects.md) — Incremental builds, project references (`-b`), native watch mode, response files, and CI pipelines.
4. [Chapter 4: How `tsb` Works](docs/design.md) — A tour of the compiler pipeline, standard library indexing, and what makes `tsb` fast.

### Appendices

- [Appendix A: CLI & `tsconfig.json` Reference](docs/reference.md) — Supported compiler options, CLI flags, exit codes, and environment variables.
- [Appendix B: Blood API & Versioning](docs/api-stability.md) — Semantic versioning policy and public Blood embedding APIs.
- [Appendix C: Verification & Compatibility](docs/testing.md) — Differential testing against TypeScript 7.1.2 and verification targets.
- [Appendix D: Third-Party Notices](THIRD-PARTY-NOTICES.md) — Licenses and attribution for bundled libraries and components.

For benchmark methodology and running performance comparisons, see
[bench/README.md](bench/README.md).
