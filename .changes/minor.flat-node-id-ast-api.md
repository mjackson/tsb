BREAKING CHANGE: Replace recursive `Node` ASTs with a flat contiguous `SyntaxTree` arena indexed by 32-bit `NodeId` handles and switch `SemanticFile.expression_types` to a dense `NodeId`-indexed vector.

This affects Blood library callers inspecting parsed ASTs, calling `src/syntax/query.blood` helpers, printing ASTs with `print_ast`, or querying node types via `src/semantic.blood` and `src/session.blood` (CLI users are unaffected and benefit from lower peak memory usage and O(1) tree teardown).

`Parsed` now stores `tree: SyntaxTree` and `root: NodeId` instead of a recursive `Node` value. Read node metadata and children without copying via `node_data(tree, id) -> NodeData`, `node_children(tree, id) -> [NodeId] from { tree }`, `node_text(source, tree, id)`, and `node_span(data)`. Construct synthetic ASTs with `new_ast_builder()`, `push_node(mut b, kind, ...)`, and `finish_ast(move b)`. `format_tree(tree, root)`, `print_ast(source, tree, root, options)`, and all accessors and visitors in `src/syntax/query.blood` now take `(tree, id)` and return `NodeId` or `[NodeId]` rather than cloning subtrees. `SemanticFile.expression_types` is now a dense `Vec<u32>` indexed directly by `id.raw`, and `semantic_type_of_node`, `session_type_of_node`, and `semantic_node_text` take `NodeId` handles (making nested same-span node type queries unambiguous while keeping `semantic_type_at` and `session_type_at` as span wrappers).

```rust
// Before
let parsed = tsb.parse(source)?
tsb.walk_ast(parsed.root) { node, _ =>
    if node.kind == .FunctionDeclaration && tsb.is_exported(node) {
        let name = tsb.node_name_text(source, node)
    }
    .Continue
}
let out = tsb.print_ast(source, parsed.root)
let ty = tsb.semantic_type_of_node(sem, file_id, parsed.root)

// After
let parsed = tsb.parse(source)?
tsb.walk_ast(parsed.tree, parsed.root) { id, _ =>
    if tsb.node_data(parsed.tree, id).kind == .FunctionDeclaration && tsb.is_exported(parsed.tree, id) {
        let name = tsb.node_name_text(source, parsed.tree, id)
    }
    .Continue
}
let out = tsb.print_ast(source, parsed.tree, parsed.root)
let ty = tsb.semantic_type_of_node(sem, file_id, parsed.root)
```
