Add a native type-aware linter (`tsb lint`) and pure Blood linting API backed by `tsb`'s TypeScript 7.1.2 type checker.

CLI users can run `tsb lint [--fix] [--format pretty|compact|json|sarif] [--rule <name>=off|warn|error] [-p tsconfig.json] [files...]` to check projects with eight starter rules: `no-floating-promises`, `await-thenable`, `no-unnecessary-condition`, `no-unsafe-return`, `eqeqeq`, `no-debugger`, `no-unused-vars`, and `prefer-const`. Individual lines can suppress rules with `// tsb-disable-next-line <rule>` (or bare `// tsb-disable-next-line`), and `--fix` applies behavior-preserving, non-overlapping autofixes in place before re-linting: `prefer-const`, `no-debugger`, and `eqeqeq` where an operand is a `typeof` expression or both are literals of the same type. Fixes never remove comments. The type-aware rules never rewrite code, and stay silent where a type is only inferred from an unannotated function. Files with syntax errors fail the run and are never rewritten.

Blood embedders can run the linter purely in memory with `LintSeverity`, `LintRule`, `LintOptions`, `LintDiagnostic`, `lint_program`, `apply_lint_fixes`, `format_lint_diagnostics`, `lint_diagnostics_to_json`, `lint_diagnostics_to_sarif`, and `lint_diagnostics_to_diagnostic_files`.

```rust
let program = tsb.new_program()
let _ = tsb.add_source(mut program, "/app/index.ts", source.clone())?
let sem = tsb.check_program_semantic(mut program)
let opts = tsb.default_lint_options()
tsb.set_lint_rule_severity(mut opts, .NoDebugger, .Warn)
let diags = tsb.lint_program(program, sem, opts)
let fixed = tsb.apply_lint_fixes(source, diags.view_of())
```
