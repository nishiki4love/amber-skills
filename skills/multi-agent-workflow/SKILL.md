---
name: multi-agent-workflow
description: Configure team roles and models in T3 Code, and coordinate worktree delegation, independent review and inbox-style delivery. Use for team configuration or for tasks that explicitly ask for T3 team collaboration.
---

# Multi-Agent Workflow

Activate only for team configuration, explicit T3 multi-agent collaboration, or resuming existing runs. Current session is `coordinator`.

## Scripts (run from target repo root; run `--help` for usage)

- `scripts/init.mjs`: inspect/validate/write team config (`--inspect`, `--show-roles`, `--save-capabilities`, `--apply`, `--prune-inherited`)
- `scripts/create-role.mjs`: manage roles and scaffold contracts (`--list`, `--apply --scaffold-contract`, `--delete`)
- `scripts/run-state.mjs`: classify tier (`classify-tier`), manage external `STATE.md` (`init`, `append`, `status`), run Read-Only Guard (`guard-before`, `guard-after`)
- `scripts/cleanup-worktrees.mjs`: dry-run, `--scan` or `--apply` post-merge worktree/branch cleanup

## Irreducible Rules

1. **Approval red lines**: require explicit user approval (naming action and target) before editing `.env*`, migrations, CI/CD, dependencies, `git push`, merging to main, deleting resources, incurring costs or running `cleanup-worktrees.mjs --apply` (including `git worktree prune`).
2. **Tier & plan-first**: run `run-state.mjs classify-tier`. Direct (`<=1` file, `<=10` lines, no trigger): edit directly. Light (`<=3` files, 1 lane, no trigger): plan in `STATE.md` Light Plan, self-review by default. Full flow (else or sensitive trigger): write external `SPEC.md` in the run directory (never commit to Git), then dispatch without waiting for approval (rule 1 still applies). Split lanes by disjoint `Owned Paths`.
3. **Delegation & review**: read-write tasks use `isolation: "worktree"`, `mode: "async"`, dedicated preview ports; child roles obey `Depth <= 1`. Wrap every read-only dispatch with `run-state.mjs guard-before` / `guard-after` (exit `3` rejects delivery, restores nothing). Full flow requires independent read-only review; fixes `<=10` lines go to coordinator, substantive fixes go to original executor via `t3_thread_send`; cap at 3 review rounds / 4 unattended handoffs (enforced by `run-state.mjs`).
4. **Acceptance & inbox report**: verify actual worktree commands, exit `0`, verbatim last 20 lines of test output, and required `PASS`. Sync docs/UI copy after acceptance. Report in three sections with verbatim child `link`: **Done**, **Waiting / Needs approval**, **Failed / Blocked**.
