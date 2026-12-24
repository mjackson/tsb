# Chapter 7: Security & Safety

`tsb` is engineered to handle malformed source files, broken caches, and
deeply recursive types without crashing or corrupting your workspace. This
chapter explains what `tsb` guarantees — and where you should still use OS
isolation.

## Threat model: build tool, not a sandbox

Like `tsc`, `tsgo`, and `tsrs`, `tsb` is a **build tool, not a security
sandbox**:

- **No code execution:** `tsb` only parses, type-checks, and transforms source
  files. It never executes the TypeScript or JavaScript code it compiles.
- **Trusted configuration assumption:** `tsb` reads and writes files according
  to `tsconfig.json` (`outDir`, `declarationDir`, `tsBuildInfoFile`, `extends`,
  `include`). A hostile `tsconfig.json` in an untrusted repository can still
  direct outputs to paths writable by the current user.
- **Untrusted inputs in production:** If you compile untrusted user code in a
  server or CI pipeline, run `tsb` inside an isolated container or sandbox with
  OS-enforced CPU time, memory, and filesystem boundaries.

## Capability boundaries

Because `tsb` is written in Blood, its host privileges are declared explicitly
in [`package.blood`](../package.blood) (`.Fs`, `.Env`, `.Stdio`, `.Clock`,
`.Process`, `.Scheduler`) — it has no network capability and cannot make
outbound connections. Inside the codebase, all host I/O is confined to the CLI
layer; the parser, binder, linker, checker, and emitter operate purely in
memory.

## Filesystem & cache safety

- **Output containment & collision checks:** Before writing any file, `tsb`
  checks that every emitted path stays inside the configured `outDir` /
  `declarationDir` and that no two outputs collide. Inputs outside `rootDir`
  fail cleanly instead of writing escaped files.
- **Digest-verified pruning:** Incremental rebuilds and `tsb -b --clean` verify
  a file's recorded content digest before removing it, so `tsb` never deletes
  files it did not generate.
- **Corrupt cache recovery:** Truncated, tampered, or incompatible
  `.tsbbuildinfo` files trigger a clean rebuild instead of failing. Corrupt
  `.tsb-index` library indexes fall back automatically to parsing the raw
  `.d.ts` source.
- **Symlink & config cycle protection:** Directory discovery guards against
  symlink loops, and `tsconfig.json` `extends` chains and `@response` files
  detect cycles and enforce nesting limits.

## Resource & recursion bounds

TypeScript's type system is Turing-complete, and deeply nested syntax can
exhaust naive recursive parsers. `tsb` enforces explicit limits so pathological
inputs terminate with a diagnostic (exit `2`) or limit error (exit `3`) rather
than crashing:

| Guard | Limit / Behavior |
| --- | --- |
| Parser recursion | 96 nested productions, 8,192 binary-chain steps, 512 left-nested steps (exit `3`) |
| Recursive generic instantiation | `TS2589` recursion depth guard |
| Large union / template expansion | `TS2590` union complexity guard; template products capped at 100,000 alternatives |
| Object spread over unions | Capped at 128 combinations |
| Malformed UTF-8 | Rejected cleanly with exit `1` |
| Response file & `extends` depth | Bounded with cycle detection (exit `1`) |

These invariants are continuously tested in CI by the adversarial fuzz suite
(`make fuzz`, [`tests/fuzz.mjs`](../tests/fuzz.mjs)) and randomized Tape
property tests (`make verify-blood`).

---

← Previous: [Chapter 6: How `tsb` Works](design.md) · [Table of Contents](../README.md#table-of-contents) · Next: [Appendix A: CLI & `tsconfig.json` Reference](reference.md) →
