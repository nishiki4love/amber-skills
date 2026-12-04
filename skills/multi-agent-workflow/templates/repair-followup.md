## Handoff Brief (Review Repair, Sent Back to the Original Executor)

Recipient: <original executor `{{ROLE_ID}}`, sent with `t3_thread_send` to its `childThreadId`; model unchanged from the original task>
Role: `{{ROLE_ID}}`: {{ROLE_NAME}} (review repair on the original worktree and branch, repair <1/2>)
Goal: <one sentence stating the result after the repair, and return a new head>
Context:
- Original worktree and branch: `your_worktree_path` / `your_branch`; keep committing here, do not create a new worktree
- Reviewed head: `your_reviewed_head_sha` (review round <N>, review session: `reviewer_child_thread_link`)
- Accepted issues (fix each one):
  - `[BLOCKER]` `file:line`: <issue and fix direction>
- Rejected issues and reasons (no change needed): <write "None" if there are none>
- New user decisions: <write "None" if there are none>
- Absolute path of the external `SPEC.md` and the relevant sections: <same as the original brief>
Done criteria:
- All accepted issues are fixed, without expanding beyond Owned Paths
- Run `your_mandatory_gate_command` in the current worktree; exit code is `0` and all tests pass
- The fix is committed and the working tree is clean (`git status --porcelain` prints nothing)
Prohibitions:
- Never modify paths outside Owned Paths or the external `SPEC.md`; if the fix must deviate from `SPEC.md`, stop immediately and report to the coordinator
- Never declare the review passed yourself or re-review your own fix; the coordinator dispatches a fresh review task for the re-review
- Delegation depth limit `Depth ≤ 1`: do not spawn child agents or call `delegate_task`
- Do not change `.env*` files, migrations or CI config without first asking a human
- Without explicit user consent, do not install or upgrade dependencies, `git push`, merge into the main branch, delete unrelated files or incur costs
Deliverables:
- New head SHA and `git diff --stat your_reviewed_head_sha..HEAD`
- Fix location for each accepted issue (`file:line`)
- Commands actually run, exit status and the last 20 lines of test output (pasted verbatim)
- Open risks or blockers (write "None" if there are none)
