# Migrating from `tsc` and `tsgo`

`tsb` is designed as a drop-in replacement for `tsc` and `tsgo`. Most modern
TypeScript projects switch by replacing the executable name in `package.json`
and CI scripts.

## Switching over

Update your scripts from `tsc` or `tsgo` to `tsb`:

```json
{
  "scripts": {
    "typecheck": "tsb --noEmit",
    "build": "tsb",
    "build:all": "tsb -b",
    "dev": "tsb -w --noEmit"
  }
}
```

Existing `tsconfig.json` features — including `extends` (with package presets
and `${configDir}`), `paths`, `rootDirs`, `package.json` `exports`/`imports`,
JSX pragmas, JSDoc checking (`allowJs`/`checkJs`), and strict flags — work with
no changes.

## Options removed in TypeScript 7.0

Because `tsb` targets TypeScript 7.1.2 compatibility, it diagnoses legacy
options that were removed in TypeScript 7.0. If you are migrating from
TypeScript 5.x, update these settings:

### Replace `baseUrl` with relative `paths`

`baseUrl` is removed in TypeScript 7. Express path aliases relative to the
`tsconfig.json` file instead:

```json
// Before
{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": { "@/*": ["src/*"] }
  }
}

// After
{
  "compilerOptions": {
    "paths": { "@/*": ["./src/*"] }
  }
}
```

### Update legacy `target` and `moduleResolution`

- Replace `"target": "es3"` with `"es2015"` or newer (`es2022` is a good
  default).
- Replace `"moduleResolution": "classic"` with `"bundler"` (for apps built by a
  bundler) or `"nodenext"` / `"node16"` (for Node.js ESM/CJS packages).
- Set `module` to match: `"nodenext"` and `"node16"` need a Node.js `module` such
  as `"nodenext"` (TS5110), and `"bundler"` cannot be used with one (TS5095).

### Other removed options

`outFile` and `downlevelIteration` are reported as errors (TS5102). Remove them:
`tsb` ignores them, and hides errors in files until they are gone.

`out`, `charset`, `keyofStringsOnly`, `noImplicitUseStrict`,
`suppressExcessPropertyErrors`, `suppressImplicitAnyIndexErrors`,
`importsNotUsedAsValues` (use `verbatimModuleSyntax`), `preserveValueImports`,
and `prepend` are not accepted, and `tsb` does not run with them.

## Intentional differences

A few behaviors differ intentionally from `tsc`:

- **Incremental cache format:** `tsb` writes its own versioned `tsb-build-3`
  cache file, defaulting to `.tsbbuildinfo` (or the path set in
  `tsBuildInfoFile`). If a repository runs both `tsc` and `tsb` side by side in
  the same directory, give them separate `tsBuildInfoFile` paths or keep
  `tsb`'s default.
- **Plain output when piped:** When stdout/stderr is piped (for example in CI
  or editor log parsers), `tsb` emits plain diagnostics by default for
  deterministic parsing. Pass `--pretty` (or `"pretty": true`) to force
  colorized source excerpts and squiggles.
- **Bundled standard libraries:** Packaged `tsb` binaries automatically load
  bundled TypeScript 7.1.2 declarations from `../lib/tsb` relative to the
  binary. Override this location with `--libDir <path>` or the `TSB_LIB_DIR`
  environment variable if you manage custom library files.

## Exit codes

Scripts and CI jobs can distinguish between configuration problems, TypeScript
errors, and compiler limits using `tsb`'s exit codes:

| Code | Meaning |
| ---: | --- |
| `0` | Compilation succeeded with no diagnostics. |
| `1` | CLI usage error, invalid `tsconfig.json`, or I/O failure. |
| `2` | One or more TypeScript syntax or type diagnostics were reported. |
| `3` | A parser/checker safety limit was hit or an unsupported construct was encountered. |

See [CLI & `tsconfig.json` Reference](08_reference.md) for the
complete list of supported options.

---

← Previous: [Projects, Monorepos & CI](04_projects.md) · [Table of Contents](README.md) · Next: [How `tsb` Works](06_design.md) →
