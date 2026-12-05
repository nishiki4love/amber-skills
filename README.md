![Amber Skills](./assets/banner.jpg)

# Amber Skills

[English guide](README.en.md)

**一组面向 AI 编码代理的 Skill，帮你把多模型协作变成有边界、可审查、可恢复的工程流程。**

每个 Skill 都放在 `skills/` 下的独立目录里，可以单独安装。Skill 正文与参考文件使用英文编写，你仍然可以用中文和 AI 对话。

## 技能列表

| Skill | 用途 |
| --- | --- |
| [multi-agent-workflow](skills/multi-agent-workflow/SKILL.md) | 在 T3 Code 中配置团队角色和模型，协调 Worktree 委派、独立审查与收件箱交付 |

## Multi-Agent Workflow

**当前会话担任协调员：先写方案等你批准，再把任务拆成互不重叠的泳道，派给不同模型并行实现，并交给独立角色审查。**

它只在团队配置或你明确要求 T3 团队协作时启用。单人实现、普通代码审查和一般进度询问照常处理。

### 什么时候用

| 场景 | 让 AI 做什么 |
| --- | --- |
| 首次配置团队 | 读取本机可用的 Provider 和模型，为协调员、执行者、审查官绑定模型与降级链路 |
| 中大型功能开发 | 起草 `SPEC.md`，获批后按文件范围拆分泳道，多个执行者在独立 Worktree 中并行实现 |
| 写审分离 | 由另一个模型在全新上下文中只读审查，最多 3 轮，修复发回原执行者 |
| 中断后继续 | 上下文压缩或换会话后，按 `STATE.md` 与 Git 实际状态对账再继续 |
| 合入后清理 | 预演并回收已合入的泳道 Worktree 和分支，执行前请你批准 |

### 第一次怎么用

```text
按 multi-agent-workflow 初始化本项目的团队配置。
```

AI 会调用 `orchestrator_capabilities` 列出可用的 Provider 和模型，逐项确认作用域、各角色的模型和降级顺序，再写入 `.multi-agent-workflow/team.json`。配置完成后，直接描述需求即可：

```text
用 multi-agent-workflow 团队协作实现用户设置页的导出功能。
```

### 安装

在项目目录中运行，按提示选择你使用的 AI 工具。加 `-g` 安装到用户全局。

```sh
npx skills add nishiki4love/amber-skills --skill multi-agent-workflow
```

也可以手动安装：复制整个 `skills/multi-agent-workflow/` 目录，保留 `SKILL.md`、`config/`、`references/`、`scripts/` 和 `templates/`。项目内放到 `.agents/skills/multi-agent-workflow/`，用户级放到 `~/.agents/skills/multi-agent-workflow/`。

**运行环境**：完整编排需要 T3 Code 提供 `delegate_task` 与 `orchestrator_capabilities`，以及可执行 Node.js 的 shell。缺少这些能力时，Skill 会进入聊天模式，给出执行计划和代码建议供你手动执行。

### 团队配置

配置分两层合并：

1. 基础层：用户全局配置 `$MULTI_AGENT_WORKFLOW_HOME/team.json`（默认 `~/.config/multi-agent-workflow/team.json`），没有全局配置时用内置配置 [config/team.default.json](skills/multi-agent-workflow/config/team.default.json)
2. 项目层：`.multi-agent-workflow/team.json`，叠加在基础层之上

项目文件只保存本项目新增的角色、同名覆盖的角色和 `excludeRoles`（在本项目隐藏的继承角色），全局角色不会复制进来，全局配置更新后项目自动跟随。项目文件写明 `"inherit": false` 时作为独立完整配置，不再读取全局。旧版项目文件如果整份复制了全局角色，可以用 `init.mjs --prune-inherited` 预演精简，确认后加 `--write`。

内置配置包含三个角色：

| 角色 | 职责 | 权限与隔离 |
| --- | --- | --- |
| `coordinator` | 起草方案、拆分泳道、组织审查、验收与合入协调，由当前主会话承担 | `orchestrate` / `shared` |
| `executor` | 在独立 Worktree 中实现功能、补测试、处理审查修复，可多实例并行 | `read-write` / `worktree` |
| `reviewer` | 以 `SPEC.md` 为基准独立只读审查，给出 `PASS` 或 `CHANGES_REQUESTED` | `read-only` / `shared` |

内置配置里的模型只是示例。请先运行初始化，把角色绑定到你本机实际可用的模型。需要更多角色时，让 AI 按 multi-agent-workflow 新建角色，它会生成专属的交接契约模板。

### 一次完整运行

1. **方案先行**：协调员在仓库外的运行目录起草 `SPEC.md`，写明目标、涉及文件、风险和验证计划，然后暂停等你批准。
2. **拆分泳道**：获批后按互不重叠的 `Owned Paths` 派发，公共类型、依赖和构建配置先串行合入基线。
3. **独立审查**：`requiresReview` 角色的交付交给审查角色，每次审查都是全新任务。实质性修复发回原执行者，在原分支交回新 head。
4. **验收与汇报**：核对实际命令、退出码和测试输出最后 20 行。汇报分为 Done、Waiting / Needs approval、Failed / Blocked 三块。
5. **合入与回收**：经你同意后合入，再预演、报批并回收泳道 Worktree 与分支。

`SPEC.md` 与 `STATE.md` 都放在 `~/.config/multi-agent-workflow/runs/<repo-name>/<run-id>/`，不会进入 Git 历史。`STATE.md` 是泳道状态和熔断计数的唯一台账。

### 安全护栏

- **审批红线**：改 `.env*`、数据或数据库迁移、CI/CD、安装或升级依赖、`git push`、合入主分支、删除资源、产生费用，都要先得到你的明确批准。
- **熔断上限**：每条泳道最多审查 3 轮，无人工介入时最多交接 4 次，触顶后暂停并交由你裁决。
- **委派深度**：子角色默认不得再委派（`Depth ≤ 1`），也不能反向派发任务给协调员。
- **不轮询**：异步任务等待 T3 系统通知，不使用 `sleep` 或定时器。
- **端口隔离**：涉及 Web、HTTP 或 UI 的并行泳道各用独立端口做预览验收。

### 脚本参考

所有脚本在目标项目根目录执行，`<skill-dir>` 指 Skill 所在目录。

| 命令 | 作用 |
| --- | --- |
| `node <skill-dir>/scripts/init.mjs --inspect` | 检查合并后的生效配置、每个角色的来源与 T3 能力 |
| `node <skill-dir>/scripts/init.mjs --show-roles` | 实时输出生效配置的角色目录与 `delegate_task` 示例，不写文件 |
| `node <skill-dir>/scripts/init.mjs --scope global --from-default` | 用内置三角色配置初始化全局配置 |
| `node <skill-dir>/scripts/init.mjs --scope project --apply -` | 从 stdin 校验并写入项目叠加层 |
| `node <skill-dir>/scripts/init.mjs --prune-inherited` | 预演移除项目文件里与全局相同的内容，加 `--write` 执行 |
| `node <skill-dir>/scripts/create-role.mjs --apply - --scaffold-contract` | 在项目叠加层新增角色并生成专属契约模板，加 `--scope global` 则对所有项目生效 |
| `node <skill-dir>/scripts/create-role.mjs --list` | 列出合并后的全部角色及来源 |
| `node <skill-dir>/scripts/run-state.mjs --init <run-id> --base main` | 创建运行目录与 `STATE.md` |
| `node <skill-dir>/scripts/run-state.mjs --list` | 列出本仓库的运行和未结束泳道 |
| `node <skill-dir>/scripts/cleanup-worktrees.mjs --worktree <path>` | 预演回收已合入的泳道 |
| `node <skill-dir>/scripts/cleanup-worktrees.mjs --scan` | 只读扫描 `t3/` 历史残留 |

每个脚本都支持 `--help` 和 `--json`。

### 局限

- **依赖 T3 Code**：委派、审查与子会话管理基于 T3 工具，其他环境只能使用聊天模式。
- **模型可用性因人而异**：内置模型 ID 仅作示例，实际可用模型以 `orchestrator_capabilities` 返回为准。
- **验收依赖项目本身**：门禁命令、测试和预览启动方式取自项目文档与脚本，项目缺少这些时验收证据会相应减少。
- **小改动不必启用**：单文件 10 行以内的改动由协调员直接完成，团队流程只在值得拆分时才划算。

### 文件入口

- [SKILL.md](skills/multi-agent-workflow/SKILL.md)：核心规则，优先级最高
- [references/operations.md](skills/multi-agent-workflow/references/operations.md)：配置维护、恢复对账、替补执行者、合入后回收
- [references/guardrails.md](skills/multi-agent-workflow/references/guardrails.md)：泳道防撞、熔断手册、收件箱格式、审批红线
- [references/contracts.md](skills/multi-agent-workflow/references/contracts.md)：七字段交接简报与契约模板选择
- [references/roles.md](skills/multi-agent-workflow/references/roles.md)：按内置默认配置生成的角色目录与 `delegate_task` 示例，实际配置用 `--show-roles` 查看

## 开源许可

[MIT](LICENSE)。
