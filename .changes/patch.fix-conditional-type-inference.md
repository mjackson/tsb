Infer type arguments through conditional parameter types. With `declare function f<T>(x: T extends string ? never : T): T`, the call `f(1)` no longer reports an argument error and returns `number`.
