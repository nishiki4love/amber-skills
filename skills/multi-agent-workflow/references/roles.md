# Multi-Agent Workflow Role Catalog and Exact Model Bindings

This catalog summarizes the 3 roles in the current team config (`coordinator`, `executor`, `reviewer`), their model bindings, permission and isolation boundaries and fallback chains, for the coordinator to check before dispatching tasks.

> This document is generated from the built-in default config `config/team.default.json` with `init.mjs --sync-skill-roles`. The effective config on a machine may differ; check it with `init.mjs --show-roles`.

Current team config summary:

- **Enabled Providers**: `antigravity`, `codex`, `claudeAgent`
- **Coordinator role**: `coordinator`
- **Default review role**: `reviewer`

> Before the first delegation in each new thread, call `orchestrator_capabilities` once to check the Providers, model IDs and option keys available on this machine. When the preferred Provider is unavailable, signed out or rate-limited, switch explicitly along the fallback chain only within the bounds of user authorization and what the runtime allows, and note the reason in the report.

## 1. Role Catalog

The table below lists each role's trigger conditions, exact model bindings, isolation level and explicit fallback order.

| roleId | Name | When to invoke (description) | Primary models (exact bindings) | Reasoning policy | Isolation and permissions | Explicit fallback chain |
| --- | --- | --- | --- | --- | --- | --- |
| `coordinator` | Coordinator | First picks the process tier (direct, light lane or full flow). In the full flow, exclusively maintains SPEC.md in a run directory outside the repository (never committed to Git history): first drafts SPEC.md (feature goal, files involved, scope of doc and UI copy updates, risks and verification plan), then pauses after submitting the plan until the user approves; once approved, passes the external SPEC.md by absolute path, splits the feature into non-overlapping file scopes and dispatches multiple instances in parallel, and owns lane collision avoidance, organizing independent review (substantive fixes go back to the original executor), acceptance summaries and merge coordination; records lane status in STATE.md in the same directory and reclaims worktrees and branches after merge; once the feature passes acceptance, syncs the new or changed features from SPEC.md into README.md, CHANGELOG.md and the affected UI copy; touches other product code personally only for direct single-file changes of ≤10 lines not worth a handoff; a light lane (one lane, at most 3 files, no full-flow trigger) keeps its plan in STATE.md instead of SPEC.md. | 1. `antigravity` → `gemini-4-carbon`, `options: {"thought_level":"high"}`<br>2. `codex` → `gpt-6.2-astra`, `options: {"reasoningEffort":"high"}` | Default high; raise to xhigh / max for complex architecture splits or hard problems. | delegateRole: `general`<br>isolation: `shared`<br>permissions: `orchestrate` | None |
| `executor` | Parallel Executor | Can be dispatched by the coordinator as multiple parallel instances; handles feature development, multi-file refactors, module implementation, test coverage, doc sync and review fixes inside an isolated worktree; reads the relevant sections of the external SPEC.md read-only before starting, never modifies SPEC.md or commits it into the Git repository, and reports to the coordinator immediately when it must deviate. | 1. `antigravity` → `gemini-4-neon`, `options: {"thought_level":"high"}`<br>2. `codex` → `gpt-6.2-sol`, `options: {"reasoningEffort":"high"}`<br>3. `claudeAgent` → `claude-opus-5-5`, `options: {"effort":"high"}` | Default high; raise to xhigh / max for complex modules or difficult fixes. | delegateRole: `implementation`<br>isolation: `worktree`<br>permissions: `read-write`<br>review: `reviewer` | `antigravity` → `claude-opus-5-5`, `options: {"thought_level":"high"}` |
| `reviewer` | Independent Reviewer | Enforces write-review separation: using the relevant sections of the external SPEC.md as the baseline, independently reviews core and high-risk deliveries read-only in a fresh context (goal alignment, diff, file scope, risk mitigations, verification plan and test quality), and can also give read-only security or architecture second opinions. | `codex` → `gpt-6.2-sol`, `options: {"reasoningEffort":"ultra"}` | Review defaults to ultra (high / xhigh is fine for light docs or small changes). | delegateRole: `review`<br>isolation: `shared`<br>permissions: `read-only` | 1. `codex` → `gpt-6.2-astra`, `options: {"reasoningEffort":"ultra"}`<br>2. `antigravity` → `gemini-4-neon`, `options: {"thought_level":"xhigh"}` |

## 2. Main Session and Model Selection

Follow these selection rules when dispatching tasks and scheduling parallel instances:

- **The main session is `coordinator`**: when `multi-agent-workflow` is triggered, the current main session takes on coordination by default (an agent cannot change its own main session model at runtime). To strictly use the recommended coordinator model, switch the main session model manually, or set `modelSelection` via `t3_thread_launch` when the user explicitly asks for a new top-level session.
- **Balance across the target model pool**: when a role has several `targets` (such as parallel `executor`s), rotate parallel dispatches across the targets based on task characteristics and quota.

## 3. `delegate_task` Standard Call Examples

Before starting a child task for a delegatable role, check these general constraints:

- Code-writing roles (`permissions: "read-write"`) always use `isolation: "worktree"` and `mode: "async"`; read-only roles use `isolation: "shared"` or `isolation: "worktree"`.
- Every new review or re-review starts a fresh `delegate_task`; never use `t3_thread_send` to have the original implementer review or re-review its own work.
- Substantive fixes required by review are sent with `t3_thread_send` to the original executor's `childThreadId` (per `templates/repair-followup.md`), which keeps committing on the original worktree and branch; append a log line to `STATE.md` in the run directory after dispatch, repair and re-review.
- `clientRequestId` uses a semantic unique key, for example `<repo>-<feature>-executor-r1`.

### Role `executor` (Parallel Executor: antigravity / gemini-4-neon (thought_level="high"))

This payload starts an async task on `executor`'s preferred model; fill the `task` field with a frozen contract written from `contract-implementation.md`:

```json
{
  "task": "your_frozen_contract_from_contract-implementation.md",
  "isolation": "worktree",
  "mode": "async",
  "role": "implementation",
  "clientRequestId": "team-task-executor-r1",
  "target": {
    "providerInstanceId": "antigravity",
    "model": "gemini-4-neon",
    "options": {
      "thought_level": "high"
    }
  }
}
```

### Role `reviewer` (Independent Reviewer: codex / gpt-6.2-sol (reasoningEffort="ultra"))

This payload starts an async task on `reviewer`'s preferred model; fill the `task` field with a frozen contract written from `contract-review.md`:

```json
{
  "task": "your_frozen_contract_from_contract-review.md",
  "isolation": "shared",
  "mode": "async",
  "role": "review",
  "clientRequestId": "team-task-reviewer-r1",
  "target": {
    "providerInstanceId": "codex",
    "model": "gpt-6.2-sol",
    "options": {
      "reasoningEffort": "ultra"
    }
  }
}
```

## 4. Role-Specific Checklists

When dispatching a role, merge its checklist items into the acceptance or review section of the frozen task contract.

### `coordinator` (Coordinator)

- Pick the process tier first: direct (one file, ≤10 lines), light lane (one lane, ≤3 files, no full-flow trigger, plan in STATE.md) or full flow
- In the full flow, draft SPEC.md in a run directory outside the repository (never in Git history), stating the feature goal, files involved, scope of doc and UI copy updates, risks and verification plan
- Pause after submitting the plan, and wait for user approval before writing feature code
- Once approved, pass the external SPEC.md by absolute path in the handoff brief (attach a section summary for restricted sandboxes), and split and dispatch the feature by non-overlapping file scopes (Owned Paths)
- Record a read-only guard fingerprint before every read-only dispatch and compare it before accepting the delivery
- Once the feature passes acceptance, update or coordinate the wrap-up of the affected README.md, CHANGELOG.md and UI copy against the external SPEC.md, and re-run the mandatory acceptance gates when code copy changes

### `executor` (Parallel Executor)

- Read the relevant sections of the external SPEC.md before starting; stop and report to the coordinator immediately if the plan must be deviated from, and never modify SPEC.md or commit it into the Git repository
- Keep changes strictly within Owned Paths and never touch Forbidden Paths (including the external SPEC.md path)
- Run the project's mandatory acceptance commands in the current worktree and paste the last 20 lines of output verbatim
- For Web/HTTP/UI changes, complete the preview self-check on the assigned port, then stop the server and close the tab

### `reviewer` (Independent Reviewer)

- Against the external SPEC.md: check item by item that the implementation meets SPEC.md's feature goal, file scope, risk mitigations and verification plan
- Scope discipline: confirm changes stay strictly within Owned Paths with no extra edits (SPEC.md not modified or accidentally committed into the Git repository)
- Correctness and edge cases: check contract consistency, error handling, edge conditions and regression risk
- Security and engineering invariants: check the project's red lines and security boundaries one by one
- Test quality: confirm tests are deterministic, reproducible offline and have assertions that meaningfully cover the change

> If the current runtime does not expose the `delegate_task` MCP tool directly but `T3_ACP_MCP_NODE` is set, start it via `acp-mcp-call delegate_task '<json>'` per T3 Code rules.
