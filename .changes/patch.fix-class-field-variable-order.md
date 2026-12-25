Fix false `TS2448` and `TS2454` errors in class field initializers which read a variable of the enclosing file, including destructured and rest variables, and infer the type of such fields instead of `any`.

Instance field initializers and parameter defaults can now also read variables declared later in the file, as in `tsc`.
