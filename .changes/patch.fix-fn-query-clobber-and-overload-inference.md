Fixed `typeof fn` references inside interfaces and type aliases losing their function type and becoming `any` when another namespace or nested block is prepared before the function declaration is published. Generic function properties such as `vi.fn` no longer report spurious TS2347 errors depending on import order.

Fixed generic type argument inference when passing an overloaded function, callable object, or callable intersection to a callback parameter such as `Promise.prototype.catch(noop)`. Inference now reads the last matching call or construct signature, matching TypeScript.
