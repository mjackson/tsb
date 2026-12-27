Add an automatic, zero-config user cache for stateless `tsb --noEmit` checks that finishes unchanged repeat runs in under 10 ms without writing any files into the project tree.

`tsb` now records filesystem reads, probes, directory listings, and symlink resolutions during `--noEmit` project checks and stores lock-free, content-addressed manifests and diagnostic results under the platform user cache directory (with a standard `CACHEDIR.TAG` marker and bounded LRU eviction). Switching diagnostic display flags such as `--pretty` or `--diagnosticsFormat json|sarif` reuses the same cached check, and multi-candidate manifests avoid thrashing across branch switches. Use `--noCache` or `TSB_NO_CACHE=1` to opt out, `TSB_CACHE_DIR` to relocate the cache, or `TSB_CACHE_SIZE` to adjust the disk budget.

```sh
tsb -p . --noEmit
tsb -p . --noEmit --diagnosticsFormat json
tsb -p . --noEmit --noCache
TSB_CACHE_SIZE=128M tsb -p . --noEmit
```
