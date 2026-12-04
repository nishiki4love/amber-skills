## 交接简报（读写实现）

交接对象：<接收人和模型，例如 `{{ROLE_ID}}` / `your_provider_id` / `your_model_id` / `your_options_json`>
角色：`{{ROLE_ID}}`：{{ROLE_NAME}}（读写实现，独立 Worktree）
目标：<一句话写明本次要交付的可验证结果>
背景：
- 仓库路径与工作区：<仓库路径、分支或 Worktree 路径>
- 已确定的决定与规范：<已确认的设计决定、外部 `SPEC.md` 绝对路径（如 `~/.config/multi-agent-workflow/runs/<repo>/<run-id>/SPEC.md`）与对应章节；若沙箱限制读取外部路径则直接附关键摘要>
- 可写泳道（Owned Paths）：
  - `your_owned_path_1`
  - `your_owned_path_2`
- 项目工程与安全不变量：<从项目 AGENTS.md 或代码约定提取>
- 独立预览端口（仅涉及 Web/HTTP/UI 时）：端口 `your_preview_port`（每条并行泳道各不相同），启动命令 `your_single_port_start_command`
完成条件：
- 动工前已阅读外部 `SPEC.md` 对应章节，实现严格符合其中的功能目标、风险缓解措施与验证计划
- 功能与边界验收标准：<可逐项核对的标准>
{{ROLE_CHECKLIST}}
- 在当前 Worktree 执行 `your_mandatory_gate_command`，退出码为 `0` 且测试全部通过
- （如涉及 Web/HTTP/UI）在 `http://127.0.0.1:your_preview_port` 通过 T3 预览验证导航、交互与快照，完成后关闭预览标签页并停止本地服务
禁止事项：
- 严禁修改 Owned Paths 以外的路径（Forbidden Paths：外部 `SPEC.md` 路径及 `shared_contracts_and_paths_outside_owned_paths`）
- 外部 `SPEC.md` 由总协调员独占维护，严禁修改 `SPEC.md` 或将其拷贝提交至 Git 仓库；若实现必须偏离 `SPEC.md`，立即停止并上报协调员
- 委派深度上限 `Depth ≤ 1`：禁止派生子 Agent 或调用 `delegate_task`
- 未先征询人工意见，禁止改动 `.env*` 文件、迁移或 CI 配置
- 未经用户明确同意，禁止安装或升级依赖、`git push`、合并到主分支、删除无关文件或产生费用
交付内容：
- 变更摘要与精确修改文件路径
- 实际执行的命令、退出状态及测试输出最后 20 行（原样粘贴，仅汇报当前 Worktree 实际跑过的命令）
- 预览与 QA 证据（如适用，含已验证流程与控制台告警或报错）
- 当前分支名、HEAD SHA 与 PR 链接（如存在远程仓库）
- 未决风险或阻塞项（无则写“无”，有则写明实际报错与下一步建议）
