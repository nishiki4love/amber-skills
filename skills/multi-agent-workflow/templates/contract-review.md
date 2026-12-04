## 交接简报（独立只读审查）

交接对象：<接收人和模型，例如 `{{ROLE_ID}}` / `your_provider_id` / `your_model_id` / `your_options_json`>
角色：`{{ROLE_ID}}`：{{ROLE_NAME}}（独立只读审查，当前第 <1/2/3> 轮，最多 3 轮）
目标：<一句话写明本次审查目标并给出 PASS 或 CHANGES_REQUESTED 裁决>
背景：
- 待审查目标：分支 `your_branch` / 提交 `your_commit_sha` / Worktree `your_worktree_path`
- 原始需求与规范：<仓库路径、原始目标、Owned Paths、已确定的决定、外部 `SPEC.md` 绝对路径与对应章节>
- 实现者自测摘要：<粘贴实现者汇报的验收命令、退出状态与测试输出摘要>
完成条件：
- 以外部 `SPEC.md` 对应章节为审查基准，逐项核对实现是否落实功能目标、涉及文件范围、风险缓解措施与验证计划
{{ROLE_CHECKLIST}}
- 逐条核对项目安全与工程不变量：<粘贴项目安全与工程不变量>
- 核验实现者交付是否已全部满足原交接简报「完成条件」规定的验收检查
- 给出明确裁决结论与可复现的只读验证记录
禁止事项：
- 仅限只读审查，严禁修改任何仓库文件及外部 `SPEC.md`
- 委派深度上限 `Depth ≤ 1`：禁止派生子 Agent 或调用 `delegate_task`
- 未先征询人工意见，禁止改动 `.env*` 文件、迁移或 CI 配置
交付内容：
- 审查裁决：`PASS` 或 `CHANGES_REQUESTED`
- 问题清单：按严重级别（`[BLOCKER]` / `[MAJOR]` / `[MINOR]` / `[NIT]`）列出精确 `file:line`、偏离 `SPEC.md` 的条款（如有）与具体修复方案
- 验证记录：实际执行的只读检查命令与输出摘要
