![Amber Skills](./assets/banner.jpg)

# Amber Skills

[中文指南](README.md)

**Skills for AI coding agents that turn multi-model collaboration into a bounded, reviewable and recoverable engineering process.**

Each skill lives in its own directory under `skills/` and can be installed on its own.

## Skills

| Skill | Purpose |
| --- | --- |
| [multi-agent-workflow](skills/multi-agent-workflow/SKILL.md) | Configure team roles and models in T3 Code, and coordinate worktree delegation, independent review and inbox-style delivery |

## Multi-Agent Workflow

**The current session acts as coordinator: it writes a plan, then immediately splits the work into non-overlapping lanes, has different models implement them in parallel, and sends each delivery to an independent reviewer.**

![Multi-Agent Workflow](./assets/multi-agent-workflow.jpg)

It activates only for team configuration or when you explicitly ask for T3 team collaboration. Solo implementation, ordinary code review and general progress questions are handled as usual.

### When to Use It

| Scenario | Ask the AI to |
| --- | --- |
| First-time team setup | Read the Providers and models available on this machine, and bind models and fallback chains for the coordinator, executor and reviewer |
| Medium to large features | Draft `SPEC.md`, then split lanes right away by file scope and run several executors in parallel in isolated worktrees |
| Write-review separation | Have another model review read-only in a fresh context, for up to 3 rounds, with fixes sent back to the original executor |
| Resuming after an interruption | After context compaction or a session switch, reconcile `STATE.md` with the actual Git state before continuing |
| Post-merge cleanup | Dry-run and reclaim merged lane worktrees and branches, with your approval before anything runs |

### Getting Started

```text
Initialize this project's team config with multi-agent-workflow.
```

The AI calls `orchestrator_capabilities` to list the available Providers and models, confirms the scope, each role's models and the fallback order with you, then writes `.multi-agent-workflow/team.json`. After that, describe what you need:

```text
Use the multi-agent-workflow team to implement export on the user settings page.
```

### Installation

Run this in your project directory and select your AI tool when prompted. Add `-g` for a user-global install.

```sh
npx skills add nishiki4love/amber-skills --skill multi-agent-workflow
```

To install manually, copy the whole `skills/multi-agent-workflow/` folder, keeping `SKILL.md`, `config/` and `scripts/`. Put it in `.agents/skills/multi-agent-workflow/` for a project, or `~/.agents/skills/multi-agent-workflow/` for your user.

**Requirements**: full orchestration needs T3 Code with `delegate_task` and `orchestrator_capabilities`, plus a shell that can run Node.js. Without them, the skill switches to chat mode and gives you an execution plan and code suggestions to run by hand.

### Team Configuration

Config is merged from two layers:

1. Base layer: the user-global config `$MULTI_AGENT_WORKFLOW_HOME/team.json` (default `~/.config/multi-agent-workflow/team.json`), or the built-in config [config/team.default.json](skills/multi-agent-workflow/config/team.default.json) when there is no global file
2. Project layer: `.multi-agent-workflow/team.json`, applied on top of the base

The project file stores only the roles this project adds, same-id overrides and `excludeRoles` (inherited roles hidden in this project). Global roles are never copied in, so changes to the global config reach every project. A project file with `"inherit": false` is a standalone config that ignores the global one. If an older project file copied the global roles, dry-run `init.mjs --prune-inherited` and add `--write` once you approve.

The built-in config defines three roles:

| Role | Responsibility | Permissions and isolation |
| --- | --- | --- |
| `coordinator` | Drafts the plan, splits lanes, organizes review, acceptance and merges; played by the current main session | `orchestrate` / `shared` |
| `executor` | Implements features, adds tests and handles review fixes in an isolated worktree; can run as several parallel instances | `read-write` / `worktree` |
| `reviewer` | Reviews read-only against `SPEC.md` and returns `PASS` or `CHANGES_REQUESTED` | `read-only` / `shared` |

The models in the built-in config are examples. Run initialization first to bind each role to models actually available on your machine. For more roles, ask the AI to create one with multi-agent-workflow; it also generates a dedicated handoff contract template.

### Three Process Tiers

| Tier | Scope | What happens |
| --- | --- | --- |
| Direct | One file, no more than 10 lines | The coordinator makes and verifies the change, with no run directory |
| Light lane | One lane, at most 3 files, no shared contracts, dependencies, build or CI config, migrations or security-sensitive code | The plan goes into the Light Plan section of `STATE.md` instead of a separate `SPEC.md`, and work starts as soon as it is written. The coordinator checks the diff and runs the gates itself, and dispatches an independent review only when you ask or a risk remains unsettled |
| Full flow | Everything else | Follows the steps below |

If a light lane outgrows its tier, the coordinator drafts `SPEC.md` and moves straight into the full flow.

### A Full Run

1. **Plan first**: the coordinator drafts `SPEC.md` in a run directory outside the repository, covering the goal, files involved, risks and verification plan, then moves on without waiting for your approval.
2. **Split lanes**: work is dispatched by non-overlapping `Owned Paths`. Shared types, dependencies and build config are merged into the baseline serially first.
3. **Independent review**: in the full flow, deliveries from `requiresReview` roles, and any delivery touching core or security-sensitive code, go to the review role, and every review is a fresh task. Every checkout the reviewer can reach gets a git fingerprint before dispatch that is compared afterwards; any write rejects the review. Substantive fixes go back to the original executor, which returns a new head on the original branch.
4. **Acceptance and reporting**: actual commands, exit codes and the last 20 lines of test output are checked. Reports are split into Done, Waiting / Needs approval, and Failed / Blocked.
5. **Merge and cleanup**: merge with your consent, then dry-run, request approval and reclaim the lane worktrees and branches. Merge, rebase and squash merges are all recognized, and a T3-managed worktree is reclaimed only after its child session has finished and been settled.

`SPEC.md` and `STATE.md` live in `~/.config/multi-agent-workflow/runs/<repo-name>/<run-id>/` and never enter Git history. `STATE.md` is the single ledger for lane status and circuit-breaker counters. It is append-only: each event is one line added by a shell command, and a lane's last line is its current state.

### Guardrails

- **Approval red lines**: changing `.env*`, data or database migrations, CI/CD, installing or upgrading dependencies, `git push`, merging into the main branch, deleting resources and incurring costs all need your explicit approval first.
- **Circuit breakers**: each lane gets at most 3 review rounds and, without human intervention, at most 4 handoffs. Hitting a limit pauses the run for your decision.
- **Delegation depth**: child roles cannot delegate further by default (`Depth ≤ 1`) and cannot dispatch work back to the coordinator.
- **No polling**: async tasks wait for T3 system notifications, with no `sleep` or timers.
- **Port isolation**: parallel lanes that touch Web, HTTP or UI each verify previews on their own port.
- **Read-only checks**: T3 has no read-only child mode, and a narrower `runtimeMode` only pauses for approval. Read-only roles are held to it by comparing git fingerprints taken before and after the task; files ignored by `.gitignore` do not count.

### Script Reference

All scripts run from the target project root. `<skill-dir>` is the directory that contains the skill.

| Command | Result |
| --- | --- |
| `node <skill-dir>/scripts/init.mjs --inspect` | Inspect the merged config, each role's source and T3 capabilities |
| `node <skill-dir>/scripts/init.mjs --show-roles` | Print the effective role catalog and `delegate_task` samples without writing a file |
| `node <skill-dir>/scripts/init.mjs --scope global --from-default` | Initialize the global config from the built-in three-role config |
| `node <skill-dir>/scripts/init.mjs --scope project --apply -` | Validate and write the project overlay from stdin |
| `node <skill-dir>/scripts/init.mjs --prune-inherited` | Dry-run removing project entries identical to the global config; add `--write` to apply |
| `node <skill-dir>/scripts/create-role.mjs --apply - --scaffold-contract` | Add a role to the project overlay and generate its contract template; add `--scope global` for every project |
| `node <skill-dir>/scripts/create-role.mjs --list` | List every role in the merged team and where it comes from |
| `node <skill-dir>/scripts/init.mjs --save-capabilities -` | Save an `orchestrator_capabilities` result from stdin as the capabilities snapshot that config validation reads |
| `node <skill-dir>/scripts/run-state.mjs classify-tier --file <path>...` | Classify process tier (`direct`, `light`, `full`) from touched files and sensitive paths |
| `node <skill-dir>/scripts/run-state.mjs init --run-id <id> --tier <light\|full>` | Initialize the external run directory, `STATE.md` and `SPEC.md` scaffold |
| `node <skill-dir>/scripts/run-state.mjs append --state <file> ...` | Append a ledger event with strict enum, guard-order and circuit-breaker checks |
| `node <skill-dir>/scripts/run-state.mjs guard-before\|guard-after ...` | Compute and verify read-only Git fingerprints (exits 3 on any write without reverting) |
| `node <skill-dir>/scripts/cleanup-worktrees.mjs --thread-state <file> --worktree <path>` | Dry-run cleanup of merged lanes; T3-managed worktrees need their child session state |
| `node <skill-dir>/scripts/cleanup-worktrees.mjs --scan` | Read-only scan for leftover `t3/` branches |

Every script supports `--help` and `--json`. Run directory setup, `STATE.md` logging, tier classification and read-only guard fingerprints are handled by `run-state.mjs`.

### Limits

- **Requires T3 Code**: delegation, review and child session management rely on T3 tools; other environments get chat mode only.
- **Model availability varies**: the built-in model IDs are examples; the models you can actually use are whatever `orchestrator_capabilities` returns.
- **Acceptance depends on the project**: gate commands, tests and preview startup come from the project's docs and scripts, so less of them means less acceptance evidence.
- **Skip it for small changes**: single-file changes under 10 lines are done by the coordinator directly, single-lane changes of up to 3 files use the light lane, and the full flow pays off only when the work is worth splitting.
- **Squash merge blind spot**: a squash commit that needed conflict resolution cannot be proven merged by git; the coordinator confirms the PR and supplies `--merged-pr` as evidence.

### Reference Files

[SKILL.md](skills/multi-agent-workflow/SKILL.md)

## Tests

Tests live in `test/` at the repository root and are not installed with the skill. They need Node.js 22 or later and no npm dependencies:

```sh
npm test
npm run lint
```

Tests build repositories only in the system temp directory with your global git config masked, and never read or write `~/.config/multi-agent-workflow` or `~/.t3`.

## License

[MIT](LICENSE).
