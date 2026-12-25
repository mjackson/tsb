Assigning between two versions of a large generic interface, such as `Buffer<ArrayBuffer>` to `Buffer` with recent `@types/node`, no longer fails with a false TS2322.

A generic interface that takes itself as a parameter after using its type parameter, such as `interface Column<T> { value: T; compare: (other: Column<T>) => number }`, is now invariant: assigning `Column<string>` to `Column<string | number>` reports TS2322. Interfaces that take another version of themselves, such as `Column<T[]>`, no longer get a false TS2322.

Generic types that refer to themselves with their type parameters swapped, such as `interface Edge<A, B> { from: A; reverse: Edge<B, A> }`, now report TS2322 when either type argument is incompatible.

Casting to a generic interface, such as `def as CatchDef` where `interface CatchDef<T = Schema> extends Def`, no longer reports a false TS2352 when its members were not read yet.
