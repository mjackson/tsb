Report possibly undefined values which narrowing or assignments inside a nested function or `try` block used to hide in the code after it.

The type checker now keeps assignments and narrowing inside a function body out of the surrounding code, starts `catch` and `finally` blocks from every value the `try` block may have written, and continues after the statement only from the blocks which completed.
