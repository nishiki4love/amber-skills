---
name: multi-agent-workflow
description: 在 T3 Code 中配置团队角色和模型，协调 Worktree 委派、独立审查与收件箱交付。适用于团队配置或明确要求 T3 团队协作的任务。
---

# Multi-Agent Workflow

处理团队配置、T3 委派与独立审查，以及已有运行的恢复和汇报。单人实现、普通代码审查和一般进度询问按原任务执行。当前主会话默认承担 `defaults.coordinatorRoleId` 的职责。仅在用户明确要求新开顶层会话时，用 `t3_thread_launch` 的 `modelSelection` 指定协调模型。

正文的核心规则优先于 Skill 内的旧示例、角色模板和参考文件。用户授权、项目约束与 T3 运行时限制适用于每次操作。

## 配置与能力

- 配置按顺序取首个存在的文件。先读项目 `.multi-agent-workflow/team.json`，再读用户全局 `$MULTI_AGENT_WORKFLOW_HOME/team.json`（默认 `~/.config/multi-agent-workflow/team.json`），最后读[内置配置](config/team.default.json)。用 `node <skill-dir>/scripts/init.mjs --inspect --json` 检查生效配置和能力。角色目录优先看配置同目录生成的 `roles.md`。[内置角色目录](references/roles.md)可用于查看默认角色和请求体示例，实际模型与权限以生效配置为准。
- 用户要求初始化、调整模型、管理角色，或项目尚未生成配置时，读[配置与维护](references/operations.md#配置与维护)。`<skill-dir>` 指本 Skill 所在目录（如项目内 `.agents/skills/multi-agent-workflow` 或用户级 `~/.agents/skills/multi-agent-workflow`），脚本均在目标项目根目录执行。配置作用域按用户意图选择。
- 每个线程首次委派前调用一次 `orchestrator_capabilities`。报错或用户更换 Provider 时重新核对。具备 `delegate_task` 与 shell 时运行完整编排。`delegate_task`、`orchestrator_capabilities` 等 T3 工具可能延迟加载，未出现在工具列表时先按运行时方式加载（如 ToolSearch）并实际调用一次，仍不可用才判定缺少能力。请求体写法见[角色目录示例](references/roles.md#3-delegate_task-标准调用示例)。确认缺少必要能力时进入聊天模式，提供执行计划和代码建议供用户手动执行。
- 按角色 `description`、`kind` 和 `permissions` 匹配任务。读写实现优先选匹配的专职角色，否则用默认 `executor`。按 `targets` 绑定 Provider、模型和 `options`，并行时在模型池内均衡。首选不可用、未登录或触达限额时，只在用户授权和运行时允许的范围内按 `fallbacks` 显式切换并记录原因。不得切换到 `providers.disabled` 中的 Provider。

## 权限与熔断

- 修改 `.env*`、执行或修改数据、数据库或配置迁移、改动 CI/CD、安装或升级依赖、`git push`、合入主分支、删除资源、产生费用或变更付费订阅，须先取得覆盖具体动作和目标的明确批准。机密只通过 `request_secret` 获取。
- 子角色只按简报执行并向协调员交付，禁止反向派发。默认 `Depth ≤ 1`，子角色不得再委派。深度 2 仅在上级规则允许且简报明确放行时适用。
- 每条任务或泳道最多审查 3 轮，无人工介入时最多交接 4 次。实现派发、审查、修复消息、替补与复审均计交接。触达上限暂停自动流转，登记已收到的结果并提交人工裁决。第 3 轮仍未通过时停止自动修复和复审。用户取消或打断的任务，经确认后才可重派。
- 异步任务遵循 T3 返回的 `next`。禁止轮询 `task_status`、使用 `sleep` 或定时器。无其他独立工作时结束当前回合，等待系统通知。

## 方案、状态与泳道

1. 拆分前读取项目约定和契约，提取强制验收命令、模块边界、安全与工程不变量、预览启动方式。缺少工程文档时查项目清单。复杂根因或安全架构问题先做只读分析。
2. 单文件且不超过 10 行的极小改动由协调员直接实现并验证。其他实现先用 `node <skill-dir>/scripts/run-state.mjs --init <run-id> --base <目标分支>` 建立仓库外部运行目录，按[状态模板](templates/run-state.md)维护 `STATE.md`。默认目录为 `~/.config/multi-agent-workflow/runs/<repo-name>/<run-id>/`，可用 `MULTI_AGENT_WORKFLOW_HOME` 指定配置根目录。新需求使用新 run-id。
3. 协调员在同目录独占维护 `SPEC.md` 和 `STATE.md`，两者均不入 Git。`SPEC.md` 写明功能目标、涉及文件、文档与界面文案同步范围、风险和验证计划。提交方案后暂停，等待用户明确批准再写功能代码或派发读写实现。
4. 获批后按互不重叠的文件范围（`Owned Paths`）拆分读写泳道，用 `Forbidden Paths` 列明其余路径与外部 `SPEC.md`。公共类型、API 契约、依赖和构建测试配置先串行合入基线，再启动依赖它们的泳道。遇到同文件冲突，取消后启动的任务，等先启动任务合入后再基于新基线重派。
5. `STATE.md` 是运行状态和熔断计数的唯一台账。每次派发、收取完成结果、发送修复、复审、合入和回收后立即更新。记录角色与模型、`taskId`、`childThreadId`、原样 `link`、`worktreePath`、分支、最新 head、审查轮次和交接次数。首次派发计 1 次交接。记录用户批准的动作和目标，日志只追加，用 `date` 取得时间。

### 恢复与对账

继续已有运行、上下文压缩或切换会话后，派发前按[恢复与对账](references/operations.md#恢复与对账)核对 `STATE.md`、子会话与 Git。对账后再决定收取、审查或回收，仍在运行的泳道不重派。

## 交接、审查与修复

- 每次交接使用[七字段简报](templates/handoff-brief.md)，按[契约规范](references/contracts.md)选角色模板。简报写明目标、路径边界、角色 `checklist`、可核对的完成条件和实际验证证据。涉及预览时写明独立端口与启动命令。
- 简报传递外部 `SPEC.md` 的绝对路径和对应章节。沙箱无法读取时，在背景中内联对应章节的关键摘要。执行者动工前只读查阅，必须偏离时立即停止并报告协调员。审查者以相同内容核对目标、文件范围、风险缓解和验证计划。
- 用角色 `delegateRole` 填写 `delegate_task.role`，将 Provider、模型与动态选项冻结到 `target`，并使用语义化且唯一的 `clientRequestId`。读写任务固定 `isolation: "worktree"`、`mode: "async"`。只读任务按角色配置选 `shared` 或 `worktree`，在简报中指明要核查的 Worktree 与 head。
- `requiresReview: true` 角色的核心、安全敏感及关键交付必须交给 `reviewRole`（未指定时用 `defaults.defaultReviewRoleId`）独立只读审查。其他交付按适用门禁核对是否需要审查。每次审查或复审发起全新的 `delegate_task`。复审写明上轮被审 head、阻塞项和新 head，范围为上轮阻塞项及两次 head 之间的 diff。
- 对定位明确且不超过 10 行的小修，协调员在原泳道的 Worktree 和分支上修复、提交并复跑门禁。实质性修复按[修复简报](templates/repair-followup.md)，在 T3 允许时用 `t3_thread_send` 发回原执行者的 `childThreadId`，在原分支交回新 head。工具返回新 `taskId` 时更新台账。审查仍由独立角色完成。
- 仅在原执行者无法继续且获准继续该泳道时派替补读写任务，例如子会话报错或触达限额。替补必须从被审 head 接续，具体见[替补执行者](references/operations.md#替补执行者)。超时、限额及其他异常按[故障熔断与恢复手册](references/guardrails.md)处理，以上述权限和计数为准。

## 验收、汇报与回收

- 验收以简报「完成条件」为准。核对对应 Worktree 的实际命令和退出状态、测试输出原样最后 20 行、适用的预览证据和必需的审查 `PASS`。涉及 Web、HTTP 或 UI 时，按[隔离与 QA](references/guardrails.md)使用独立端口验证，遵守项目启动方式与 T3 预览权限，验证后关闭自建标签页并停止临时服务。
- 功能验收通过后，由协调员对照 `SPEC.md` 和实现同步受影响的 `README.md`、`CHANGELOG.md` 与 UI、CLI 文案。没有 `CHANGELOG.md` 时依项目约定处理。大范围文案在业务泳道合入后另开无冲突泳道并审查。涉及代码或界面文案时复跑项目门禁。
- 按[PR 与合入流程](references/guardrails.md)在授权范围内处理交付。依 T3 规则链接相关 PR，需跟进时使用 `watch_pull_request`。报告实测结果与子会话原样 `link`。
- 收件箱报告使用 **已完成（Done）**、**等待中（Waiting / Needs approval）**、**失败与阻塞（Failed / Blocked）**。Done 只列满足全部完成条件的任务与已同步的文档或文案。等待中列审批、熔断和待回收项。失败与阻塞列实际报错、环节和下一步修复方案。
- 仅在确认合入后回收泳道。结算无后续任务且无排队消息的子会话，按[合入后回收](references/operations.md#合入后回收)预演、报批并执行。保留被跳过项及原因。周期任务或跨机协作按[对应 T3 操作](references/guardrails.md)处理。
