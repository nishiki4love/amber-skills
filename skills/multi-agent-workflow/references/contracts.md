# 任务交接简报规范与契约模板

每次调用 `delegate_task` 或跨角色交接时，按[七字段简报](../templates/handoff-brief.md)冻结接收模型、职责、目标、背景、完成条件、禁止事项与交付内容。协调员以简报中的全部「完成条件」验收，按 [Skill 正文](../SKILL.md#权限与熔断)核对审查轮次和交接次数。

## 模板选择

优先用生效的 `team.json` 中角色指定的 `contractTemplate`，例如 `.multi-agent-workflow/contracts/` 下的专属模板。自定义模板同样使用七字段结构。未配置时按本次职责选择内置模板。

| 场景 | 模板 |
| --- | --- |
| 读写实现 | [独立 Worktree 实现](../templates/contract-implementation.md) |
| 独立审查或审计 | [只读审查](../templates/contract-review.md) |
| 根因调研或架构分析 | [只读调研](../templates/contract-research.md) |
| 实质性修复发回原执行者 | [审查修复跟进](../templates/repair-followup.md) |
| 其他交接 | [通用简报](../templates/handoff-brief.md) |
