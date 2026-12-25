Add a pure diagnostic pretty-printer, JSON serializer, and SARIF 2.1.0 exporter to the Blood API along with `--diagnosticsFormat` (and `--format`) CLI output modes.

CLI users can now pass `--diagnosticsFormat pretty|compact|json|sarif` (or `--format pretty|compact|json|sarif`) to project and `--check` commands to emit human-readable source excerpts or machine-readable JSON and SARIF 2.1.0 logs for editors and CI pipelines. Blood embedders can use `FormatDiagnosticOptions`, `DiagnosticFile`, `format_diagnostic`, `format_diagnostics`, `diagnostics_to_json`, and `diagnostics_to_sarif` purely in memory with UTF-16 line/column positions, context lines, ANSI color support, multiline span underlines, and cross-file `related` chains.

```rust
let files = [tsb.DiagnosticFile { path: "src/app.ts", source, diagnostics }]
let pretty = tsb.format_diagnostics(files, tsb.FormatDiagnosticOptions { color: true, context_lines: 1, pretty: true })
let json = tsb.diagnostics_to_json(files)
let sarif = tsb.diagnostics_to_sarif(files)
```
