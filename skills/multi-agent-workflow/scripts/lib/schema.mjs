import fs from 'node:fs';
import path from 'node:path';
import {
  formatTarget,
  validateTargetAgainstCapabilities,
} from './capabilities.mjs';
import { DEFAULT_TEAM_CONFIG_PATH, TEMPLATES_DIR } from './paths.mjs';

export const VALID_KINDS = ['coordinator', 'worker', 'reviewer', 'researcher', 'custom'];
export const VALID_DELEGATE_ROLES = [
  'implementation',
  'research',
  'review',
  'design',
  'test',
  'general',
];
export const VALID_ISOLATIONS = ['worktree', 'shared'];
export const VALID_PERMISSIONS = ['orchestrate', 'read-write', 'read-only'];
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

export function loadDefaultTeamConfig() {
  const text = fs.readFileSync(DEFAULT_TEAM_CONFIG_PATH, 'utf8');
  return JSON.parse(text);
}

export function loadTeamConfigFile(filePath) {
  const resolved = path.resolve(filePath);
  const text = fs.readFileSync(resolved, 'utf8');
  return JSON.parse(text);
}

export function saveTeamConfigFile(filePath, config) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const stamped = {
    ...config,
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(resolved, `${JSON.stringify(stamped, null, 2)}\n`, 'utf8');
  return stamped;
}

export function normalizeTarget(target) {
  const options =
    target && target.options && typeof target.options === 'object' && !Array.isArray(target.options)
      ? { ...target.options }
      : {};
  return {
    providerInstanceId: String(target?.providerInstanceId || '').trim(),
    model: String(target?.model || '').trim(),
    options,
  };
}

export function normalizeRole(role) {
  const kind = VALID_KINDS.includes(role?.kind) ? role.kind : 'custom';
  const permissions = VALID_PERMISSIONS.includes(role?.permissions)
    ? role.permissions
    : kind === 'coordinator'
      ? 'orchestrate'
      : kind === 'reviewer' || kind === 'researcher'
        ? 'read-only'
        : 'read-write';
  const isolation = VALID_ISOLATIONS.includes(role?.isolation)
    ? role.isolation
    : permissions === 'read-write'
      ? 'worktree'
      : 'shared';
  const delegateRole = VALID_DELEGATE_ROLES.includes(role?.delegateRole)
    ? role.delegateRole
    : kind === 'reviewer'
      ? 'review'
      : kind === 'researcher'
        ? 'research'
        : kind === 'coordinator'
          ? 'general'
          : 'implementation';
  const requiresReview =
    typeof role?.requiresReview === 'boolean'
      ? role.requiresReview
      : permissions === 'read-write';

  const normalized = {
    id: String(role?.id || '').trim(),
    name: String(role?.name || role?.id || '').trim(),
    description: String(role?.description || '').trim(),
    kind,
    delegateRole,
    isolation,
    permissions,
    requiresReview,
    ...(requiresReview && role?.reviewRole ? { reviewRole: String(role.reviewRole).trim() } : {}),
    targets: Array.isArray(role?.targets) ? role.targets.map(normalizeTarget) : [],
    fallbacks: Array.isArray(role?.fallbacks) ? role.fallbacks.map(normalizeTarget) : [],
    reasoningPolicy: String(role?.reasoningPolicy || '').trim(),
    contractTemplate:
      role?.contractTemplate === null
        ? null
        : typeof role?.contractTemplate === 'string' && role.contractTemplate.trim()
          ? role.contractTemplate.trim()
          : kind === 'coordinator'
            ? null
            : kind === 'reviewer'
              ? 'contract-review.md'
              : kind === 'researcher'
                ? 'contract-research.md'
                : 'contract-implementation.md',
    checklist: Array.isArray(role?.checklist)
      ? role.checklist.map((item) => String(item).trim()).filter(Boolean)
      : [],
  };

  return normalized;
}

export function validateRole(role, { capabilities = null, allRoleIds = null } = {}) {
  const errors = [];
  const warnings = [];

  if (!role || typeof role !== 'object') {
    return { valid: false, errors: ['Role must be an object.'], warnings };
  }

  if (!ROLE_ID_PATTERN.test(role.id || '')) {
    errors.push(
      `Role id "${role.id || ''}" is invalid. Must match ${ROLE_ID_PATTERN} (2-32 lowercase letters, digits, "-" or "_").`,
    );
  }
  if (!role.name || !String(role.name).trim()) {
    errors.push(`Role "${role.id || '?'}": name is required.`);
  }
  if (!role.description || !String(role.description).trim()) {
    errors.push(`Role "${role.id || '?'}": description (when to invoke) is required.`);
  }
  if (!VALID_KINDS.includes(role.kind)) {
    errors.push(
      `Role "${role.id}": kind "${role.kind}" is invalid. Allowed: ${VALID_KINDS.join(', ')}.`,
    );
  }
  if (!VALID_DELEGATE_ROLES.includes(role.delegateRole)) {
    errors.push(
      `Role "${role.id}": delegateRole "${role.delegateRole}" is invalid. Allowed: ${VALID_DELEGATE_ROLES.join(', ')}.`,
    );
  }
  if (!VALID_ISOLATIONS.includes(role.isolation)) {
    errors.push(
      `Role "${role.id}": isolation "${role.isolation}" is invalid. Allowed: ${VALID_ISOLATIONS.join(', ')}.`,
    );
  }
  if (!VALID_PERMISSIONS.includes(role.permissions)) {
    errors.push(
      `Role "${role.id}": permissions "${role.permissions}" is invalid. Allowed: ${VALID_PERMISSIONS.join(', ')}.`,
    );
  }
  if (role.permissions === 'read-write' && role.isolation !== 'worktree') {
    warnings.push(
      `Role "${role.id}": read-write roles should normally use isolation="worktree" to avoid conflicts.`,
    );
  }

  if (!Array.isArray(role.targets) || role.targets.length === 0) {
    errors.push(`Role "${role.id}": at least one target binding is required.`);
  } else {
    role.targets.forEach((target, idx) => {
      if (!target.providerInstanceId || !target.model) {
        errors.push(
          `Role "${role.id}": targets[${idx}] must include non-empty providerInstanceId and model.`,
        );
        return;
      }
      if (capabilities) {
        const check = validateTargetAgainstCapabilities(
          target,
          capabilities,
          `role "${role.id}" targets[${idx}]`,
        );
        errors.push(...check.errors);
        warnings.push(...check.warnings);
      }
    });
  }

  if (Array.isArray(role.fallbacks)) {
    role.fallbacks.forEach((target, idx) => {
      if (!target.providerInstanceId || !target.model) {
        errors.push(
          `Role "${role.id}": fallbacks[${idx}] must include non-empty providerInstanceId and model.`,
        );
        return;
      }
      if (capabilities) {
        const check = validateTargetAgainstCapabilities(
          target,
          capabilities,
          `role "${role.id}" fallbacks[${idx}]`,
        );
        errors.push(...check.errors);
        warnings.push(...check.warnings);
      }
    });
  }

  if (role.requiresReview && role.reviewRole && allRoleIds && !allRoleIds.has(role.reviewRole)) {
    warnings.push(
      `Role "${role.id}": reviewRole "${role.reviewRole}" does not exist in roles list.`,
    );
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateTeamConfig(rawConfig, { capabilities = null } = {}) {
  const errors = [];
  const warnings = [];

  if (!rawConfig || typeof rawConfig !== 'object') {
    return { valid: false, errors: ['Team config must be a JSON object.'], warnings, normalized: null };
  }

  if (rawConfig.schemaVersion !== 1) {
    errors.push(`Unsupported schemaVersion "${rawConfig.schemaVersion}". Expected 1.`);
  }

  const enabledProviders = Array.isArray(rawConfig.providers?.enabled)
    ? [...new Set(rawConfig.providers.enabled.map((p) => String(p).trim()).filter(Boolean))]
    : [];
  const disabledProviders = Array.isArray(rawConfig.providers?.disabled)
    ? [...new Set(rawConfig.providers.disabled.map((p) => String(p).trim()).filter(Boolean))]
    : [];

  if (enabledProviders.length === 0) {
    errors.push('providers.enabled must include at least one providerInstanceId.');
  }

  const rawRoles = Array.isArray(rawConfig.roles) ? rawConfig.roles : [];
  if (rawRoles.length === 0) {
    errors.push('roles must be a non-empty array.');
  }

  const normalizedRoles = rawRoles.map(normalizeRole);
  const roleIdSet = new Set();
  for (const role of normalizedRoles) {
    if (roleIdSet.has(role.id)) {
      errors.push(`Duplicate role id "${role.id}".`);
    }
    roleIdSet.add(role.id);
  }

  for (const role of normalizedRoles) {
    const check = validateRole(role, { capabilities, allRoleIds: roleIdSet });
    errors.push(...check.errors);
    warnings.push(...check.warnings);

    for (const target of [...role.targets, ...role.fallbacks]) {
      if (disabledProviders.includes(target.providerInstanceId)) {
        errors.push(
          `Role "${role.id}": target uses provider "${target.providerInstanceId}" which is listed in providers.disabled.`,
        );
      }
    }
  }

  const coordinatorRoleId = rawConfig.defaults?.coordinatorRoleId || 'coordinator';
  if (!roleIdSet.has(coordinatorRoleId)) {
    errors.push(`defaults.coordinatorRoleId "${coordinatorRoleId}" does not match any role id.`);
  }

  const defaultReviewRoleId = rawConfig.defaults?.defaultReviewRoleId || null;
  if (defaultReviewRoleId && !roleIdSet.has(defaultReviewRoleId)) {
    warnings.push(
      `defaults.defaultReviewRoleId "${defaultReviewRoleId}" does not match any role id.`,
    );
  }

  const normalized = {
    schemaVersion: 1,
    updatedAt: rawConfig.updatedAt || new Date().toISOString(),
    providers: {
      enabled: enabledProviders,
      disabled: disabledProviders,
    },
    defaults: {
      coordinatorRoleId,
      defaultReviewRoleId,
      maxDelegationDepth:
        typeof rawConfig.defaults?.maxDelegationDepth === 'number'
          ? rawConfig.defaults.maxDelegationDepth
          : 1,
      taskTimeoutMinutes:
        typeof rawConfig.defaults?.taskTimeoutMinutes === 'number'
          ? rawConfig.defaults.taskTimeoutMinutes
          : 25,
    },
    roles: normalizedRoles,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized,
  };
}

function escapeTableCell(text) {
  return String(text || '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>');
}

function formatTargetListHtml(targets) {
  if (!targets || targets.length === 0) {
    return '无';
  }
  return targets
    .map((target, idx) => {
      const prefix = targets.length > 1 ? `${idx + 1}. ` : '';
      const opts =
        target.options && Object.keys(target.options).length > 0
          ? `，\`options: ${JSON.stringify(target.options)}\``
          : '';
      return `${prefix}\`${target.providerInstanceId}\` → \`${target.model}\`${opts}`;
    })
    .join('<br>');
}

/**
 * Render a human- & agent-readable Role Catalog Markdown from team.json.
 */
export function renderRolesMarkdown(config, meta = {}) {
  const enabledList = (config.providers?.enabled || []).map((p) => `\`${p}\``).join('、') || '无';

  const roleNames = config.roles.map((r) => `\`${r.id}\``).join('、');
  const sourceNote = meta.configPath
    ? `> 本文档由 \`multi-agent-workflow\` 脚本根据 \`${meta.configPath}\` 自动生成。请使用 \`init.mjs\` 或 \`create-role.mjs\` 更新，避免手工修改导致漂移。`
    : '> 本文档由 `multi-agent-workflow` 配置自动生成。请使用 `scripts/init.mjs` 或 `scripts/create-role.mjs` 更新。';

  const summaryItems = [
    `- **启用 Provider**：${enabledList}`,
    `- **协调入口角色**：\`${config.defaults?.coordinatorRoleId || 'coordinator'}\``,
  ];
  if (config.defaults?.defaultReviewRoleId) {
    summaryItems.push(`- **默认审查角色**：\`${config.defaults.defaultReviewRoleId}\``);
  }

  const lines = [
    '# Multi-Agent Workflow 角色目录与精确模型绑定',
    '',
    `本目录汇总当前团队配置的 ${config.roles.length} 个角色（${roleNames}）、模型绑定、权限隔离边界与降级链路，供总协调员在派发任务前核对。`,
    '',
    sourceNote,
    '',
    '当前团队配置摘要：',
    '',
    ...summaryItems,
    '',
    '> 每次新线程首次委派前，先调用一次 `orchestrator_capabilities` 核对本机可用 Provider、模型 ID 与选项键名；首选 Provider 不可用、未登录或触达限额时，只在用户授权和运行时允许的范围内按降级链路显式切换，并在报告中注明原因。',
    '',
    '## 1. 角色目录',
    '',
    '下表列出所有角色的触发条件、精确模型绑定、隔离级别与显式降级顺序。',
    '',
    '| roleId | 角色名 | 何时调用（description） | 主要模型（精确绑定） | 推理强度策略 | 隔离与权限 | 显式降级链路 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const role of config.roles) {
    const permText = [
      `delegateRole: \`${role.delegateRole}\``,
      `isolation: \`${role.isolation}\``,
      `permissions: \`${role.permissions}\``,
      role.requiresReview && role.reviewRole ? `review: \`${role.reviewRole}\`` : null,
    ]
      .filter(Boolean)
      .join('<br>');

    lines.push(
      `| \`${escapeTableCell(role.id)}\` | ${escapeTableCell(role.name)} | ${escapeTableCell(role.description)} | ${formatTargetListHtml(role.targets)} | ${escapeTableCell(role.reasoningPolicy || '按模型默认配置')} | ${permText} | ${formatTargetListHtml(role.fallbacks)} |`,
    );
  }

  lines.push(
    '',
    '## 2. 主会话与选型说明',
    '',
    '派发任务与多实例并行调度时遵循以下选型规则：',
    '',
    `- **主会话即 \`${config.defaults?.coordinatorRoleId || 'coordinator'}\`**：触发 \`multi-agent-workflow\` 时，当前主会话默认承担协调职责（Agent 无法在运行时改写自身主会话模型）。如需严格使用推荐协调模型，可手动切换主会话模型，或在用户明确要求新开顶层会话时通过 \`t3_thread_launch\` 指定 \`modelSelection\`。`,
    '- **多目标模型池均衡分配**：若同一角色配置了多个 `targets`（如并行 `executor`），并行派发时在各目标间按任务特点与配额均衡轮换分配。',
    '',
    '## 3. `delegate_task` 标准调用示例',
    '',
    '向可委派角色发起子任务前，先核对以下通用约束：',
    '',
    '- 写代码角色（`permissions: "read-write"`）固定使用 `isolation: "worktree"` 与 `mode: "async"`；只读角色使用 `isolation: "shared"` 或 `isolation: "worktree"`。',
    '- 每次新审查或复审都发起全新的 `delegate_task`，禁止使用 `t3_thread_send` 让原实现者自审或复审。',
    '- 审查要求的实质性修复用 `t3_thread_send` 发回原执行者的 `childThreadId`（按 `templates/repair-followup.md`），在原 Worktree 与分支上继续提交；派发、修复与复审后同步更新运行目录中的 `STATE.md`。',
    '- `clientRequestId` 使用语义化唯一键，例如 `<repo>-<feature>-executor-r1`。',
    '',
  );

  const delegatableRoles = config.roles.filter((r) => r.kind !== 'coordinator');
  for (const role of delegatableRoles) {
    const primary = role.targets[0];
    if (!primary) continue;
    const contractRef = role.contractTemplate || 'contracts.md';
    const samplePayload = {
      task: `your_frozen_contract_from_${contractRef.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      isolation: role.isolation,
      mode: 'async',
      role: role.delegateRole,
      clientRequestId: `team-task-${role.id}-r1`,
      target: {
        providerInstanceId: primary.providerInstanceId,
        model: primary.model,
        ...(primary.options && Object.keys(primary.options).length > 0
          ? { options: primary.options }
          : {}),
      },
    };
    lines.push(
      `### 角色 \`${role.id}\`（${role.name}：${formatTarget(primary)}）`,
      '',
      `以下请求体使用 \`${role.id}\` 的首选模型发起异步任务，\`task\` 字段填入按 \`${contractRef}\` 编写的冻结契约：`,
      '',
      '```json',
      JSON.stringify(samplePayload, null, 2),
      '```',
      '',
    );
  }

  const rolesWithChecklist = config.roles.filter((r) => r.checklist && r.checklist.length > 0);
  if (rolesWithChecklist.length > 0) {
    lines.push(
      '## 4. 角色专属核对清单',
      '',
      '派发对应角色时，将以下清单条目合并到冻结任务契约的验收或审查部分。',
      '',
    );
    for (const role of rolesWithChecklist) {
      lines.push(`### \`${role.id}\`（${role.name}）`, '');
      for (const item of role.checklist) {
        lines.push(`- ${item}`);
      }
      lines.push('');
    }
  }

  lines.push(
    '> 若当前运行时未直接暴露 `delegate_task` MCP 工具但存在 `T3_ACP_MCP_NODE`，按 T3 Code 规则通过 `acp-mcp-call delegate_task \'<json>\'` 发起。',
    '',
  );

  return lines.join('\n');
}

export function renderRoleContractContent(role, templatesDir = TEMPLATES_DIR) {
  const baseTemplateName =
    role.contractTemplate && fs.existsSync(path.join(templatesDir, role.contractTemplate))
      ? role.contractTemplate
      : role.kind === 'reviewer'
        ? 'contract-review.md'
        : role.kind === 'researcher' || role.permissions === 'read-only'
          ? 'contract-research.md'
          : 'contract-implementation.md';

  const templatePath = path.join(templatesDir, baseTemplateName);
  const templateText = fs.readFileSync(templatePath, 'utf8');
  const checklistBlock =
    role.checklist && role.checklist.length > 0
      ? role.checklist.map((item) => `- ${item}`).join('\n')
      : '- 遵循项目既定工程规范、验收命令与安全红线';

  return templateText
    .replaceAll('{{ROLE_ID}}', role.id)
    .replaceAll('{{ROLE_NAME}}', role.name)
    .replaceAll('{{ROLE_CHECKLIST}}', checklistBlock);
}

export function scaffoldRoleContract(role, { templatesDir = TEMPLATES_DIR, outputDir }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const fileName = `contract-${role.id}.md`;
  const targetPath = path.join(outputDir, fileName);
  const content = renderRoleContractContent(role, templatesDir);
  fs.writeFileSync(targetPath, content, 'utf8');
  return { fileName, targetPath };
}
