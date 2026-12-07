---
name: multi-agent-workflow
description: Configure team roles and models in T3 Code, and coordinate worktree delegation, independent review and inbox-style delivery. Use for team configuration or for tasks that explicitly ask for T3 team collaboration.
---

# Multi-Agent Workflow

Handles team configuration, T3 delegation with independent review, and resuming and reporting on existing runs. Solo implementation, ordinary code review and general progress questions proceed as the original task. The current main session is the coordinator (`defaults.coordinatorRoleId`); only when the user asks for a new top-level session, pick its model with `modelSelection` on `t3_thread_launch`.

These rules take precedence over examples, role templates and references inside the Skill. User authorization, project constraints and T3 runtime limits apply to every action. Read a reference only when its step comes up.

## Setup

- `node <skill-dir>/scripts/init.mjs --inspect --json` prints the effective config (the user-global `team.json` merged with the project overlay `.multi-agent-workflow/team.json`) and is authoritative. `<skill-dir>` is this Skill's directory; scripts run from the target project root. To initialize, change models or manage roles, read [Configuration and Maintenance](references/operations.md#configuration-and-maintenance). Sample `delegate_task` payloads: [roles.md](references/roles.md#3-delegate_task-standard-call-examples) or `init.mjs --show-roles`.
- Call `orchestrator_capabilities` once per thread before the first delegation, and again after an error or a Provider change. T3 tools may be lazy-loaded: load them (for example with ToolSearch) and actually call one before concluding a capability is missing. Without `delegate_task` or a shell, switch to chat mode and give an execution plan and code suggestions for the user to run.
- Gate optional steps on the result's `features`: `scheduledTasks` for `schedule_task`, `cancellation` for `task_cancel`, `threadManagement` for `t3_thread_organize`. When a flag is false or missing, skip the step and list it under **Waiting / Needs approval**.
- Match tasks to roles by `description`, `kind` and `permissions`; read-write implementation prefers a matching specialist, otherwise `executor`. Bind Provider, model and `options` from `targets`, spread parallel lanes across the pool, and switch along `fallbacks` only within user authorization and runtime limits, recording the reason. Never use a Provider in `providers.disabled`.

## Permissions and Circuit Breakers

- Modifying `.env*`, running or changing data, database or config migrations, changing CI/CD, installing or upgrading dependencies, `git push`, merging into the main branch, deleting resources, incurring costs or changing paid subscriptions all require explicit approval covering the specific action and target. Obtain secrets only through `request_secret`.
- Child roles execute only what the brief says and deliver back to the coordinator; they never dispatch in reverse or delegate further (`Depth ≤ 1`, unless higher-level rules allow Depth 2 and the brief permits it).
- Per task or lane: at most 3 review rounds and, without human intervention, at most 4 handoffs (dispatch, review, repair message, replacement and re-review each count; the first dispatch is 1). When a limit is hit, pause, record what was received and escalate. Tasks the user cancelled or interrupted are re-dispatched only after confirmation.
- Async tasks follow the `next` returned by T3. Never poll `task_status`, `sleep` or use timers; with no other independent work, end the turn and wait for the notification.

## Process Tier

1. Before splitting work, read project conventions and extract the acceptance commands, module boundaries, security invariants and how to start a preview (fall back to the project manifest). For complex root causes or security architecture questions, do a read-only analysis first.
2. Pick the tier first and record it in `STATE.md`:
   - **Direct**: a single file, no more than 10 lines. The coordinator implements and verifies it; no run directory, no independent review.
   - **Light lane**: one read-write lane touching at most 3 files, with no full-flow trigger. Create the run directory and `STATE.md` per [Run Directory and STATE.md](references/operations.md#run-directory-and-statemd), fill its **Light Plan** (goal, files, done criteria, verification) and show it to the user. A request that names the exact change and says to go ahead counts as approval; otherwise wait for a one-line confirmation. The brief inlines the plan.
   - **Full flow**: everything else. Draft `SPEC.md` (goal, files, doc and UI copy scope, risks, verification plan) in the same run directory, then pause for explicit approval before writing feature code or dispatching read-write work.
   - Full-flow triggers, any one of which rules out the light lane: more than one lane or parallel work; shared types or API contracts; dependency manifests or lockfiles; build, test or CI config; migrations or `.env*`; authentication, authorization, secrets or other security-sensitive code; public API or data format changes. If a light lane outgrows its limits, stop dispatching, draft `SPEC.md` and get approval for the full flow.
3. Full flow lanes get non-overlapping `Owned Paths`; `Forbidden Paths` lists everything else plus the external `SPEC.md`. Shared types, API contracts, dependencies and build or test config merge serially into the baseline before dependent lanes start. On a same-file conflict, cancel the later task and re-dispatch it after the earlier one merges.
4. The run directory is `~/.config/multi-agent-workflow/runs/<repo-name>/<run-id>/` (`MULTI_AGENT_WORKFLOW_HOME` overrides the root), one run-id per requirement. `SPEC.md` and `STATE.md` live there, are maintained only by the coordinator and never go into Git.
5. `STATE.md` is the single ledger and the only source of circuit-breaker counts. After every dispatch, pickup, review, repair, merge, approval and cleanup, append one line with the [append recipe](references/operations.md#appending-to-statemd); never rewrite earlier lines.
6. When continuing a run, after context compaction or a session switch, reconcile per [Recovery and Reconciliation](references/operations.md#recovery-and-reconciliation) before dispatching; never re-dispatch a lane that is still running.

## Handoff

- Every handoff uses the [seven-field brief](templates/handoff-brief.md) with the template chosen per [contracts.md](references/contracts.md): goal, path boundaries, the role `checklist`, checkable done criteria and the evidence to return. When a preview is involved, give the dedicated port and start command.
- Full flow briefs pass the absolute path of `SPEC.md` and the relevant sections (inline a summary when the sandbox cannot read it); light lane briefs inline the Light Plan. Executors read it read-only and stop and report if they need to deviate.
- `delegate_task`: `role` from the role's `delegateRole`, Provider, model and options frozen into `target`, a semantic unique `clientRequestId`. Read-write tasks use `isolation: "worktree"` and `mode: "async"`; read-only tasks use the role's isolation, and the brief names the worktree and head to inspect.
- T3 has no read-only child mode (narrower `runtimeMode` values only pause for approval). Wrap every read-only dispatch in the [Read-Only Guard](references/operations.md#read-only-guard); any fingerprint change rejects the delivery, restores nothing and goes under **Failed / Blocked**.

## Review and Repair

- Independent review applies by tier:
  - **Full flow**: deliveries from roles with `requiresReview: true`, plus any delivery touching core or security-sensitive code, get a read-only review from `reviewRole` (or `defaults.defaultReviewRoleId`).
  - **Light lane and direct**: no independent review by default. The coordinator reads the diff against the plan and runs the gates itself. Dispatch a reviewer only when the user asks for one or the coordinator's own check leaves a risk it cannot settle; a diff that hits a full-flow trigger switches the run to the full flow instead.
- Every review or re-review is a fresh `delegate_task`. A re-review states the previously reviewed head, the blockers and the new head, and covers only those blockers plus the diff between the heads.
- Fixes of no more than 10 lines: the coordinator commits them on the lane's worktree and branch and re-runs the gates. Substantive fixes follow the [repair brief](templates/repair-followup.md) and go by `t3_thread_send` to the original executor's `childThreadId`; log the new `taskId` and head. Dispatch a [replacement executor](references/operations.md#replacement-executor) only when the original cannot continue and continuing is approved. Handle timeouts, rate limits and other failures per the [failure runbook](references/guardrails.md#2-failure-circuit-breaker-and-recovery-runbook).

## Acceptance, Reporting and Cleanup

- Accept against the brief's done criteria: actual commands and exit status in the lane's worktree, the last 20 lines of test output verbatim, preview evidence per [Isolation and QA](references/guardrails.md#1-isolation-port-allocation-and-qa-verification), and any required review `PASS`. Close tabs you opened and stop temporary servers.
- After acceptance, sync what landed from `SPEC.md` into `README.md`, `CHANGELOG.md` (or the project's equivalent) and affected UI or CLI copy; large copy changes get their own lane after the feature lanes merge. Re-run gates after any change.
- Deliver within the authorized scope per the [PR and merge flow](references/guardrails.md#1-isolation-port-allocation-and-qa-verification). Link PRs per T3 rules, use `watch_pull_request` when follow-up is needed, and report each child session `link` verbatim.
- Report in the [inbox format](references/guardrails.md#31-inbox-report-format): **Done** (only tasks meeting every done criterion, docs and copy updated), **Waiting / Needs approval** (approvals, breaker trips, pending cleanups) and **Failed / Blocked** (actual error, stage, next step).
- Clean up a lane only after its merge is confirmed, per [Post-Merge Cleanup](references/operations.md#post-merge-cleanup): settle finished child sessions, dry-run, get approval, then apply exactly the approved items. Recurring tasks and cross-machine work go through the [T3 operations](references/guardrails.md#32-recurring-tasks-and-multi-machine-scaling) for them.
