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

  const rawDepth = rawConfig.defaults?.maxDelegationDepth;
  if (rawDepth !== undefined && (!Number.isInteger(rawDepth) || rawDepth < 1 || rawDepth > 2)) {
    errors.push(`defaults.maxDelegationDepth "${rawDepth}" must be an integer between 1 and 2.`);
  }
  const rawTimeout = rawConfig.defaults?.taskTimeoutMinutes;
  if (rawTimeout !== undefined && (!Number.isInteger(rawTimeout) || rawTimeout < 1 || rawTimeout > 120)) {
    errors.push(`defaults.taskTimeoutMinutes "${rawTimeout}" must be an integer between 1 and 120.`);
  }
  const rawMaxRounds = rawConfig.defaults?.maxReviewRounds;
  if (rawMaxRounds !== undefined && (!Number.isInteger(rawMaxRounds) || rawMaxRounds < 1 || rawMaxRounds > 5)) {
    errors.push(`defaults.maxReviewRounds "${rawMaxRounds}" must be an integer between 1 and 5.`);
  }
  const rawMaxHandoffs = rawConfig.defaults?.maxHandoffs;
  if (rawMaxHandoffs !== undefined && (!Number.isInteger(rawMaxHandoffs) || rawMaxHandoffs < 1 || rawMaxHandoffs > 10)) {
    errors.push(`defaults.maxHandoffs "${rawMaxHandoffs}" must be an integer between 1 and 10.`);
  }

  const normalized = {
    schemaVersion: 1,
    updatedAt: rawConfig.updatedAt || new Date().toISOString(),
    // 保留独立配置标记，项目文件在增删角色后仍保持不继承全局
    ...(rawConfig.inherit === false ? { inherit: false } : {}),
    providers: {
      enabled: enabledProviders,
      disabled: disabledProviders,
    },
    defaults: {
      coordinatorRoleId,
      defaultReviewRoleId,
      maxDelegationDepth: Number.isInteger(rawDepth) ? rawDepth : 1,
      taskTimeoutMinutes: Number.isInteger(rawTimeout) ? rawTimeout : 25,
      ...(Number.isInteger(rawMaxRounds) ? { maxReviewRounds: rawMaxRounds } : {}),
      ...(Number.isInteger(rawMaxHandoffs) ? { maxHandoffs: rawMaxHandoffs } : {}),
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
    return 'None';
  }
  return targets
    .map((target, idx) => {
      const prefix = targets.length > 1 ? `${idx + 1}. ` : '';
      const opts =
        target.options && Object.keys(target.options).length > 0
          ? `, \`options: ${JSON.stringify(target.options)}\``
          : '';
      return `${prefix}\`${target.providerInstanceId}\` → \`${target.model}\`${opts}`;
    })
    .join('<br>');
}

/**
 * Render a human- & agent-readable Role Catalog Markdown from team.json.
 */
export function renderRolesMarkdown(config, meta = {}) {
  const enabledList = (config.providers?.enabled || []).map((p) => `\`${p}\``).join(', ') || 'None';

  const roleNames = config.roles.map((r) => `\`${r.id}\``).join(', ');
  // 来源说明分三种：--show-roles 实时输出、Skill 内置目录、全局配置旁的 roles.md
  const layers = Array.isArray(meta.layers) ? meta.layers : [];
  const layerPaths = layers.map((layer) => `\`${layer.path}\` (${layer.scope})`).join(' + ');
  let sourceNote;
  if (meta.live) {
    sourceNote = `> Printed by \`init.mjs --show-roles\` from the effective config ${layerPaths || '(unknown)'}. It reflects the config at the moment it was printed: run the command again after any config change and do not save this output as a file.`;
  } else if (meta.builtin) {
    sourceNote = '> This document is generated from the built-in default config `config/team.default.json` with `init.mjs --sync-skill-roles`. The effective config on a machine may differ; check it with `init.mjs --show-roles`.';
  } else if (meta.configPath) {
    sourceNote = `> This document is generated by the \`multi-agent-workflow\` scripts from \`${meta.configPath}\`. Update it with \`init.mjs\` or \`create-role.mjs\`; manual edits will drift. Projects can add overlays on top of this config; inside a project, run \`init.mjs --show-roles\` for the effective catalog.`;
  } else {
    sourceNote = '> This document is generated from the `multi-agent-workflow` config. Update it with `scripts/init.mjs` or `scripts/create-role.mjs`.';
  }

  const summaryItems = [
    `- **Enabled Providers**: ${enabledList}`,
    `- **Coordinator role**: \`${config.defaults?.coordinatorRoleId || 'coordinator'}\``,
  ];
  // 多层合并时列出每个角色来自哪一层
  if (layers.length > 1 && meta.roleSources) {
    const sourceText = config.roles
      .map((r) => `\`${r.id}\` (${meta.roleSources[r.id] || 'unknown'})`)
      .join(', ');
    summaryItems.push(`- **Role sources**: ${sourceText}`);
  }
  if (config.defaults?.defaultReviewRoleId) {
    summaryItems.push(`- **Default review role**: \`${config.defaults.defaultReviewRoleId}\``);
  }

  const lines = [
    '# Multi-Agent Workflow Role Catalog and Exact Model Bindings',
    '',
    `This catalog summarizes the ${config.roles.length} roles in the current team config (${roleNames}), their model bindings, permission and isolation boundaries and fallback chains, for the coordinator to check before dispatching tasks.`,
    '',
    sourceNote,
    '',
    'Current team config summary:',
    '',
    ...summaryItems,
    '',
    '> Before the first delegation in each new thread, call `orchestrator_capabilities` once to check the Providers, model IDs and option keys available on this machine. When the preferred Provider is unavailable, signed out or rate-limited, switch explicitly along the fallback chain only within the bounds of user authorization and what the runtime allows, and note the reason in the report.',
    '',
    '## 1. Role Catalog',
    '',
    'The table below lists each role\'s trigger conditions, exact model bindings, isolation level and explicit fallback order.',
    '',
    '| roleId | Name | When to invoke (description) | Primary models (exact bindings) | Reasoning policy | Isolation and permissions | Explicit fallback chain |',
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
      `| \`${escapeTableCell(role.id)}\` | ${escapeTableCell(role.name)} | ${escapeTableCell(role.description)} | ${formatTargetListHtml(role.targets)} | ${escapeTableCell(role.reasoningPolicy || 'Model default')} | ${permText} | ${formatTargetListHtml(role.fallbacks)} |`,
    );
  }

  lines.push(
    '',
    '## 2. Main Session and Model Selection',
    '',
    'Follow these selection rules when dispatching tasks and scheduling parallel instances:',
    '',
    `- **The main session is \`${config.defaults?.coordinatorRoleId || 'coordinator'}\`**: when \`multi-agent-workflow\` is triggered, the current main session takes on coordination by default (an agent cannot change its own main session model at runtime). To strictly use the recommended coordinator model, switch the main session model manually, or set \`modelSelection\` via \`t3_thread_launch\` when the user explicitly asks for a new top-level session.`,
    '- **Balance across the target model pool**: when a role has several `targets` (such as parallel `executor`s), rotate parallel dispatches across the targets based on task characteristics and quota.',
    '',
    '## 3. `delegate_task` Standard Call Examples',
    '',
    'Before starting a child task for a delegatable role, check these general constraints:',
    '',
    '- Code-writing roles (`permissions: "read-write"`) always use `isolation: "worktree"` and `mode: "async"`; read-only roles use `isolation: "shared"` or `isolation: "worktree"`.',
    '- Every new review or re-review starts a fresh `delegate_task`; never use `t3_thread_send` to have the original implementer review or re-review its own work.',
    '- Substantive fixes required by review are sent with `t3_thread_send` to the original executor\'s `childThreadId`, which keeps committing on the original worktree and branch; log every dispatch, repair and re-review via `run-state.mjs append`.',
    '- `clientRequestId` uses a semantic unique key, for example `<repo>-<feature>-executor-r1`.',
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
      `### Role \`${role.id}\` (${role.name}: ${formatTarget(primary)})`,
      '',
      `This payload starts an async task on \`${role.id}\`'s preferred model; fill the \`task\` field with a frozen contract written from \`${contractRef}\`:`,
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
      '## 4. Role-Specific Checklists',
      '',
      'When dispatching a role, merge its checklist items into the acceptance or review section of the frozen task contract.',
      '',
    );
    for (const role of rolesWithChecklist) {
      lines.push(`### \`${role.id}\` (${role.name})`, '');
      for (const item of role.checklist) {
        lines.push(`- ${item}`);
      }
      lines.push('');
    }
  }

  lines.push(
    '> If the current runtime does not expose the `delegate_task` MCP tool directly but `T3_ACP_MCP_NODE` is set, start it via `acp-mcp-call delegate_task \'<json>\'` per T3 Code rules.',
    '',
  );

  return lines.join('\n');
}

export const SHARED_PROHIBITIONS = [
  'Delegation depth limit `Depth <= 1`: never spawn child agents or call `delegate_task`',
  'Never modify external `SPEC.md` or commit it into Git; stop and report if deviation is required',
  'Never edit `.env*`, migrations, CI/CD, install/upgrade dependencies, `git push`, merge into main, delete resources or incur costs without explicit user approval',
];

/** 无磁盘模板时由结构化角色字段直接生成七字段交接契约，减少对非结构化散文模板的依赖。 */
export function buildStructuredContract(role) {
  const checklistBlock =
    role.checklist && role.checklist.length > 0
      ? role.checklist.map((item) => `- ${item}`).join('\n')
      : '- Meet every acceptance criterion and project security invariant';
  const modeLabel =
    role.kind === 'reviewer'
      ? 'independent read-only review'
      : role.permissions === 'read-only'
        ? 'read-only analysis'
        : 'read-write implementation, isolated worktree';
  const extraProhibition =
    role.permissions === 'read-only'
      ? '- Read-only only: never modify any repository file (checked by `run-state.mjs guard-after`)'
      : '- Stay strictly inside Owned Paths; never edit Forbidden Paths';
  const deliverables =
    role.kind === 'reviewer'
      ? [
          '- Verdict: `PASS` or `CHANGES_REQUESTED`',
          '- Issues by severity (`[BLOCKER]`/`[MAJOR]`/`[MINOR]`/`[NIT]`) with `file:line` and concrete fix',
          '- Read-only verification commands run and output summary',
        ]
      : role.permissions === 'read-only'
        ? [
            '- Direct conclusion with `file:line` evidence and read-only command output',
            '- Trade-offs, risks and conflict-free lane split (if applicable)',
          ]
        : [
            '- Summary and exact paths of changed files',
            '- Commands run in this worktree, exit codes and verbatim last 20 lines of test output',
            '- Branch name, HEAD SHA and open risks/blockers ("None" if none)',
          ];

  return [
    `## Handoff Brief (${modeLabel})`,
    '',
    `Recipient: \`${role.id}\` / \`<provider>\` / \`<model>\` / \`<options>\``,
    `Role: \`${role.id}\`: ${role.name} (${modeLabel})`,
    'Goal: `<one verifiable sentence>`',
    'Context:',
    '- Workspace / target: `<repo path, branch, commit or worktree>`',
    '- Spec / plan: `<external SPEC.md absolute path + sections, or inlined Light Plan>`',
    '- Owned Paths / focus: `<paths>`',
    'Done criteria:',
    checklistBlock,
    '- Mandatory acceptance command exits `0`',
    'Prohibitions:',
    extraProhibition,
    ...SHARED_PROHIBITIONS.map((item) => `- ${item}`),
    'Deliverables:',
    ...deliverables,
    '',
  ].join('\n');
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
  if (!fs.existsSync(templatePath)) {
    return buildStructuredContract(role);
  }
  const templateText = fs.readFileSync(templatePath, 'utf8');
  const checklistBlock =
    role.checklist && role.checklist.length > 0
      ? role.checklist.map((item) => `- ${item}`).join('\n')
      : '- Follow the project\'s established engineering conventions, acceptance commands and security red lines';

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
