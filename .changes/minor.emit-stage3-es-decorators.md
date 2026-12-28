Add JavaScript emit lowering for Stage 3 ECMAScript decorators (`__esDecorate`, `__runInitializers`, `__setFunctionName`, and `__propKey`) when `experimentalDecorators` is disabled.

`tsb` now lowers Stage 3 decorators on class declarations, class expressions (including `export default class` and NamedEvaluation sites), static and instance methods, getters, setters, fields, and `accessor` auto-accessor properties across public, computed (`[expr]`), and `#private` members, with full `context.addInitializer(...)`, `Symbol.metadata`, `extends`/`super` `Reflect` rewriting, `importHelpers` (`tslib`), `noEmitHelpers`, ES2015–ES2022 target downleveling, ESNext native decorator preservation, Source Map v3 composition, and `--minify` support.

```ts
function logged(value: Function, context: ClassMethodDecoratorContext) {
  context.addInitializer(function () {
    console.log(`initialized ${String(context.name)}`);
  });
  return value;
}

class Counter {
  accessor count = 0;

  @logged
  increment() {
    this.count++;
  }
}
```
