# tsb

`tsb` is a native TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [Microsoft TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
It compiles TypeScript projects to JavaScript, declaration files (`.d.ts`), and
source maps as a standalone native executable with no Node.js or Go runtime
dependencies.

## Highlights

- **Native speed and low memory:** Compiles directly to native machine code
  with no JIT warmup or garbage-collected runtime. Pre-indexed standard
  libraries (`.tsb-index`) and lazy interface-body loading parse only the
  declarations a project actually uses, while fresh per-check type arenas and
  digest-verified incremental builds (`tsb-build-3`) keep both cold builds and
  edit loops fast.
- **Complete TypeScript toolchain in one binary:** Supports modern
  `tsconfig.json` resolution (`nodenext`, `bundler`, `extends`, `${configDir}`,
  `paths`, `exports`/`imports`), ESM/CommonJS/JSX and ES2015+ downlevel emit,
  `.d.ts` and declaration maps (`isolatedDeclarations`), parallel
  project-reference builds (`tsb -b`), and native OS watch mode (FSEvents on
  macOS, `inotify` + `epoll` on Linux).
- **Capability-bounded and hardened:** Host privileges are declared explicitly
  in [`package.blood`](package.blood) with no network capability, and all I/O
  is isolated at the CLI boundary while the compiler core stays pure. Built-in
  recursion and type-complexity guards (`TS2589`/`TS2590`), output-containment
  checks, atomic output publishing, and self-healing caches protect workspaces
  against malformed or pathological inputs.
- **Differentially verified against TypeScript 7.1.2:** Tested directly against
  13,213 upstream conformance and compiler fixtures and 17 pinned open-source
  TypeScript repositories (`ky`, `immer`, `p-queue`, `hono`, `zod`, `vite`, and
  more), alongside randomized property tests and adversarial fuzzing.
- **Embeddable Blood API:** Exposes single-file transpilation, multi-file
  program checking, and a read-only semantic query API for Blood tooling and
  language servers.

## Quick Start

Install a prebuilt archive on `darwin-arm64`, `linux-x64`, or `linux-arm64`:

```sh
sh packaging/install.sh
```

Then initialize, type-check, or build a project:

```sh
tsb --init         # create a tsconfig.json
tsb --noEmit       # type-check the project
tsb                # emit JavaScript, declarations, and source maps
tsb -w             # watch for changes using native OS notifications
tsb -b             # build a project-reference monorepo in parallel
```

To build from source or contribute, see [DEVELOPMENT.md](DEVELOPMENT.md).

## Learn More

- **[Documentation](docs/README.md)** — Getting started, module configuration,
  emitting JS/JSX/declarations, monorepos and CI, migrating from `tsc`/`tsgo`,
  compiler architecture, security, CLI reference, and the Blood API.
- **[Development Guide](DEVELOPMENT.md)** — System requirements, local setup,
  test suites, linting, packaging, and contributor workflows.
- **[Benchmarks](bench/README.md)** — In-memory and native CLI benchmark
  harnesses comparing `tsb`, `tsgo`, and `tsrs`.
- **[Roadmap](roadmap.md)** — Current verification scoreboard, benchmark
  baselines, and upcoming work.
- **[Third-Party Notices](THIRD-PARTY-NOTICES.md)** — Licenses and notices for
  bundled TypeScript declarations, Blood, and Unicode tables.
