Include `undefined` in the inferred return type of a function which returns a value on some paths and reaches its end, or a bare `return;`, on others.

Code which uses such a result without a check can now report errors it did not report before, as `tsc` does. The end is not reached after an exhaustive `switch`, an endless loop, a call to a function declared to return `never`, or an assertion such as `invariant(false)`. Functions with only bare `return;` statements now infer `void`.

A variable which one function narrows no longer stays narrowed in the next one, and a function starts from the declared type of an outer variable which is assigned again later.
