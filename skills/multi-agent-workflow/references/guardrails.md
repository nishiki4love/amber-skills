# Orchestration Guardrails, Failure Circuit Breakers and Inbox Reporting

This file defines six groups of general governance rules for multi-agent collaboration: lane collision avoidance, delegation depth limits, Quality Assurance (QA) and port isolation, failure circuit breakers, inbox reporting and approval red lines, and persisted run state with post-merge cleanup.

## 1. Plan First, Lane Ownership and Parallel Collision Avoidance

Get the plan approved before writing feature code, and when dispatching several read-write tasks concurrently, avoid file conflicts with path ownership and serial locks.

1. **Draft `SPEC.md` in an external directory and get approval before coding (never in Git history)**: except for direct single-file changes of ≤10 lines and light lanes (one lane, at most 3 files, no full-flow trigger; see the [Skill body](../SKILL.md#plan-state-and-lanes), whose plan lives in the Light Plan section of `STATE.md`), the coordinator first drafts `SPEC.md` in a run directory outside the repository (default `~/.config/multi-agent-workflow/runs/<repo-name>/<run-id>/SPEC.md`, or `$MULTI_AGENT_WORKFLOW_HOME/runs/<repo-name>/<run-id>/SPEC.md`), stating the feature goal, files involved, scope of doc and UI copy updates, risks and the verification plan, then pauses for user approval after submitting it. Once approved, `SPEC.md` must never be committed to the product Git repository; split the feature directly into non-overlapping file scopes, and pass the external `SPEC.md` by absolute path in handoff briefs (inline a section summary when a restricted sandbox cannot read paths outside the repository).
2. **`SPEC.md` role interaction and documentation boundaries**: the coordinator exclusively maintains the external `SPEC.md`. Executors (`executor`) read the relevant sections read-only before starting and list the external `SPEC.md` path under `Forbidden Paths`; they must never modify it, and must stop and report to the coordinator immediately if they find they need to deviate from the plan. Reviewers (`reviewer`) verify the goal, file scope, risk mitigations and verification plan item by item against the relevant `SPEC.md` sections. Once the feature passes acceptance, the coordinator writes the new or changed content that landed from `SPEC.md` into `README.md`, `CHANGELOG.md` and the affected UI copy, which keeps temporary task docs out of Git history while keeping the project's formal docs consistent with the code.
3. **One task, one lane**: each dispatch grants the read-write role (default `executor`) non-overlapping `Owned Paths`, and all other paths go explicitly into `Forbidden Paths`.
4. **Global serial lock on the shared contract layer**: any change involving shared types, API contract docs, package dependencies or build and test config is completed and merged into the current baseline on its own first, before starting the business module tasks that depend on it in parallel.
5. **Same-file collisions**: if two started tasks unexpectedly touch the same file, the coordinator immediately cancels the one that started later, and re-dispatches it on the latest baseline after the earlier task merges.

## 2. Runaway, Recursion and Handoff Limit Guardrails

Limit child agents' delegation depth, handoff count and retry behavior to prevent recursive dispatch, endless re-review loops, wasteful polling and unauthorized retries.

1. **Mandatory handoff brief and done-criteria acceptance**: every handoff must use the 7-field handoff brief format defined in [contracts.md](contracts.md); a task is complete only when it passes every acceptance check in its "Done criteria" field.
2. **Hard limits on review rounds and handoffs**: counted per task or per lane, independent review runs at most **3 rounds**; without human intervention, agents hand off to each other at most **4 times** (including implementation dispatch, review, repair re-dispatch, re-review and every other handoff). When either limit is hit, stop automatic flow immediately and report to a human for a decision.
3. **Delegation chain depth limit (`Depth ≤ 1`)**: child agents are by default forbidden from spawning further child agents or calling `delegate_task`. Depth 2 is allowed only when the coordinator explicitly permits it in the brief; unbounded nested delegation is strictly forbidden.
4. **No reverse dispatch**: child agents only hand results, plans or blocker reports back to the coordinator, and never drive the coordinator or sibling child agents.
5. **No polling**: after starting an async `delegate_task`, do not poll `task_status` or use `sleep` or timers to check status; if there is no other independent work, end the current turn and wait for the system's completion notification.
6. **No automatic retry after a human stop**: when the user cancels or interrupts a child task, the coordinator only reports the current state truthfully and must not re-dispatch automatically without confirmation.
7. **Handle small fixes and doc wrap-up directly**: small, well-located fixes of no more than 10 lines found in review (committed on the lane's `worktreePath` and branch), and the post-acceptance wrap-up of syncing landed `SPEC.md` changes into `README.md`, `CHANGELOG.md` and light UI copy, may be done by the coordinator directly with the acceptance gates re-run, without extra unnecessary delegation round trips (if the UI copy changes are large, dispatch them in a separate conflict-free lane).
8. **Send repairs back to the original executor**: substantive fixes required by review get a brief per [templates/repair-followup.md](../templates/repair-followup.md) and are sent with `t3_thread_send` to the original executor's `childThreadId`, which keeps committing on the original worktree and branch and returns a new head; this counts as 1 handoff. A new `delegate_task` checks out a fresh worktree from the coordinator's current commit and cannot see the original branch's changes, so dispatch a replacement only when the original executor is unavailable, and the replacement's first step must create a branch from the reviewed head (`git switch -c <original-branch>-r<N> <reviewed-head>`).

## 3. Isolation, Port Allocation and QA Verification

Read-write tasks must be verified inside isolated worktrees on dedicated ports, with real command output attached as proof of delivery.

- **Git worktree isolation**: every write delegation uses `isolation: "worktree"` to keep branches and working trees isolated.
- **Avoid port and external state conflicts**:
  - For parallel preview QA, assign each child task involving HTTP, Web or UI its own non-conflicting port (for example `3101` to `3119`, or ephemeral port `0`); never assume default dev ports (such as `3000`, `5173`, `8080`) are free.
  - If the project depends on a database or external services, follow the project's own conventions and use an isolated database, separate schema or mock environment so concurrent tests do not pollute each other.
- **Browser self-check flow (when the change involves Web, HTTP or UI)**:
  1. Start an isolated single-port server on the assigned port.
  2. Call `preview_status` first, then `preview_open` to open the page on that port.
  3. Perform real page navigation, form input and interaction, and verify state with `preview_snapshot` or `preview_evaluate`.
  4. After verifying, close the preview tabs you opened and stop the temporary server to free the port.
- **Evidence discipline**: report only commands actually run in the corresponding worktree, and paste the last 20 lines of test output verbatim.
- **Read-only roles are verified, not trusted**: `delegate_task` has no read-only mode, and a narrower `runtimeMode` only pauses for human approval. Before every read-only dispatch, record a fingerprint of each reachable checkout per [Read-Only Guard](operations.md#read-only-guard); before accepting the delivery, recompute and compare it. Files ignored by `.gitignore` (build output, caches) do not count.
- **Pull Request (PR) and merge flow**:
  - **No remote repository**: after the isolated worktree branch passes the acceptance gates, the review role (default `reviewer`) gives a `PASS` verdict, then report through the inbox and merge into the main branch with the user's consent.
  - **GitHub remote bound**: create a PR for each delivery branch and immediately call `link_pull_request`, call `watch_pull_request` as needed to follow checks until all pass, and merge with the user's consent.
  - **Post-merge cleanup**: after a branch merges, the coordinator settles child sessions, dry-runs and requests approval per [Post-Merge Cleanup](operations.md#post-merge-cleanup).

## 4. Failure Circuit Breaker and Recovery Runbook

On timeouts, conflicts, rate limits or tool errors, handle them with the circuit-breaker rules below to avoid endless retries.

| Failure | Trigger | Mandatory action |
| --- | --- | --- |
| **Preview timeout** | `preview_open`, `preview_navigate` or `preview_wait_for` times out twice in a row | Stop retrying the preview; finish the automated tests, save the current screenshot and report the error verbatim |
| **Task timeout** | A child task runs over 25 minutes without delivering | Cancel it with `task_cancel`, narrow the task scope with clear boundaries and re-dispatch |
| **Review round limit hit** | A task or lane has completed 3 review rounds and still fails | Stop automatic repair and re-review, summarize the findings of all 3 rounds, what changed and the points of disagreement, and put it in the inbox for a human decision |
| **Unattended handoff limit hit** | A task or lane has reached 4 cumulative handoffs without human intervention | Trip the breaker and pause immediately, stop dispatching the next round of child tasks, and output an inbox report asking for human confirmation before continuing |
| **Same-file conflict** | Two active sessions edit the same file | Cancel the session that started later, and re-dispatch on the latest baseline after the earlier session merges |
| **Original executor unavailable** | After a repair message is sent, the original child session errors, hits a rate limit or is cancelled by the user | If the user cancelled, report only and do not re-dispatch; otherwise dispatch a replacement read-write task whose brief's first step creates a `<original-branch>-r<N>` branch from the reviewed head, and record the replacement reason in `STATE.md` |
| **Read-only role wrote files** | The read-only guard fingerprint changed | Reject the delivery and its verdict, log the reported changes in `STATE.md`, do not revert or clean anything without approval, and list it under **Failed / Blocked**; a re-review is a fresh `delegate_task` and counts as 1 handoff |
| **Light lane outgrows its tier** | Scope exceeds one lane or 3 files, or hits a full-flow trigger | Stop dispatching, draft `SPEC.md` from the Light Plan and wait for approval of the full flow |
| **Context compaction or session interruption** | The coordinator loses lane details, or a new session takes over the run | First reconcile `STATE.md` with the actual state per [Recovery and Reconciliation](operations.md#recovery-and-reconciliation), then decide whether to dispatch |
| **Provider rate limit or outage** | Quota exhausted, throttled or Provider unavailable | Only within the bounds of user authorization and what the runtime allows, switch explicitly along `fallbacks` in the effective `team.json` and re-dispatch (never switch to a Provider in `providers.disabled`), and record the reason in the report; when beyond authorization, stop switching and list it under the inbox's "Waiting" section for instructions |
| **Any stage fails** | Build, test, review or tool call errors | State the failed stage, the actual error and the next repair step in the report |

## 5. Inbox Reporting, Scheduled Tasks and Approval Red Lines

Report every milestone delivery in the inbox format, and strictly observe the approval boundaries that must never be crossed.

### 5.1 Inbox Report Format

Every report to the user contains the following three sections, with the verbatim `link` of each child session involved:

```markdown
### Done

- your_completed_task_summary (session: child_thread_link; acceptance passed, with a summary of the last 20 lines of test output)

### Waiting / Needs approval

- your_pending_approval_item
- Pending cleanup: `your_worktree_path` (branch `your_branch`, head merged into `main`)

### Failed / Blocked

- failure_stage_error_and_next_step (write "None" if there are none)
```

### 5.2 Recurring Tasks and Multi-Machine Scaling

Recurring checks and cross-machine collaboration go through T3's native scheduling and environment links, not static memory.

- **Recurring tasks**: inspections, regression smoke tests, stale worktree cleanup reminders (run `scripts/cleanup-worktrees.mjs --scan` for a read-only report) and similar periodic work are handed to T3 scheduled tasks (`schedule_task`) when `orchestrator_capabilities` reports `features.scheduledTasks`; otherwise list them under **Waiting** for the user.
- **Multi-machine scaling**: when several devices are connected, use `t3_environment_links` to see linked environments, and assign heavy builds or system-specific tasks based on each device's strengths.

### 5.3 Approval Red Lines

Before any of the following actions, explicit user consent is required:

- Changing `.env*` environment files (such as `.env`, `.env.local`, `.env.production`)
- Running or changing data, database or config migrations
- Changing CI/CD config files (such as `.github/workflows/*`, `.gitlab-ci.yml`, build pipeline config)
- Installing or upgrading dependencies (changing dependency manifests or lockfiles)
- `git push` to a remote repository
- Merging branches into the main branch (such as `main` or `master`)
- Deleting branches, files, projects or external resources
- Incurring extra costs or changing paid subscriptions

In addition, never ask for API keys, tokens, passwords or other secrets in chat; when truly necessary, use only T3 `request_secret`.

## 6. Persisted Run State and Post-Merge Cleanup

Dispatch, repair and cleanup within a session all go by `STATE.md` in the run directory, so lanes are not lost or dispatched twice after context compaction.

- **Location and creation**: `STATE.md` sits with `SPEC.md` in the run directory outside the repository, and is created from [templates/run-state.md](../templates/run-state.md) per [Run Directory and STATE.md](operations.md#run-directory-and-statemd), never overwritten if it already exists; the coordinator maintains it exclusively and never commits it to Git.
- **When to update**: update the lane table immediately after every dispatch, completion notification, repair message, re-review, merge and cleanup; the log is append-only, with time taken from `date` in the same command.
- **Circuit-breaker counters**: review rounds and handoff counts come only from `STATE.md`, never from memory.
- **Recovery reconciliation**: after context compaction or a session switch, read `STATE.md` first and check the actual state of child sessions and worktrees, update it to match reality, then continue.
- **Cleanup boundaries**: only reclaim lane worktrees and their branches whose head has merged into the target branch (ancestor, rebase, squash, or a PR confirmed merged) and whose working tree is clean; T3-managed worktrees additionally need their owning session finished and settled per `--thread-state`; never use `--force`; the main checkout and the coordinator's own worktree are never reclaimed; leftovers found by `--scan` are only reported, and acted on only after the user names them.
