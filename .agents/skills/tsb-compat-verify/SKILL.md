---
name: tsb-compat-verify
description: >-
  Run tsb differential verification suites, oracle tsc spot-checks, realworld
  regression and performance gates, pre-review edge-case audits, and monotonic
  --record ledger updates. Use when implementing, reviewing, or recording
  TypeScript compatibility changes.
---

# tsb Compatibility Verification & Ledger Recording

## Environment Setup

Export both Go and Blood paths when invoking `make build` or `node tests/*.mjs` directly:

```sh
export PATH="$PWD/.cache/go-sdk/go/bin:$PATH"
export BLOOD=.cache/blood
```

- **Pinned upstream `tsgo` source:** `.cache/typescript.git`
- **Oracle `tsc` binary:** `.cache/oracle/node_modules/@typescript/typescript-darwin-arm64/lib/tsc`

## Mandatory Pre-Review & Pre-Push Verification Gate

Run these checks **after the final local edit** (including small review fix-ups) before requesting review or pushing a PR:

1. **Core checks:**
   ```sh
   make test && make bandage && make changes-validate && make build
   ```
2. **Cross-suite differential runs (prevent CI regressions):**
   - Always run **both** semantic corpus and declaration emit checks on compiler or emit PRs:
     ```sh
     BLOOD=.cache/blood node tests/corpus-semantics.mjs
     BLOOD=.cache/blood node tests/declarations.mjs
     ```
   - Also run `BLOOD=.cache/blood node tests/emit.mjs` for JS emit changes and `BLOOD=.cache/blood node tests/corpus.mjs` for syntax/binder changes.
3. **Realworld regression & performance gate (for type-checker and declaration-emit changes):**
   ```sh
   node tools/realworld.mjs --bin ./tsb --no-emit
   ```
   - **Never pass `--install` locally** — `.cache/realworld/` is pre-prepared and package installation can fail offline or on pinned repos.
   - Confirm 0 failures, 0 error-count regressions, and no wall-time regressions or timeouts.
4. **Oracle `tsc` adversarial spot-checks:**
   - Spot-check 3–5 adversarial edge-case snippets directly against the oracle `tsc` binary and include exact match results in the handoff.
   - For `.d.ts` emit changes: validate emitted `.d.ts` with oracle `tsc --noEmit --strict` (without `skipLibCheck`).
   - For JS emit changes: verify `node --check`, valid v3 `.js.map` mappings, and Node runtime execution parity against oracle `tsc`.

## Pre-Review Edge-Case Self-Checks

- **Type-checker changes:**
  - Avoid eagerly forcing deferred types when only inspecting a type's kind/form.
  - Check circular type aliases and mutual heritage, `never`/unions/intersections, cross-file and reverse file order, and parallel worker determinism/rollback.
- **JS emit changes:**
  - Check `"use strict";` prologues, private members `#x` (destructuring targets, compound/logical RHS precedence, `extends` shadowing, static `super`), concise arrow and default-parameter temp scoping, non-collision with source identifiers, and CJS/ESM `importHelpers`.
- **Declaration emit changes:**
  - Check `strictNullChecks` `| undefined` parenthesization when strings, templates, or arrow functions contain `<`/`>`/`?`/`=>`, computed property late-bindability across classes/interfaces/type literals and single-member enums, ambient modifier stripping, inline `//` comments, and non-identifier export names.

## Direct `--record` Ledger Wave On `main`

Run on clean `main` after landing a wave of reviewed PRs (never inside feature PRs):

```sh
git pull --ff-only origin main
export PATH="$PWD/.cache/go-sdk/go/bin:$PATH"
BLOOD=.cache/blood make build
node tools/realworld.mjs --bin ./tsb --no-emit --record
BLOOD=.cache/blood node tests/emit.mjs --record
BLOOD=.cache/blood node tests/declarations.mjs --record
BLOOD=.cache/blood node tests/corpus-semantics.mjs --record
BLOOD=.cache/blood node tests/corpus.mjs
make test && make bandage && make changes-validate
```

Confirm 0 regressions and 0 crashes across all suites, stage only the updated `tests/*-pending.json` files (leaving unrelated working-tree files untouched), commit, and push to `main`.
