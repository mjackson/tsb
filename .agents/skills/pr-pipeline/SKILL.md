---
name: pr-pipeline
description: >-
  Coordinate parallel implementer and independent reviewer subagents on tsb
  using a local-review-first workflow with disjoint lane partitioning,
  race-free worktree cache symlinks, and reactive CI watching. Use when
  running multi-lane subagent waves shipping small PRs to main.
---

# tsb Local-Review-First Subagent PR Pipeline

## Core Workflow (CI Runs Once Per PR)

1. **Local implementation & self-check:** Each Implementer (`workspace: "share"`) commits locally on its worktree branch, runs `tsb-compat-verify` checks, and reports its branch name, commit SHA, worktree path, and oracle spot-check results. **Do not push or open a GitHub PR yet.**
2. **Independent local review:** A fresh-context Reviewer inspects `git -C <worktree> diff origin/main...<commit>` locally, verifies root-cause fidelity against `.cache/typescript.git` and oracle `tsc`, and replies with `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`.
   - Keep the Reviewer subagent warm during fix-up rounds for fast incremental re-review.
   - Scale concurrent Reviewers from 2 to 3 whenever 2+ items wait in review, prioritizing fast re-reviews first.
3. **Squash, rebase once, push, and open PR:** Only after `VERDICT: APPROVE`, the Implementer squashes to 1 clean commit, rebases onto latest `origin/main` (re-running `make test` and affected differential suites if files moved), pushes, and opens a GitHub PR targeting `main` (zero AI/agent attribution).
4. **Cap open GitHub PRs at ≤ 4:** Drain open PRs before opening new ones. If an open PR conflicts, wait for `APPROVE` before rebasing so CI does not run twice.

## Fast, Race-Free Worktree `.cache/` Setup

In each `workspace: "share"` worktree, create `.cache/` and symlink immutable caches from the primary repo's `.cache/` directory:

- **Symlink (read-only/immutable):** toolchains and upstream fixtures (`blood`, `bandage`, `go-sdk`, `std-store`, `share`, `typescript.git`, `tsb-lib`, `oracle`, `tsrs`, `realworld`, and content-hashed cache directories).
- **Keep local per worktree:** mutable outputs and compiled drivers (`.cache/drivers`, `.cache/corpus`, `.cache/corpus-semantics`, and `./tsb`).

## Disjoint Lane Partitioning

Never run two active Implementers on the same hotspot files concurrently. Partition parallel lanes by disjoint subsystem ownership (for example: type relations/operators, flow/expressions, declarations/program orchestration, JS emit, `.d.ts` emit, and syntax/binder), and verify target files do not overlap before dispatching.

## Stacking, Reactive CI Watching & Merging

- **Same-lane stacking:** Only branch a child task off an **already-approved** single-commit parent PR. Merge parents with `gh pr merge <num> --rebase --delete-branch`. When the parent's SHA changes on `main`, rebase the child with `git rebase --onto origin/main <old-parent-sha>`.
- **Reactive CI watch (no polling):** After pushing/opening a PR, wait ~15s with `schedule` (never shell `sleep`) if GitHub has not registered checks yet, then attach a background watcher:
  ```sh
  gh pr checks <num> --watch --fail-fast -i 30
  ```
- **Main green merge guard:** Before merging a PR whose base commit is behind a newly merged PR in the same subsystem, either rebase it onto latest `origin/main` first or run `git pull --ff-only origin main && make test` immediately after merge before merging the next PR.
