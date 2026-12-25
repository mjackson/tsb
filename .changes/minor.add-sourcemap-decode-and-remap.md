Add pure Source Map v3 decoding, position lookup, re-encoding, and multi-stage remapping APIs (`SourceMapSegment`, `DecodedSourceMap`, `OriginalLocation`, `decode_vlq_mappings`, `decode_source_map`, `encode_decoded_source_map`, `lookup_original_position`, and `remap_source_maps`) so Blood build tools and bundlers can inspect and compose source maps across chained transforms.

```rust
let inner = tsb.decode_source_map(stage1_map_json)
let outer = tsb.decode_source_map(stage2_map_json)
if inner is .Some(i) && outer is .Some(o) {
    let composed = tsb.remap_source_maps(o, i)
    let origin = tsb.lookup_original_position(composed, 0, 0)
    let merged_json = tsb.encode_decoded_source_map(composed)
}
```
