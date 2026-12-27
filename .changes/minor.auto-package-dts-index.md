Add automatic, content-addressed `.tsb-index` caching and demand-driven parsing for `node_modules` declaration files when `skipLibCheck` is enabled, speeding up cold project checks without writing any files inside `node_modules`.

`tsb` now builds compact, option-independent skeleton indexes for installed `node_modules` packages under the shared user cache directory (`slabs/v1`), lazily parses only the exported declarations and ambient module slices transitively referenced by your project, and always preserves `declare global` blocks, module augmentations, wildcard ambient modules, `/// <reference>` directives, and side-effect imports. Use `--extendedDiagnostics` to view skipped declaration file and byte counts, `--noCache` or `TSB_NO_CACHE=1` to bypass disk caching, or `TSB_NO_PKG_INDEX=1` to disable package indexing.

```sh
tsb -p . --noEmit --extendedDiagnostics
TSB_NO_PKG_INDEX=1 tsb -p . --noEmit
```
