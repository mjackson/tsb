Add a deterministic Prettier-style JS/TS/JSX/TSX code formatter exposed both as the `tsb fmt` CLI subcommand and as a pure Blood library API in `src/format/mod.blood`.

The CLI supports `tsb fmt [--check] [--write] [--print-width N] [--tab-width N] [--use-tabs] [--semi|--no-semi] [--single-quote] [--trailing-comma none|es5|all] <files-or-dirs...>`, recursively discovers JS/TS/JSX/TSX files while skipping `node_modules` and `.git`, automatically enables JSX mode for `.tsx` and JavaScript files, preserves comments, directives, shebangs, and intentional blank lines, and leaves files with syntax errors unchanged. A file that is skipped, or that cannot be read or written, is reported without stopping the run and makes the command exit with a nonzero code.

The pure Blood API exports `TrailingComma`, `FormatOptions`, `default_format_options`, `format_source`, and `format_parsed`:

```rust
let formatted = tsb.format_source(source, tsb.FormatOptions {
    print_width: 80,
    single_quote: true,
    semi: false,
    trailing_comma: .Es5,
    jsx: true,
})
```
