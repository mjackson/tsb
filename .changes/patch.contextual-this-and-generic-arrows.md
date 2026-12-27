Propagate contextual `this:` parameter types to object literal methods and function expressions, including through nested union contextual types such as Rollup/Rolldown `ObjectHook<Fn>` hooks, and preserve contextual generic type parameters (`<T>`) on context-sensitive arrow functions and object methods.

```ts
interface PluginContext {
  meta: { watchMode: boolean };
}
type ObjectHook<T> = T | { handler: T; order?: 'pre' | 'post' };
interface Plugin {
  buildStart?: ObjectHook<(this: PluginContext) => void>;
}

const plugin: Plugin = {
  buildStart() {
    if (this.meta.watchMode) return;
  },
};

const span: <T>(label: string, fn: () => T) => T = (label, fn) => fn();
```
