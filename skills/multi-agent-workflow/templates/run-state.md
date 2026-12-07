# Run State: {{RUN_ID}}

<!-- Filled in by the coordinator per "Run Directory and STATE.md" in references/operations.md: replace every double-brace placeholder, keep or delete the light-only block, then delete this comment. -->

Lives with `SPEC.md` in the run directory outside the repository, is maintained only by the coordinator and is never committed to Git. After context compaction or a session switch, reconcile per "Recovery and Reconciliation" in references/operations.md before deciding the next step.

## Summary

Written once at creation. Later changes (tier switch, SPEC approval) go into the log.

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

## Log

Append-only and always the last section: add lines with the append recipe in references/operations.md and never edit earlier ones. One line per event:

`- <time> | <lane, or - for run-level events> | <event> | <key=value ...> | <note>`

- Lane lines carry `status=`, `round=`, `handoffs=` and the latest `task=` and `head=`. A lane's last line with `status=` is its current state and the only source of circuit-breaker counts (at most 3 review rounds, at most 4 handoffs without human intervention).
- The `dispatched` line also records `role=`, `model=`, `thread=` (the `childThreadId`), `worktree=` and `branch=`, with the verbatim session `link` as its note.
- Status: `Running`, `In-review`, `Repairing`, `Passed`, `Merged`, `Reclaimed`, `Cancelled`, `Tripped`.
- Events: `dispatched`, `picked-up`, `review-dispatched`, `review-pass`, `review-fail`, `repair-sent`, `replaced`, `merged`, `cleanup-candidate`, `reclaimed`, `cancelled`, `tripped`; `guard-before` and `guard-after` for the Read-Only Guard; run-level `approval` (note: the user's exact words and the actions and targets covered), `tier`, `spec-approved` and `note`.
- Values contain no spaces or `|`; free text goes in the note, without `|`.

