# tsb

`tsb` is a native TypeScript compiler written in [Blood](https://github.com/anomalyco/blood),
targeting compatibility with [TypeScript 7.1.2 (`tsgo`)](https://github.com/microsoft/TypeScript/tree/715a8bf8d11b6ffac48be74167ea8caefa09e7a7).
It compiles TypeScript to JavaScript, `.d.ts` declarations, and source maps as a
standalone executable with no Node.js or Go runtime dependencies.

## Highlights

- **Tiny binary:** Ships as a ~4 MB standalone executable (~6× smaller than
  `tsgo`'s ~25 MB binary) with zero external runtime dependencies.
- **Faster than `tsgo`:** Outperforms `tsgo` across type-checking, cold builds,
  incremental edits, and real-world projects while using less memory — see the
  [benchmarks](bench/README.md) for details.
- **Complete TypeScript toolchain:** Supports modern `tsconfig.json` and
  `package.json` resolution, JS/JSX/downlevel emit, `.d.ts` and source maps,
  parallel project-reference builds (`-b`), and native watch mode (`-w`).
- **Hardened by design:** Runs without network access, isolates I/O at the CLI
  boundary, and guards against pathological inputs and unsafe output writes.
- **Differentially verified:** Tested against TypeScript 7.1.2's conformance
  suite, real-world open-source repositories, property tests, and fuzzing.
- **Embeddable Blood API:** Exposes transpilation, type-checking, and semantic
  query APIs for Blood tooling and language servers.

## Quick Start

Install via npm:

```sh
npm install -D @mjackson/tsb
```

Or install the standalone binary directly from GitHub Releases (`darwin-arm64`,
`linux-x64`, `linux-arm64`):

```sh
curl -fsSL https://github.com/mjackson/tsb/releases/latest/download/install.sh | sh
```

Then initialize, type-check, or build a project:

```sh
tsb --init         # create a tsconfig.json
tsb --noEmit       # type-check the project
tsb                # emit JavaScript, declarations, and source maps
tsb -w             # watch for changes
tsb -b             # build a project-reference monorepo in parallel
```

## Learn More

- **[Documentation](docs/README.md)** — Usage guides, configuration, migration
  from `tsc`/`tsgo`, architecture, and CLI reference.
- **[Benchmarks](bench/README.md)** — In-memory and CLI benchmarks comparing
  `tsb`, `tsgo`, and `tsrs`.
- **[Development Guide](DEVELOPMENT.md)** — Building from source, running tests,
  and contributing.
- **[Roadmap](roadmap.md)** — Compatibility scoreboard, benchmark baselines, and
  upcoming work.
- **[Third-Party Notices](THIRD-PARTY-NOTICES.md)** — Licenses and attributions.
