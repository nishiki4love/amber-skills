# Run State: {{RUN_ID}}

This file sits with `SPEC.md` in the run directory outside the repository, is maintained exclusively by the coordinator and is never committed to Git. After context compaction, session interruption or a session switch, read this file first and reconcile the actual state per "Recovery and Reconciliation" in SKILL.md before deciding the next step.

## Summary (keep current)

- Repository: `{{REPO_NAME}}` (main checkout `{{MAIN_WORKTREE}}`)
- Coordinator thread: `{{COORDINATOR_THREAD}}`
- Dispatch origin: branch `{{DISPATCH_BRANCH}}` @ `{{DISPATCH_SHA}}` (T3 child worktrees are checked out from the coordinator thread's current commit)
- Merge target branch: `{{BASE_BRANCH}}`
- Process tier: `{{TIER}}`
- {{SPEC_LINE}}
- Created: {{CREATED_AT}}
{{LIGHT_PLAN_SECTION}}
## Lanes

Update the matching row immediately after every `delegate_task` return, completion notification, repair message or re-review. `Review round` and `Handoffs` are the only basis for circuit-breaker counts (at most 3 review rounds, at most 4 handoffs without human intervention).

| Lane | Role / model | taskId | childThreadId | Session link | worktreePath | Branch | Latest head | Review round | Handoffs | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

Status values: `Running`, `In review`, `Repairing`, `Passed`, `Merged`, `Reclaimed`, `Cancelled`, `Tripped, awaiting decision`.

## User Approvals

Record the user's exact words and the specific actions they cover; one approval covers only the actions and targets stated.

| Time | User's words | Actions covered | Target (branch / head / path) |
| --- | --- | --- | --- |

## Pending Cleanup

Generated from a `scripts/cleanup-worktrees.mjs` dry run; run `--apply` after user approval and fill the results back into this table.

| Worktree path | Branch | Head | Merge evidence | Approved | Result |
| --- | --- | --- | --- | --- | --- |

## Log

Append-only, never rewritten. Take each line's time from `date '+%F %T'` in the same command; never write times by hand.
