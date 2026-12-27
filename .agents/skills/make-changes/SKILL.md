---
name: make-changes
description: Create or update release note files under `.changes/` at the repository root. Use when making user-facing changes or when asked for release notes, changelog entries, or updates to unpublished changes.
---

# Make Changes

## Overview

Write concise release notes that match this repository's root `.changes/` conventions. Use this skill for both new change files and edits to existing unpublished ones.

## Workflow

1. Read `npm/package.json`, `package.blood`, existing files in `.changes/`, and `CHANGELOG.md` (if present) for editorial voice and overlap.
2. Check whether an unpublished change file already covers the same work; update it in place instead of creating a duplicate.
3. Choose the bump type from the current version and user-facing impact.
4. Create or update `.changes/[major|minor|patch].<short-description>.md`.
5. Run `make changes-validate` and `make changes-preview` and review the rendered changelog section as a whole.

## Bump Rules

- While on `0.x`, use `minor` for new features and breaking changes, and `patch` for bug fixes.
- Do not use `major` on `0.x` unless explicitly instructed to cut `2.0.0` (the first stable release skips `1.x`, which was used by a legacy 2015 package on npm).
- For `2.x+`, use standard semver (`major` for breaking changes, `minor` for features, `patch` for fixes).
- Breaking changes must begin with `BREAKING CHANGE: ` (`minor.` on `0.x`, `major.` on `2.x+`).

## Placement And Naming

- Place files in `.changes/[major|minor|patch].<short-description>.md`.
- Keep the slug short, lowercase, hyphenated, and descriptive (e.g. `patch.fix-watch-debounce.md`).
- Do not modify `npm/package.json`, `package.blood`, or `CHANGELOG.md` manually; the Release PR workflow consumes `.changes/*.md` automatically.

## Note Content

- Write final changelog copy from the user's perspective, not an internal implementation log.
- Write all change files in simple, plain language that is easy to understand.
- Skip change files for purely internal refactors, test-only changes, or CI tweaks with no user-visible impact.
- Do not start the file with `- ` or `* `; bullets are added automatically in `CHANGELOG.md`.
- Do not include PR or issue numbers/links; release tooling adds PR/commit attribution automatically.
- Only use heading levels 4–6 (`####`–`######`) if headings are needed inside a multi-paragraph note.
- Keep paragraphs on single unwrapped source lines.
- For new features or behavior changes, include a small code snippet to help users understand the change better.
- For bug fixes, describe the user-visible symptom or failing scenario rather than only the internal fix.
- For breaking changes, state what changed, who is affected, and how to migrate (including a fenced `diff` or before/after example when helpful).
