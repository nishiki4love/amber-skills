# Run State: {{RUN_ID}}

<!-- Filled in by the coordinator per "Run Directory and STATE.md" in references/operations.md: replace every double-brace placeholder, keep or delete the light-only block, then delete this comment. -->

This file sits with `SPEC.md` in the run directory outside the repository, is maintained exclusively by the coordinator and is never committed to Git. After context compaction, session interruption or a session switch, read this file first and reconcile the actual state per "Recovery and Reconciliation" in SKILL.md before deciding the next step.

## Summary (keep current)

- Repository: `{{REPO_NAME}}` (main checkout `{{MAIN_WORKTREE}}`)
- Coordinator thread: `{{COORDINATOR_THREAD}}`
- Dispatch origin: branch `{{DISPATCH_BRANCH}}` @ `{{DISPATCH_SHA}}` (T3 child worktrees are checked out from the coordinator thread's current commit)
- Merge target branch: `{{BASE_BRANCH}}`
- Process tier: `{{TIER}}`
- SPEC: {{SPEC_STATUS}}
- Created: {{CREATED_AT}}

<!-- light-only:start -->
## Light Plan

Light lane: one read-write lane, at most 3 files, none of the full-flow triggers in SKILL.md. Fill this in before asking for approval; the brief inlines it. If the scope grows past the light-lane limits, stop, draft SPEC.md and switch to the full flow.

- Goal: <one sentence>
- Files: <at most 3 paths>
- Done criteria and verification: <commands and checks>
- Approval: <user's words, or "pending">
<!-- light-only:end -->

## Lanes

Update the matching row immediately after every `delegate_task` return, completion notification, repair message or re-review. `Review round` and `Handoffs` are the only basis for circuit-breaker counts (at most 3 review rounds, at most 4 handoffs without human intervention).

| Lane | Role / model | taskId | childThreadId | Session link | worktreePath | Branch | Latest head | Review round | Handoffs | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

Status values: `Running`, `In review`, `Repairing`, `Passed`, `Merged`, `Reclaimed`, `Cancelled`, `Tripped, awaiting decision`.

## User Approvals

Record the user's exact words and the specific actions they cover; one approval covers only the actions and targets stated.

| Time | User's words | Actions covered | Target (branch / head / path) |
| --- | --- | --- | --- |

## Read-Only Guards

One row per read-only dispatch and checkout, per "Read-Only Guard" in references/operations.md. Fill `Before` right before dispatching and `After` when the delivery arrives; any difference means the role wrote something.

| Label | Checkout | HEAD before | Dirty before | Before | After | Result |
| --- | --- | --- | --- | --- | --- | --- |

## Pending Cleanup

Generated from a `scripts/cleanup-worktrees.mjs` dry run; run `--apply` after user approval and fill the results back into this table.

| Worktree path | Branch | Head | Merge evidence | Approved | Result |
| --- | --- | --- | --- | --- | --- |

## Log

Append-only, never rewritten. Take each line's time from `date '+%F %T'` in the same command; never write times by hand.
