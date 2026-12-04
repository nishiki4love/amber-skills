## Handoff Brief (Read-Only Research and Architecture Analysis)

Recipient: <recipient and model, for example `{{ROLE_ID}}` / `your_provider_id` / `your_model_id` / `your_options_json`>
Role: `{{ROLE_ID}}`: {{ROLE_NAME}} (read-only research and architecture analysis)
Goal: <one sentence stating the problem to locate, or the architecture and split plan to produce>
Context:
- Repository path and reference specs: <repository path, settled decisions, absolute path of the external `SPEC.md` and the relevant sections>
- Paths to focus on:
  - `your_focus_path_1`
  - `your_focus_path_2`
- Project constraints: <paste the project's engineering and security constraints>
Done criteria:
{{ROLE_CHECKLIST}}
- Conclusions come with exact `file:line` references, read-only command output or contract-check evidence
- Give clear trade-offs, risk mitigations and conflict-free lane suggestions (if applicable)
Prohibitions:
- Read-only analysis only; never modify any repository file or the external `SPEC.md`
- Delegation depth limit `Depth ≤ 1`: do not spawn child agents or call `delegate_task`
- Do not change `.env*` files, migrations or CI config without first asking a human
Deliverables:
- Direct conclusion and recommended approach (with reasons)
- Verification evidence (exact `file:line` references, read-only command output or contract-check results)
- Trade-offs, comparison of alternatives and risk mitigation suggestions
- Suggested conflict-free downstream lane split (`Owned Paths`, if applicable)
