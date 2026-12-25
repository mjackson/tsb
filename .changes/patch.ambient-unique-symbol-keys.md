Fixed class, interface and object members whose key is a `unique symbol`. The same member is now found however the symbol is written, for example `[inspect.custom]`, `[util.inspect.custom]` or an imported alias, two different symbols are never treated as the same key, and the symbol can be declared in a later file or ambient module.

`keyof` now returns the symbol instead of a string such as `"[custom]"`, so `Omit<T, typeof key>` removes the member and `Extract<keyof T, string>` leaves it out. Checking `value[ns.key]` also narrows it when `key` is a constant.

Fixed mapped types over a key parameter, such as `{ [P in K]: T[P] }` with `K extends keyof T`, losing the `readonly` and `?` of `T`, and reading a `symbol` index signature with `T[symbol]`.

Declaration files are now written for classes whose untyped property is keyed by a constant, and refer to unique symbols by name, for example `Omit<T, typeof key>` or `typeof Symbol.iterator`, instead of printing `unique symbol` in places where TypeScript rejects it.

Fixed functions that return either a `unique symbol` or another value losing the symbol in their inferred return type, and `[key] as const` with a `unique symbol` that has an annotation.
