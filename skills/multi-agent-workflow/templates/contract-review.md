## Handoff Brief (Independent Read-Only Review)

Recipient: <recipient and model, for example `{{ROLE_ID}}` / `your_provider_id` / `your_model_id` / `your_options_json`>
Role: `{{ROLE_ID}}`: {{ROLE_NAME}} (independent read-only review, round <1/2/3> of at most 3)
Goal: <one sentence stating the review goal; give a PASS or CHANGES_REQUESTED verdict>
Context:
- Review target: branch `your_branch` / commit `your_commit_sha` / worktree `your_worktree_path`
- Original requirements and specs: <repository path, original goal, Owned Paths, settled decisions, absolute path of the external `SPEC.md` and the relevant sections (light lane: the inlined Light Plan)>
- Implementer's self-test summary: <paste the acceptance commands, exit status and test output summary reported by the implementer>
Done criteria:
- Using the relevant sections of the external `SPEC.md` as the baseline, check item by item that the implementation delivers the feature goal, file scope, risk mitigations and verification plan
{{ROLE_CHECKLIST}}
- Check the project's security and engineering invariants one by one: <paste the project's security and engineering invariants>
- Verify the implementer's delivery meets every acceptance check in the original brief's "Done criteria"
- Give a clear verdict with a reproducible read-only verification record
Prohibitions:
- Read-only review only; never modify any repository file or the external `SPEC.md`. The coordinator snapshots every checkout you can reach and verifies it after delivery; any write (including untracked files that are not gitignored) rejects the review
- Delegation depth limit `Depth ≤ 1`: do not spawn child agents or call `delegate_task`
- Do not change `.env*` files, migrations or CI config without first asking a human
Deliverables:
- Review verdict: `PASS` or `CHANGES_REQUESTED`
- Issue list: by severity (`[BLOCKER]` / `[MAJOR]` / `[MINOR]` / `[NIT]`), with exact `file:line`, the `SPEC.md` clause deviated from (if any) and a concrete fix
- Verification record: read-only check commands actually run and an output summary
