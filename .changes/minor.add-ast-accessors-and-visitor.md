Add pure typed AST accessors, iterative AST visitors, and byte-offset span lookup helpers to the Blood API in `src/syntax/query.blood`.

New AST accessor helpers include `node_name`, `node_name_text`, `node_modifiers`, `has_modifier`, `is_exported`, `is_type_node`, `function_params`, `function_body`, `call_callee`, `call_arguments`, `import_specifier`, `export_specifier`, and `class_members`. New traversal and span-lookup helpers include `WalkAction`, `WalkPhase`, `walk_ast`, `walk_ast_events`, `walk_ast_post`, `collect_nodes`, `find_first_node`, `node_at_offset`, and `ancestors_at_offset`.

```rust
let parsed = tsb.parse(source)?
let names: Vec<str> = []
tsb.walk_ast(parsed.root) { node, _ =>
    if node.kind == .FunctionDeclaration && tsb.is_exported(node) {
        if tsb.node_name_text(source, node) is .Some(name) { names.push(name) }
        return .SkipChildren
    }
    .Continue
}
let hovered = tsb.node_at_offset(parsed.root, offset)
```
