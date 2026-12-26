Keep standard libraries, per-package watch sessions, and emitted `.d.ts` declarations resident in memory across solution watch rebuilds (`tsb -b -w`).

Solution watch mode now shares a single standard library cache across every referenced project, retains a persistent `WatchSession` per package keyed by canonical config path, and propagates upstream emitted declarations directly in memory to downstream consumers. Unchanged consumers continue to be skipped on body-only upstream edits, leaf edits use the selective fast path, and config reloads, reference updates, or circular reference errors recover cleanly without dropping cached libraries.

```sh
tsb -b -w
```
