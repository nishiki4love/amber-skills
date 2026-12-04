# Multi-Agent Workflow 按场景操作

下文 `<skill-dir>` 指本 Skill 所在目录（如项目内 `.agents/skills/multi-agent-workflow` 或用户级 `~/.agents/skills/multi-agent-workflow`）。脚本均在目标项目根目录执行，`run-state.mjs` 只按当前工作目录定位仓库。需要从别处执行时，`init.mjs` 与 `create-role.mjs` 用 `--cwd <项目目录>`，`cleanup-worktrees.mjs` 用 `--repo <项目目录>`。

## 配置与维护

- 初始化或调整模型时，优先使用 T3 选择框。通过 `orchestrator_capabilities` 获取 Provider、模型与 `options`，过滤 `canRunChildTask: false`。展示 `omittedModels`，用户需要短列表之外的模型时用 `search`。依次确认项目或用户全局作用域、启用的 Provider、各角色 `targets`、动态选项与可选 `fallbacks`。
- 用 `node <skill-dir>/scripts/init.mjs --scope <project|global> --apply -` 校验并写入配置。直接使用默认三角色配置时用 `--from-default`。需要在 T3 会话外校验配置时，先在 T3 会话内用 `--export-capabilities` 缓存能力快照。
- 创建或维护自定义角色时，收集 `id`、`name`、`description`、`kind`、`delegateRole`、`isolation`、`permissions`、`targets`、`fallbacks` 和 `checklist`，按任务需要配置独立审查。用 `node <skill-dir>/scripts/create-role.mjs --apply - --scaffold-contract` 写入并生成角色契约，JSON 未写 `contractTemplate` 时角色自动指向生成的契约。更新既有角色用 `--update`，`--list` 只读列举，`--delete <roleId>` 按指定作用域和授权删除。
- 配置写入后核对实际作用域、校验结果和生成文件。项目模式可能同时同步 Skill 目录的 `references/roles.md`，仅需同步配置目录时用 `--no-sync-skill-roles`。角色目录由脚本生成。配置脚本从 T3 实时探针获取能力时，会保存 `capabilities.snapshot.json`。

## 恢复与对账

1. 用 `node <skill-dir>/scripts/run-state.mjs --list` 找本仓库的运行。优先接手用户指定的 run-id，否则取最近更新且有未结束泳道的一次，并告知用户。
2. 读取对应 `STATE.md` 与 `SPEC.md`。对每条未结束泳道调用一次 `task_status` 收取结果，或用 `t3_thread_read` 查看子会话。完成通知可能已在旧上下文中消费，不会再次送达，所以对账时的这一次调用属于收取，不算轮询，同一泳道不重复调用。按泳道 `worktreePath` 检查 `git rev-parse HEAD`、`git status --porcelain`，用 `git merge-base --is-ancestor <head> <目标分支>` 核对是否已合入。
3. 按实际状态更新表格并追加对账日志。已完成未收取的进入验收，已合入的进入回收。

## 替补执行者

仅在原执行者不可继续且允许替补时派发。新 Worktree 若从协调员当前提交检出，简报第一步必须是 `git switch -c <原分支>-r<N> <被审 head>`，避免丢失已审改动或切换到旧 Worktree 占用的分支。在 `STATE.md` 记录替补原因、新分支和交接。

## 合入后回收

1. 用 `t3_thread_organize` 的 `settle` 结算已合入且无待办的执行、审查子会话。用 `node <skill-dir>/scripts/cleanup-worktrees.mjs --base <目标分支> --worktree <路径> [--worktree ...] [--branch <分支>]` 预演，用 `STATE.md` 记录候选路径、分支、head、合入证据与跳过原因。
2. 回收范围为干净、head 已合入的泳道及对应分支。跳过未合入、脏或锁定的工作树，主检出目录和协调员所在 Worktree，禁止强制删除。未合入但已放弃的泳道列出供用户处理。
3. 用户批准后，只对明确批准的项原样加 `--apply`。当前脚本还会运行仓库级 `git worktree prune`，执行前同时核对这项副作用是否获准，授权范围不足时停在预演。根据实际结果回填清单，成功的泳道标记 `已回收`。
4. `--scan` 只读扫描 `t3/` 历史残留，单独汇报，不与 `--apply` 同用。用户逐项点名后，再用显式 `--worktree` 或 `--branch` 预演和执行。
