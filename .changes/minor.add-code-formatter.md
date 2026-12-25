Add a deterministic Prettier-style JS/TS/JSX/TSX code formatter exposed both as the `tsb fmt` CLI subcommand and as a pure Blood library API in `src/format/mod.blood`.

The CLI supports `tsb fmt [--check] [--write] [--print-width N] [--tab-width N] [--use-tabs] [--semi|--no-semi] [--single-quote] [--trailing-comma none|es5|all] <files-or-dirs...>`, recursively discovers JS/TS/JSX/TSX files while skipping `node_modules` and `.git`, automatically enables JSX mode for `.tsx` and JavaScript files, preserves comments, directives, shebangs, and intentional blank lines, keeps calls such as `it("name", () => {` and `useEffect(() => {...}, [deps])` on one line up to the function body, lays out JSX as Prettier does without adding or dropping a space, and leaves files with syntax errors unchanged, naming the line and column of the first one. A file that is skipped, or that cannot be read or written, is reported without stopping the run and makes the command exit with a nonzero code.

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
