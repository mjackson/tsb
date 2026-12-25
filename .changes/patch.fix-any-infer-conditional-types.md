Fix conditional types that use `infer` when the tested type is `any`. `Parameters<any>` is now `unknown[]`, so arrays are assignable to it, and `any extends unknown ? A : B` is `A`.
