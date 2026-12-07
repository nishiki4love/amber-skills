# Orchestration Guardrails, Failure Circuit Breakers and Inbox Reporting

Details the coordinator reads on demand: QA and port isolation, the failure runbook and the inbox format. Plan-first, lane ownership, delegation limits, approval red lines and the `STATE.md` ledger are defined once in [SKILL.md](../SKILL.md).

## 1. Isolation, Port Allocation and QA Verification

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
- **Pull Request (PR) and merge flow**:
  - **No remote repository**: after the isolated worktree branch passes the acceptance gates and, when independent review applies to its tier, the review role gives a `PASS` verdict, report through the inbox and merge into the main branch with the user's consent.
  - **GitHub remote bound**: create a PR for each delivery branch and immediately call `link_pull_request`, call `watch_pull_request` as needed to follow checks until all pass, and merge with the user's consent.
  - **Post-merge cleanup**: after a branch merges, the coordinator settles child sessions, dry-runs and requests approval per [Post-Merge Cleanup](operations.md#post-merge-cleanup).

## 2. Failure Circuit Breaker and Recovery Runbook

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

## 3. Inbox Reporting and Scheduled Tasks

Report every milestone delivery in the inbox format.

### 3.1 Inbox Report Format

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

### 3.2 Recurring Tasks and Multi-Machine Scaling

Recurring checks and cross-machine collaboration go through T3's native scheduling and environment links, not static memory.

- **Recurring tasks**: inspections, regression smoke tests, stale worktree cleanup reminders (run `scripts/cleanup-worktrees.mjs --scan` for a read-only report) and similar periodic work are handed to T3 scheduled tasks (`schedule_task`) when `orchestrator_capabilities` reports `features.scheduledTasks`; otherwise list them under **Waiting** for the user.
- **Multi-machine scaling**: when several devices are connected, use `t3_environment_links` to see linked environments, and assign heavy builds or system-specific tasks based on each device's strengths.
