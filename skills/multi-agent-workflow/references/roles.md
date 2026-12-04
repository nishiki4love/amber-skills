# Multi-Agent Workflow 角色目录与精确模型绑定

本目录汇总当前团队配置的 3 个角色（`coordinator`、`executor`、`reviewer`）、模型绑定、权限隔离边界与降级链路，供总协调员在派发任务前核对。

> 本文档由 `multi-agent-workflow` 脚本根据 `.multi-agent-workflow/team.json` 自动生成。请使用 `init.mjs` 或 `create-role.mjs` 更新，避免手工修改导致漂移。

当前团队配置摘要：

- **启用 Provider**：`antigravity`、`codex`、`claudeAgent`
- **协调入口角色**：`coordinator`
- **默认审查角色**：`reviewer`

> 每次新线程首次委派前，先调用一次 `orchestrator_capabilities` 核对本机可用 Provider、模型 ID 与选项键名；首选 Provider 不可用、未登录或触达限额时，只在用户授权和运行时允许的范围内按降级链路显式切换，并在报告中注明原因。

## 1. 角色目录

下表列出所有角色的触发条件、精确模型绑定、隔离级别与显式降级顺序。

| roleId | 角色名 | 何时调用（description） | 主要模型（精确绑定） | 推理强度策略 | 隔离与权限 | 显式降级链路 |
| --- | --- | --- | --- | --- | --- | --- |
| `coordinator` | 总协调员 | 在仓库外部运行目录独占维护 SPEC.md（不提交至 Git 历史）：先起草 SPEC.md（写清功能目标、涉及文件、文档与界面文案同步范围、风险和验证计划），提交方案后暂停等待用户批准；获批后以绝对路径传递外部 SPEC.md，按互不重叠的文件范围拆分功能并多实例并行派发，负责泳道防撞、组织独立审查（实质性修复发回原执行者）、验收汇总与合入协调，在同目录 STATE.md 记录泳道状态并在合入后回收 worktree 与分支；功能验收通过后，将 SPEC.md 中新增或变更的功能同步更新至 README.md、CHANGELOG.md 和涉及的界面文案；其他业务代码仅 ≤10 行不值得交接的极小改动才亲自动手。 | 1. `antigravity` → `gemini-4-carbon`，`options: {"thought_level":"high"}`<br>2. `codex` → `gpt-6.2-astra`，`options: {"reasoningEffort":"high"}` | 默认 high；复杂架构拆分或棘手问题可将模型升至 xhigh / max。 | delegateRole: `general`<br>isolation: `shared`<br>permissions: `orchestrate` | 无 |
| `executor` | 并行执行者 | 可由 coordinator 多实例并行派发，负责独立 Worktree 内的功能开发、多文件重构、模块实现、测试补齐、文档同步与审查修复；动工前须只读查阅外部 SPEC.md 对应章节，严禁擅自修改 SPEC.md 或将其提交进 Git 仓库，遇必须偏离时立即上报协调员。 | 1. `antigravity` → `gemini-4-neon`，`options: {"thought_level":"high"}`<br>2. `codex` → `gpt-6.2-sol`，`options: {"reasoningEffort":"high"}`<br>3. `claudeAgent` → `claude-opus-5-5`，`options: {"effort":"high"}` | 默认 high；复杂模块或疑难修复可将模型升至 xhigh / max。 | delegateRole: `implementation`<br>isolation: `worktree`<br>permissions: `read-write`<br>review: `reviewer` | `antigravity` → `claude-opus-5-5`，`options: {"thought_level":"high"}` |
| `reviewer` | 独立审查官 | 强制执行写-审分离，以外部 SPEC.md 对应章节为审查基准，在全新上下文中独立只读审查核心/高风险交付（目标一致性、diff、涉及文件范围、风险缓解、验证计划与测试质量），亦可承接只读安全/架构第二意见。 | `codex` → `gpt-6.2-sol`，`options: {"reasoningEffort":"ultra"}` | 审查默认 ultra（轻量文档或小改动可用 high / xhigh）。 | delegateRole: `review`<br>isolation: `shared`<br>permissions: `read-only` | 1. `codex` → `gpt-6.2-astra`，`options: {"reasoningEffort":"ultra"}`<br>2. `antigravity` → `gemini-4-neon`，`options: {"thought_level":"xhigh"}` |

## 2. 主会话与选型说明

派发任务与多实例并行调度时遵循以下选型规则：

- **主会话即 `coordinator`**：触发 `multi-agent-workflow` 时，当前主会话默认承担协调职责（Agent 无法在运行时改写自身主会话模型）。如需严格使用推荐协调模型，可手动切换主会话模型，或在用户明确要求新开顶层会话时通过 `t3_thread_launch` 指定 `modelSelection`。
- **多目标模型池均衡分配**：若同一角色配置了多个 `targets`（如并行 `executor`），并行派发时在各目标间按任务特点与配额均衡轮换分配。

## 3. `delegate_task` 标准调用示例

向可委派角色发起子任务前，先核对以下通用约束：

- 写代码角色（`permissions: "read-write"`）固定使用 `isolation: "worktree"` 与 `mode: "async"`；只读角色使用 `isolation: "shared"` 或 `isolation: "worktree"`。
- 每次新审查或复审都发起全新的 `delegate_task`，禁止使用 `t3_thread_send` 让原实现者自审或复审。
- 审查要求的实质性修复用 `t3_thread_send` 发回原执行者的 `childThreadId`（按 `templates/repair-followup.md`），在原 Worktree 与分支上继续提交；派发、修复与复审后同步更新运行目录中的 `STATE.md`。
- `clientRequestId` 使用语义化唯一键，例如 `<repo>-<feature>-executor-r1`。

### 角色 `executor`（并行执行者：antigravity / gemini-4-neon (thought_level="high")）

以下请求体使用 `executor` 的首选模型发起异步任务，`task` 字段填入按 `contract-implementation.md` 编写的冻结契约：

```json
{
  "task": "your_frozen_contract_from_contract-implementation.md",
  "isolation": "worktree",
  "mode": "async",
  "role": "implementation",
  "clientRequestId": "team-task-executor-r1",
  "target": {
    "providerInstanceId": "antigravity",
    "model": "gemini-4-neon",
    "options": {
      "thought_level": "high"
    }
  }
}
```

### 角色 `reviewer`（独立审查官：codex / gpt-6.2-sol (reasoningEffort="ultra")）

以下请求体使用 `reviewer` 的首选模型发起异步任务，`task` 字段填入按 `contract-review.md` 编写的冻结契约：

```json
{
  "task": "your_frozen_contract_from_contract-review.md",
  "isolation": "shared",
  "mode": "async",
  "role": "review",
  "clientRequestId": "team-task-reviewer-r1",
  "target": {
    "providerInstanceId": "codex",
    "model": "gpt-6.2-sol",
    "options": {
      "reasoningEffort": "ultra"
    }
  }
}
```

## 4. 角色专属核对清单

派发对应角色时，将以下清单条目合并到冻结任务契约的验收或审查部分。

### `coordinator`（总协调员）

- 在仓库外部运行目录起草 SPEC.md（不入 Git 历史），写清功能目标、涉及文件、文档与界面文案同步范围、风险和验证计划
- 提交方案后暂停，等待用户批准再写功能代码
- 获批后在交接简报中以绝对路径传递外部 SPEC.md（受限沙箱附章节摘要），按互不重叠的文件范围（Owned Paths）拆分功能并派发
- 功能验收通过后，对照外部 SPEC.md 更新或统筹收口涉及的 README.md、CHANGELOG.md 和界面文案，并在触及代码文案时重跑强制验收门禁

### `executor`（并行执行者）

- 动工前先阅读外部 SPEC.md 对应章节；发现必须偏离方案时立即停止并上报协调员，严禁擅自修改 SPEC.md 或将其提交进 Git 仓库
- 严格限制改动在 Owned Paths 内，不触碰 Forbidden Paths（含外部 SPEC.md 路径）
- 在当前 Worktree 跑通项目强制验收命令并原样粘贴最后 20 行输出
- 如改动 Web/HTTP/UI，使用分配端口完成预览自检后关闭服务与标签页

### `reviewer`（独立审查官）

- 对标外部 SPEC.md：逐项核对实现是否满足 SPEC.md 的功能目标、涉及文件范围、风险缓解措施与验证计划
- 范围纪律：确认改动严格位于 Owned Paths 内且无多余编辑（未擅自修改 SPEC.md 或将其误提交进 Git 仓库）
- 正确性与边界：核对契约一致性、错误处理、边界条件与回归风险
- 安全与工程不变量：逐条核对项目红线与安全边界
- 测试质量：确认测试确定性、离线可复现且断言有效覆盖改动

> 若当前运行时未直接暴露 `delegate_task` MCP 工具但存在 `T3_ACP_MCP_NODE`，按 T3 Code 规则通过 `acp-mcp-call delegate_task '<json>'` 发起。
