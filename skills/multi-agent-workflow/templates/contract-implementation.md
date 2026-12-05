## Handoff Brief (Read-Write Implementation)

Recipient: <recipient and model, for example `{{ROLE_ID}}` / `your_provider_id` / `your_model_id` / `your_options_json`>
Role: `{{ROLE_ID}}`: {{ROLE_NAME}} (read-write implementation, isolated worktree)
Goal: <one sentence stating the verifiable result to deliver this time>
Context:
- Repository path and workspace: <repository path, branch or worktree path>
- Settled decisions and specs: <confirmed design decisions, absolute path of the external `SPEC.md` (for example `~/.config/multi-agent-workflow/runs/<repo>/<run-id>/SPEC.md`) and the relevant sections; if the sandbox cannot read external paths, attach a key summary directly. Light lane: paste the Light Plan from `STATE.md` here instead>
- Writable lane (Owned Paths):
  - `your_owned_path_1`
  - `your_owned_path_2`
- Project engineering and security invariants: <extracted from the project's AGENTS.md or code conventions>
- Dedicated preview port (only for Web/HTTP/UI work): port `your_preview_port` (different for each parallel lane), start command `your_single_port_start_command`
Done criteria:
- Read the relevant sections of the external `SPEC.md` (light lane: the inlined Light Plan) before starting; the implementation strictly matches its feature goal, risk mitigations and verification plan
- Functional and edge-case acceptance criteria: <criteria that can be checked one by one>
{{ROLE_CHECKLIST}}
- Run `your_mandatory_gate_command` in the current worktree; exit code is `0` and all tests pass
- (For Web/HTTP/UI work) Verify navigation, interaction and snapshots through T3 preview at `http://127.0.0.1:your_preview_port`, then close the preview tab and stop the local server
Prohibitions:
- Never modify paths outside Owned Paths (Forbidden Paths: the external `SPEC.md` path and `shared_contracts_and_paths_outside_owned_paths`)
- The external `SPEC.md` is maintained exclusively by the coordinator; never modify `SPEC.md` or copy and commit it into the Git repository; if the implementation must deviate from `SPEC.md`, stop immediately and report to the coordinator
- Delegation depth limit `Depth ≤ 1`: do not spawn child agents or call `delegate_task`
- Do not change `.env*` files, migrations or CI config without first asking a human
- Without explicit user consent, do not install or upgrade dependencies, `git push`, merge into the main branch, delete unrelated files or incur costs
Deliverables:
- Change summary and exact paths of modified files
- Commands actually run, exit status and the last 20 lines of test output (pasted verbatim; report only commands actually run in the current worktree)
- Preview and QA evidence (if applicable, including flows verified and console warnings or errors)
- Current branch name, HEAD SHA and PR link (if a remote repository exists)
- Open risks or blockers (write "None" if there are none; otherwise give the actual error and suggested next step)
