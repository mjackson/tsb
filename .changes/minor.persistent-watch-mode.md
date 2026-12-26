Keep standard libraries, parsed source files, and in-memory module API summaries resident across single-project watch ticks (`tsb -w`), including under `--noEmit`.

Single-project watch mode now runs on top of a persistent `WatchSession` backed by `Session` in diagnostics/emit mode. Body-only edits selectively re-check and re-emit only the modified file(s) using pre-parsed `.d.ts` dependency stubs while dropping type-checker state immediately after each tick, exported-API edits reuse cached parsed ASTs, and `tsconfig.json`, `package.json`, or `node_modules` changes reload cleanly while keeping standard libraries cached in memory.

```sh
tsb -p tsconfig.json --noEmit -w
```
