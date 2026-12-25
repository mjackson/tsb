Add standalone filesystem module resolution, `extends`-aware `tsconfig.json` loading, and project file discovery APIs for Blood embedders.

New public types and functions (`FsResolver`, `FsResolvedModule`, `new_fs_resolver`, `fs_resolve_module`, `fs_clear_cache`, `load_tsconfig`, and `discover_project_files`) expose cached disk resolution with `package.json` `exports`/`imports`/`typesVersions`, `@types/*`, `paths`, `rootDirs`, and `node_modules` symlink deduplication alongside full multi-level and array `extends`, npm package presets, and `${configDir}` path substitution. All disk-touching functions declare `needs { std.sys.Fs }` while existing pure in-memory APIs (`resolve_module`, `parse_tsconfig`, and friends) remain completely pure.

```rust
let cfg = tsb.load_tsconfig("/workspace/app")?
let files = tsb.discover_project_files(cfg)?
let resolver = tsb.new_fs_resolver(cfg.resolution.clone())
if tsb.fs_resolve_module(mut resolver, "/workspace/app/src/index.ts", "@acme/math/sub") is .Some(hit) {
    let target = hit.path
}
tsb.fs_clear_cache(mut resolver)
```
