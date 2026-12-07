# Multi-Agent Workflow Operations by Scenario

Below, `<skill-dir>` is the directory containing this Skill (for example `.agents/skills/multi-agent-workflow` inside a project or `~/.agents/skills/multi-agent-workflow` at user level). All scripts and the shell recipes below run from the target project root. To run a script from elsewhere, use `--cwd <project-dir>` with `init.mjs` and `create-role.mjs`, and `--repo <project-dir>` with `cleanup-worktrees.mjs`.

## Configuration and Maintenance

- When initializing or changing models, prefer T3 selection prompts. Get Providers, models and `options` from `orchestrator_capabilities`, filtering out `canRunChildTask: false`. Show `omittedModels`, and use `search` when the user needs a model outside the short list. Confirm in turn: project or user-global scope, enabled Providers, each role's `targets`, dynamic options and optional `fallbacks`.
- Validate and write the config with `node <skill-dir>/scripts/init.mjs --scope <project|global> --apply -`. With `--scope project`, the JSON is stored as an overlay on the global config: pass only what differs for this project, never a copy of the global roles. Use `--from-default` to adopt the default three-role config as is; with `--scope project` it writes a standalone file (`"inherit": false`) that stops reading the global config, so use it only when the user asks for that. Validation reads a capabilities snapshot; the scripts never probe T3 themselves. Before validating, save the `orchestrator_capabilities` result you already fetched: pass the tool result's JSON on stdin to `node <skill-dir>/scripts/init.mjs --scope <project|global> --save-capabilities -` (a heredoc works). It is normalized and stored as `capabilities.snapshot.json` in that scope's config directory. Refresh it whenever Providers or models change; `--inspect` reports which snapshot it used.
- When creating or maintaining custom roles, collect `id`, `name`, `description`, `kind`, `delegateRole`, `isolation`, `permissions`, `targets`, `fallbacks` and `checklist`, and configure independent review as the task requires. Confirm the scope with the user first: `--scope project` (the default) adds the role to the project overlay only, `--scope global` adds it for every project. A project needs no `init.mjs` run before adding roles. Write the role and generate its contract with `node <skill-dir>/scripts/create-role.mjs --scope <project|global> --apply - --scaffold-contract`; when the JSON has no `contractTemplate`, the role automatically points to the generated contract. Use `--update` to update an existing role, `--list` to list read-only, and `--delete <roleId>` to delete within the given scope and authorization. In a project overlay, `--update` on an inherited role stores a project-only override, and `--delete` on an inherited role adds it to `excludeRoles` instead of touching the global file. For older project files that copied the global roles, dry-run `node <skill-dir>/scripts/init.mjs --prune-inherited` and, after the user approves, add `--write` to keep only the project-specific entries.
- After writing config, check the actual scope, validation result and generated files. Only global-scope writes refresh `roles.md` next to the global `team.json`; project scope writes no role doc, so use `init.mjs --show-roles` for the effective catalog. A `.multi-agent-workflow/roles.md` left by an older version is no longer updated and can be deleted. The Skill's own `references/roles.md` is rendered from the built-in default config; refresh it with `init.mjs --sync-skill-roles` after changing `config/team.default.json`.

## Run Directory and STATE.md

Every light lane and full flow gets a run directory outside the repository. Create it with shell commands and the [state template](../templates/run-state.md); there is no script for this.

1. Pick a run-id matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`, for example `20261204-auth-refactor` (`<YYYYMMDD>-<short-topic>`). Anything else (slashes, spaces, `..`) is rejected, because it becomes a path segment.
2. Resolve the paths and collect the summary values in one command. The repository name is the main checkout's folder name, taken from the first `git worktree list` entry, so the coordinator and every child worktree resolve the same directory:
   ```sh
   run_id=<run-id>
   main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
   repo=$(basename "$main" .git)
   runs_dir="${MULTI_AGENT_WORKFLOW_HOME:-$HOME/.config/multi-agent-workflow}/runs/$repo"
   run_dir="$runs_dir/$run_id"
   mkdir -p "$run_dir"
   [ -e "$run_dir/STATE.md" ] && echo "STATE.md already exists: do not overwrite"
   printf '%s\n' "run_dir=$run_dir" "repo=$repo" "main=$main" \
     "thread=${T3CODE_THREAD_ID:-unknown (not a T3 session)}" \
     "branch=$(git rev-parse --abbrev-ref HEAD)" "sha=$(git rev-parse HEAD)" "created=$(date '+%F %T')"
   ```
3. If `STATE.md` already exists, never overwrite it: read it and continue from it. Otherwise write `$run_dir/STATE.md` from the template, replacing every `{{PLACEHOLDER}}` with the values above:
   - `RUN_ID`, `REPO_NAME`, `MAIN_WORKTREE`, `COORDINATOR_THREAD`, `DISPATCH_BRANCH`, `DISPATCH_SHA` and `CREATED_AT` come from the output; `BASE_BRANCH` is the merge target (default `main`).
   - Full flow: `TIER` is `full`, `SPEC_STATUS` is `` `<run_dir>/SPEC.md` (approval status: pending) ``, and delete the whole block between `<!-- light-only:start -->` and `<!-- light-only:end -->`.
   - Light lane: `TIER` is `light`, `SPEC_STATUS` is `not used (light lane; see Light Plan below)`, and keep the Light Plan section, removing only the two marker comments.
   - Delete the instruction comment at the top. Afterwards `grep -n '{{' "$run_dir/STATE.md"` must print nothing.
4. `SPEC.md` (full flow only) goes in the same directory. Neither file is ever committed to Git.

## Appending to STATE.md

`STATE.md` grows only by appended log lines in the format its `## Log` section defines. Append with a shell command instead of rewriting the file, so each event costs one short line:

```sh
printf '%s\n' "- $(date '+%F %T') | <lane> | <event> | <key=value ...> | <note>" >> "<run_dir>/STATE.md"
```

- Every lane line restates `status=`, `round=` and `handoffs=`, so the last line alone gives the lane's state and counters.
- Several events at once (for example a guard line and the dispatch it wraps) go in one `printf` with several arguments.
- Never edit earlier lines. A correction is a new line whose note says what it corrects.

## Read-Only Guard

`delegate_task` has no read-only mode, so verify that a read-only role (`permissions: "read-only"`) changed nothing. The check is a fingerprint of each checkout it can reach: the coordinator checkout for `isolation: "shared"`, plus the lane worktree it inspects. The fingerprint covers HEAD, the current branch, `git status`, the full diff of tracked files and the content of untracked files. Files ignored by `.gitignore` (build output, caches) do not count, so a reviewer running tests does not trip it.

1. Define the function in the same command that uses it (shell state does not persist between calls):
   ```sh
   fp() { { git -C "$1" rev-parse -q --verify HEAD; git -C "$1" symbolic-ref -q HEAD
            git -C "$1" -c core.quotePath=false status --porcelain=v1 --untracked-files=all
            git -C "$1" diff --binary --no-ext-diff HEAD
            git -C "$1" -c core.quotePath=false ls-files -o --exclude-standard | git -C "$1" hash-object --stdin-paths
          } 2>&1 | git hash-object --stdin; }
   ```
2. **Before dispatching**: for each checkout run `fp <checkout>` and append a `guard-before` line: `label=<lane>-<role>-r<N>`, `checkout=<path>`, `head=$(git -C <checkout> rev-parse HEAD)`, `dirty=yes|no` (whether `git -C <checkout> status --porcelain` printed anything) and `fp=<fingerprint>`.
3. **When the delivery arrives, before reading its verdict**: run `fp` again on the same checkouts and append a `guard-after` line with the same `label=` and `checkout=`, the new `fp=` and `result=pass|fail`. Equal strings pass. Any difference fails the guard; list what changed with `git -C <checkout> status --porcelain=v1 --untracked-files=all` and `git -C <checkout> log --oneline <HEAD before>..HEAD` (when the checkout was already dirty before, say so, since earlier edits are mixed in).
4. On failure: reject the delivery and its verdict, put the changes in the `guard-after` note, restore or clean nothing without approval, and list it under **Failed / Blocked**. A re-review is a fresh `delegate_task`.

## Recovery and Reconciliation

1. Find runs for this repository with `ls -1t "$runs_dir"/*/STATE.md` (most recently updated first; `$runs_dir` as in [Run Directory and STATE.md](#run-directory-and-statemd)). Prefer the run-id the user names; otherwise take the most recently updated run with unfinished lanes, and tell the user.
2. List the unfinished lanes, meaning each lane whose last `status=` line is anything other than `Reclaimed` or `Cancelled`, together with that line:
   ```sh
   awk -F' [|] ' '/^- [0-9][0-9][0-9][0-9]-/ && $4 ~ /(^| )status=/ { last[$2] = $4 }
     END { for (l in last) if (last[l] !~ /(^| )status=(Reclaimed|Cancelled)( |$)/) print l " | " last[l] }' "$run_dir/STATE.md"
   ```
   The lane's `worktree=` and `thread=` are on its `dispatched` line (`grep ' | <lane> | dispatched | ' "$run_dir/STATE.md"`). A `STATE.md` from an older version keeps lane status in the last column of a `## Lanes` table instead (`已回收` and `已取消` mean `Reclaimed` and `Cancelled`).
3. Read `SPEC.md` if there is one. For each unfinished lane, call `task_status` once to pick up the result, or inspect the child session with `t3_thread_read`. The completion notification may have been consumed in the old context and will not be delivered again, so this single call during reconciliation is a pickup, not polling; do not repeat it for the same lane. In each lane's worktree, check `git rev-parse HEAD` and `git status --porcelain`, and use `git merge-base --is-ancestor <head> <target-branch>` to check whether it has merged.
4. Append one line per lane with its actual state (note `reconciled`). Completed but unpicked lanes go to acceptance; merged lanes go to cleanup.

## Replacement Executor

Dispatch only when the original executor cannot continue and a replacement is allowed. If the new worktree is checked out from the coordinator's current commit, the first step of the brief must be `git switch -c <original-branch>-r<N> <reviewed-head>`, so reviewed changes are not lost and the branch held by the old worktree is not switched to. Append a `replaced` line with the new `task=`, `thread=`, `worktree=`, `branch=` and handoff count, and the reason as its note.

## Post-Merge Cleanup

1. Use `settle` on `t3_thread_organize` to settle executor and reviewer child sessions that have merged and have nothing pending.
2. Build the thread-state file in the run directory (for example `<run-dir>/thread-state.json`). T3 keeps lane worktrees under `$T3CODE_HOME/worktrees` (default `~/.t3/worktrees`) but never removes them, even after a thread is deleted, so `git` is the only way to reclaim them and the script must know the owning session is done. For each lane, take `worktree=` and `thread=` from its `dispatched` (or latest `replaced`) line in `STATE.md`, read `status`, `settled` and `pendingBackgroundTasks` with `t3_thread_list` (`includeSubagents: true`) or `t3_thread_read`, and confirm the path with `t3_worktree_list` (`threadId: <childThreadId>`) when in doubt:
   ```json
   [{ "worktreePath": "/abs/path", "threadId": "<childThreadId>", "status": "completed", "settled": true, "pendingBackgroundTasks": [] }]
   ```
3. Dry-run with `node <skill-dir>/scripts/cleanup-worktrees.mjs --base <target-branch> --thread-state <file> --worktree <path> [--worktree ...] [--branch <branch>]`, and append one `cleanup-candidate` line per lane with `worktree=`, `branch=`, `head=` and `via=` (merge evidence), or the skip reason as its note. A T3-managed worktree is skipped while its session is `preparing`, `queued`, `starting`, `running` or `waiting`, has pending background tasks, is neither settled nor archived, or is missing from the file.
4. Merge evidence is `ancestor` (merge or fast-forward), `rebase` (every commit has an equivalent patch in the target) or `squash` (the branch diff matches one target commit). A squash that needed conflict resolution cannot be proven by git and stays "not merged"; when the PR shows it merged, confirm with `pull_request_read` and add `--merged-pr <branch>=<pr-url>` for that branch only, putting the URL in that lane's note.
5. Cleanup covers clean lanes whose head has merged, plus their branches. Skip unmerged, dirty or locked worktrees, the main checkout and the coordinator's own worktree, and never force-delete. List unmerged but abandoned lanes for the user to handle.
6. After the user approves, add `--apply` to exactly the approved items, unchanged. The script also runs a repository-wide `git worktree prune`; confirm this side effect is approved too before running, and stop at the dry run if the authorization does not cover it. Append a `reclaimed` line with `status=Reclaimed` for each lane the script actually removed, and a note for each that failed.
7. `--scan` scans read-only for leftover `t3/` history and marks T3-managed worktrees; report it separately and never combine it with `--apply`. Once the user names items one by one, dry-run and execute them with explicit `--worktree` or `--branch`.
