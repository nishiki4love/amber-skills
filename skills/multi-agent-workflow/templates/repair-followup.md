## 交接简报（审查修复，发回原执行者）

交接对象：<原执行者 `{{ROLE_ID}}`，通过 `t3_thread_send` 发往其 `childThreadId`；模型沿用原任务>
角色：`{{ROLE_ID}}`：{{ROLE_NAME}}（审查修复，沿用原 Worktree 与分支，第 <1/2> 次修复）
目标：<一句话写明修复后要达到的结果，并交回新的 head>
背景：
- 原 Worktree 与分支：`your_worktree_path` / `your_branch`，继续在此提交，不新建 Worktree
- 被审 head：`your_reviewed_head_sha`（审查第 <N> 轮，审查会话：`reviewer_child_thread_link`）
- 采纳的问题（逐条修复）：
  - `[BLOCKER]` `file:line`：<问题与修复方向>
- 不采纳的问题及理由（无需修改）：<无则写“无”>
- 用户新增决定：<无则写“无”>
- 外部 `SPEC.md` 绝对路径与对应章节：<沿用原交接简报>
完成条件：
- 采纳的问题全部修复，且没有扩大到 Owned Paths 以外
- 在当前 Worktree 执行 `your_mandatory_gate_command`，退出码为 `0` 且测试全部通过
- 修复已提交，工作树干净（`git status --porcelain` 无输出）
禁止事项：
- 严禁修改 Owned Paths 以外的路径及外部 `SPEC.md`；若修复必须偏离 `SPEC.md`，立即停止并上报协调员
- 严禁自行认定审查通过或对自己的修复做复审，复审由协调员另派全新审查任务
- 委派深度上限 `Depth ≤ 1`：禁止派生子 Agent 或调用 `delegate_task`
- 未先征询人工意见，禁止改动 `.env*` 文件、迁移或 CI 配置
- 未经用户明确同意，禁止安装或升级依赖、`git push`、合并到主分支、删除无关文件或产生费用
交付内容：
- 新 head SHA 与 `git diff --stat your_reviewed_head_sha..HEAD`
- 每条采纳问题的修复位置（`file:line`）
- 实际执行的命令、退出状态及测试输出最后 20 行（原样粘贴）
- 未决风险或阻塞项（无则写“无”）
