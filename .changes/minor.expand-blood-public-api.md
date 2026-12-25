Expand the embeddable pure Blood API across lexing, source positions, emitting, source maps, `.d.ts` declarations, module resolution, `tsconfig.json` parsing, and semantic type queries.

Added public functions and types include contextual scanner rescans (`rescan_greater`, `rescan_template`, `rescan_regex`, `token_text`, `WordClass`, `word_class`, `is_keyword`, `is_reserved_word`, `is_identifier_start`, `is_identifier_continue`, `format_tree`), UTF-16 `LineIndex` position conversion (`line_index`, `line_count`, `position_at`, `offset_at`), decoupled emitting and source-map patching (`emit_parsed`, `emit_checked`, `source_map_json`, `apply_source_edits`), standalone declaration emit and `isolatedDeclarations` validation (`emit_declarations`, `validate_isolated_declarations`), in-memory module resolution and `tsconfig.json` parsing (`extract_module_requests`, `resolve_module_candidates`, `resolve_module`, `strip_json_comments`, `parse_tsconfig`, `match_tsconfig_glob`), and expanded semantic queries (`semantic_scope_members`, `semantic_scope_exports`, `semantic_find_in_scope`, `semantic_resolve_reference`, `semantic_symbol_is_merged`, full `semantic_type_name`, `semantic_is_assignable`, `semantic_same_type`, `semantic_field_of`, `semantic_type_generics`, `semantic_type_arguments`, `semantic_type_bases`, and `SemanticFile.dependencies`).

```rust
let cfg = tsb.parse_tsconfig(tsconfig_text, "/app")
let res = tsb.emit_declarations(source, tsb.DeclarationOptions { source_map: true, isolated_declarations: true })?
if res.declaration is .Some(d) {
    let map = tsb.source_map_json(source, d.mappings, tsb.SourceMapOptions { file: "index.d.ts", source: "index.ts" })
}
```
