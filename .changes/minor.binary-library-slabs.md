Cache compressed binary AST and binding slabs (`.tsb-slab`) for standard library declarations on demand under the user cache directory (`slabs/v1`) so subsequent checks materialize standard library syntax trees and bindings directly without re-scanning or re-parsing UTF-8 source text.

Release packages no longer pre-bake or ship sidecar `.tsb-index` or `lib.tsb-slab` files alongside `lib.*.d.ts`, and `tsb` fails closed to source parsing whenever a cached slab is missing, corrupt, or out of date. Pass `--noCache` or set `TSB_NO_CACHE=1` to bypass disk slab caching.

```sh
tsb -p . --noEmit
TSB_NO_CACHE=1 tsb -p . --noEmit
```
