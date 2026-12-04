# Handoff Brief Spec and Contract Templates

Every `delegate_task` call or cross-role handoff uses the [seven-field brief](../templates/handoff-brief.md) to freeze the recipient model, role, goal, context, done criteria, prohibitions and deliverables. The coordinator accepts work against every "Done criteria" item in the brief, and checks review rounds and handoff counts per the [Skill body](../SKILL.md#permissions-and-circuit-breakers).

## Choosing a Template

Prefer the `contractTemplate` assigned to the role in the effective `team.json`, for example a dedicated template under `.multi-agent-workflow/contracts/`. Custom templates use the same seven-field structure. When none is configured, choose a built-in template by responsibility.

| Scenario | Template |
| --- | --- |
| Read-write implementation | [Isolated worktree implementation](../templates/contract-implementation.md) |
| Independent review or audit | [Read-only review](../templates/contract-review.md) |
| Root-cause research or architecture analysis | [Read-only research](../templates/contract-research.md) |
| Substantive fix sent back to the original executor | [Review repair follow-up](../templates/repair-followup.md) |
| Other handoffs | [General brief](../templates/handoff-brief.md) |
