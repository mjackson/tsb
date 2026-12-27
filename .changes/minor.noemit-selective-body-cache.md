Reuse cached module interface summaries during stateless `tsb --noEmit` checks so body-only edits across large projects finish in under 10 ms without writing files into the project tree.

When 1 to 16 source files change and project configuration, directory listings, resolution probes, and symlink targets still match, `tsb --noEmit` now re-checks only the edited files against cached `.d.ts` interface stubs stored under `s/` in the user cache directory and merges updated diagnostics in exact project order. Changes to exported signatures, imports, `const enum` declarations, ambient or global declarations, cross-file related diagnostics, or more than 16 files fall back transparently to a full check with identical diagnostics across all output formats.

```sh
tsb -p . --noEmit
tsb -p . --noEmit --diagnosticsFormat json
```
