// 团队配置分层：叠加合并、排除、精简、角色增删，以及按 T3 能力校验目标模型。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { SCRIPTS_DIR, makeTempDir, quiet, removeDir, write } from './helpers.mjs';
import {
  loadEffectiveTeamConfig,
  mergeTeamLayers,
  normalizeOverlay,
  pruneInheritedOverlay,
} from '../skills/multi-agent-workflow/scripts/lib/config.mjs';
import {
  buildStructuredContract,
  loadDefaultTeamConfig,
  renderRoleContractContent,
  validateTeamConfig,
} from '../skills/multi-agent-workflow/scripts/lib/schema.mjs';
import { runInit } from '../skills/multi-agent-workflow/scripts/init.mjs';
import {
  loadCapabilities,
  normalizeCapabilities,
  validateTargetAgainstCapabilities,
} from '../skills/multi-agent-workflow/scripts/lib/capabilities.mjs';
import { deleteRoleFromOverlay, upsertRoleInOverlay } from '../skills/multi-agent-workflow/scripts/create-role.mjs';

function role(id, overrides = {}) {
  return {
    id,
    name: `Role ${id}`,
    description: `Handles ${id} work`,
    kind: 'worker',
    delegateRole: 'implementation',
    isolation: 'worktree',
    permissions: 'read-write',
    requiresReview: false,
    targets: [{ providerInstanceId: 'codex', model: 'gpt-x', options: { reasoningEffort: 'high' } }],
    fallbacks: [],
    checklist: [],
    ...overrides,
  };
}

const CAPABILITIES = {
  providers: [
    {
      providerInstanceId: 'codex',
      models: [{ id: 'gpt-x', options: [{ id: 'reasoningEffort', values: ['low', 'high'] }] }],
      omittedModels: 0,
      canRunChildTask: true,
    },
    { providerInstanceId: 'big', models: [{ id: 'm1', options: [] }], omittedModels: 40, canRunChildTask: true },
    { providerInstanceId: 'off', models: [], canRunChildTask: false, constraints: ['Provider instance is disabled.'] },
  ],
};

describe('mergeTeamLayers', () => {
  const base = {
    schemaVersion: 1,
    providers: { enabled: ['codex', 'claudeAgent'], disabled: ['cursor'] },
    defaults: { coordinatorRoleId: 'coordinator', taskTimeoutMinutes: 25 },
    roles: [role('coordinator'), role('executor'), role('reviewer')],
  };

  test('overlay adds, overrides and excludes roles with correct sources', () => {
    const overlay = normalizeOverlay({
      roles: [role('executor', { name: 'Project executor' }), role('designer')],
      excludeRoles: ['reviewer'],
    });
    const { config, roleSources } = mergeTeamLayers(base, overlay, 'global');
    assert.deepEqual(config.roles.map((r) => r.id), ['coordinator', 'executor', 'designer']);
    assert.equal(config.roles[1].name, 'Project executor');
    assert.deepEqual(roleSources, { coordinator: 'global', executor: 'project-override', designer: 'project' });
  });

  test('provider lists: project enable removes from disabled, project disable removes from enabled', () => {
    const overlay = normalizeOverlay({ providers: { enabled: ['cursor'], disabled: ['claudeAgent'] } });
    const { config } = mergeTeamLayers(base, overlay);
    assert.deepEqual(config.providers.enabled, ['codex', 'cursor']);
    assert.deepEqual(config.providers.disabled, ['claudeAgent']);
  });

  test('defaults are shallow-merged with the overlay winning', () => {
    const { config } = mergeTeamLayers(base, normalizeOverlay({ defaults: { taskTimeoutMinutes: 40 } }));
    assert.deepEqual(config.defaults, { coordinatorRoleId: 'coordinator', taskTimeoutMinutes: 40 });
  });

  test('normalizeOverlay drops excludes for roles the overlay already overrides', () => {
    const overlay = normalizeOverlay({ roles: [role('executor')], excludeRoles: ['executor', 'reviewer', ' '] });
    assert.deepEqual(overlay.excludeRoles, ['reviewer']);
  });

  test('pruneInheritedOverlay keeps only what differs from the base', () => {
    const legacy = { roles: [...base.roles, role('designer')], providers: { ...base.providers }, defaults: { ...base.defaults } };
    const { overlay, removedRoles } = pruneInheritedOverlay(legacy, base);
    assert.deepEqual(removedRoles, ['coordinator', 'executor', 'reviewer']);
    assert.deepEqual(overlay.roles.map((r) => r.id), ['designer']);
    assert.equal(overlay.providers, undefined);
    assert.equal(overlay.defaults, undefined);
  });
});

describe('role overlay maintenance', () => {
  const base = { scope: 'global', config: { ...loadDefaultTeamConfig() } };

  test('adding a project role writes only that role to the overlay', () => {
    const res = upsertRoleInOverlay(normalizeOverlay({}), base, role('designer', {
      targets: [{ providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: {} }],
    }));
    assert.equal(res.action, 'created');
    assert.deepEqual(res.overlay.roles.map((r) => r.id), ['designer']);
    assert.equal(res.roleSources.executor, 'global');
  });

  test('inherited role needs --update and then becomes a project override', () => {
    const executor = base.config.roles.find((r) => r.id === 'executor');
    assert.throws(() => upsertRoleInOverlay(normalizeOverlay({}), base, executor), /inherited from the global config/);
    const res = upsertRoleInOverlay(normalizeOverlay({}), base, { ...executor, name: 'Tweaked' }, { update: true });
    assert.equal(res.action, 'overridden');
    assert.equal(res.roleSources.executor, 'project-override');
  });

  test('deleting an inherited role excludes it without touching the base', () => {
    const res = deleteRoleFromOverlay(normalizeOverlay({}), base, 'executor');
    assert.equal(res.action, 'excluded');
    assert.deepEqual(res.overlay.excludeRoles, ['executor']);
    assert.ok(base.config.roles.some((r) => r.id === 'executor'));
  });

  test('adding a project role on top of built-in defaults validates the project role against local capabilities without failing on built-in example models', () => {
    const defaultBase = { scope: 'default', config: { ...loadDefaultTeamConfig() } };
    const caps = normalizeCapabilities(CAPABILITIES);
    // Built-in default config uses gemini-4-carbon / claude-opus-5-5 which are not in CAPABILITIES,
    // yet adding a valid project role referencing codex/gpt-x must succeed cleanly.
    const res = upsertRoleInOverlay(
      normalizeOverlay({}),
      defaultBase,
      role('sec-auditor', {
        kind: 'reviewer',
        permissions: 'read-only',
        isolation: 'shared',
        delegateRole: 'review',
        targets: [{ providerInstanceId: 'codex', model: 'gpt-x', options: { reasoningEffort: 'high' } }],
      }),
      { capabilities: caps },
    );
    assert.equal(res.action, 'created');
    assert.deepEqual(res.overlay.roles.map((r) => r.id), ['sec-auditor']);
    // Invalid model on the new project role itself must still be rejected!
    assert.throws(
      () =>
        upsertRoleInOverlay(
          normalizeOverlay({}),
          defaultBase,
          role('bad-role', {
            targets: [{ providerInstanceId: 'codex', model: 'nonexistent-model', options: {} }],
          }),
          { capabilities: caps },
        ),
      /not listed/,
    );
  });

  test('coordinator cannot be deleted without force', () => {
    assert.throws(() => deleteRoleFromOverlay(normalizeOverlay({}), base, 'coordinator'), /coordinator/);
  });
});

describe('loadEffectiveTeamConfig', () => {
  let root;
  let project;
  let env;

  beforeEach(() => {
    root = makeTempDir();
    project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    env = { MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'global') };
  });

  afterEach(() => removeDir(root));

  test('falls back to the built-in default without a global file', () => {
    const res = loadEffectiveTeamConfig({ cwd: project, env });
    assert.equal(res.scope, 'default');
    assert.deepEqual(res.config.roles.map((r) => r.id), loadDefaultTeamConfig().roles.map((r) => r.id));
  });

  test('project overlay merges on top of the global file', () => {
    write(path.join(root, 'global', 'team.json'), JSON.stringify(loadDefaultTeamConfig()));
    write(path.join(project, '.multi-agent-workflow', 'team.json'), JSON.stringify({ excludeRoles: ['reviewer'] }));
    const res = loadEffectiveTeamConfig({ cwd: path.join(project), env });
    assert.equal(res.standalone, false);
    assert.deepEqual(res.layers.map((l) => l.scope), ['global', 'project']);
    assert.ok(!res.config.roles.some((r) => r.id === 'reviewer'));
  });

  test('"inherit": false makes the project file standalone', () => {
    write(path.join(root, 'global', 'team.json'), JSON.stringify(loadDefaultTeamConfig()));
    const standalone = { ...loadDefaultTeamConfig(), inherit: false, roles: [role('coordinator', { kind: 'coordinator' })] };
    write(path.join(project, '.multi-agent-workflow', 'team.json'), JSON.stringify(standalone));
    const res = loadEffectiveTeamConfig({ cwd: project, env });
    assert.equal(res.standalone, true);
    assert.deepEqual(res.config.roles.map((r) => r.id), ['coordinator']);
  });
});

describe('capabilities', () => {
  test('normalizeCapabilities accepts structuredContent and MCP text wrappers', () => {
    const direct = normalizeCapabilities(CAPABILITIES);
    const structured = normalizeCapabilities({ content: [], structuredContent: CAPABILITIES });
    const wrapped = normalizeCapabilities({ content: [{ type: 'text', text: JSON.stringify(CAPABILITIES) }] });
    for (const caps of [direct, structured, wrapped]) {
      assert.deepEqual(caps.providers.map((p) => p.providerInstanceId), ['codex', 'big', 'off']);
    }
    assert.throws(() => normalizeCapabilities({ nope: true }), /providers/);
  });

  test('validateTargetAgainstCapabilities checks provider, model and option values', () => {
    const caps = normalizeCapabilities(CAPABILITIES);
    const check = (target) => validateTargetAgainstCapabilities(target, caps);
    assert.deepEqual(check({ providerInstanceId: 'codex', model: 'gpt-x', options: { reasoningEffort: 'high' } }).errors, []);
    assert.match(check({ providerInstanceId: 'nope', model: 'gpt-x' }).errors[0], /unknown providerInstanceId/);
    assert.match(check({ providerInstanceId: 'off', model: 'x' }).errors[0], /cannot run child tasks/);
    assert.match(check({ providerInstanceId: 'codex', model: 'gpt-y' }).errors[0], /not listed/);
    assert.match(check({ providerInstanceId: 'codex', model: 'gpt-x', options: { reasoningEffort: 'ultra' } }).errors[0], /invalid/);
    assert.match(check({ providerInstanceId: 'codex', model: 'gpt-x', options: { speed: 'fast' } }).errors[0], /not supported/);
    // 短列表放不下的模型只给警告
    const omitted = check({ providerInstanceId: 'big', model: 'not-in-short-list' });
    assert.deepEqual(omitted.errors, []);
    assert.match(omitted.warnings[0], /short list/);
  });

  test('init --save-capabilities stores a normalized snapshot that validation then reads', () => {
    const root = makeTempDir();
    try {
      const env = { ...process.env, MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'global') };
      const project = path.join(root, 'project');
      fs.mkdirSync(project);
      // 模拟 agent 把 MCP 工具结果原样通过 stdin 传进来
      const input = JSON.stringify({ content: [], structuredContent: CAPABILITIES });
      const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'init.mjs'), '--scope', 'global', '--save-capabilities', '-', '--json'], {
        cwd: project,
        env,
        input,
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.equal(out.snapshotFile, path.join(root, 'global', 'capabilities.snapshot.json'));
      assert.deepEqual(out.runnableProviders.map((p) => p.providerInstanceId), ['codex', 'big']);

      const loaded = loadCapabilities({ cwd: project, env });
      assert.equal(loaded.source, 'snapshot');
      assert.equal(loaded.sourcePath, out.snapshotFile);
      assert.deepEqual(loaded.capabilities.providers.map((p) => p.providerInstanceId), ['codex', 'big', 'off']);
    } finally {
      removeDir(root);
    }
  });

  test('loadCapabilities never probes T3 and reports a broken snapshot', () => {
    const root = makeTempDir();
    try {
      const env = { MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'global'), T3_ACP_MCP_NODE: '/nonexistent/node' };
      assert.equal(loadCapabilities({ cwd: root, env }).source, 'none');
      write(path.join(root, 'global', 'capabilities.snapshot.json'), '{ not json');
      const broken = loadCapabilities({ cwd: root, env });
      assert.equal(broken.source, 'none');
      assert.match(broken.error, /capabilities\.snapshot\.json/);
    } finally {
      removeDir(root);
    }
  });

  test('the removed --export-capabilities flag points to the replacement', () => {
    const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'init.mjs'), '--export-capabilities'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--save-capabilities/);
  });

  test('the built-in default config is valid', () => {
    const res = validateTeamConfig(loadDefaultTeamConfig());
    assert.deepEqual(res.errors, []);
  });

  test('validates defaults numeric bounds in schema', () => {
    const bad = {
      ...loadDefaultTeamConfig(),
      defaults: { coordinatorRoleId: 'coordinator', maxDelegationDepth: 5, taskTimeoutMinutes: 0, maxReviewRounds: 9, maxHandoffs: 0 },
    };
    const res = validateTeamConfig(bad);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('maxDelegationDepth')));
    assert.ok(res.errors.some((e) => e.includes('taskTimeoutMinutes')));
    assert.ok(res.errors.some((e) => e.includes('maxReviewRounds')));
    assert.ok(res.errors.some((e) => e.includes('maxHandoffs')));
  });

  test('renderRoleContractContent synthesizes a valid seven-field contract even without template files', () => {
    const missingDir = path.join(makeTempDir(), 'no-templates');
    const content = renderRoleContractContent(role('auditor', { kind: 'reviewer', permissions: 'read-only' }), missingDir);
    assert.equal(content, buildStructuredContract(role('auditor', { kind: 'reviewer', permissions: 'read-only' })));
    for (const field of ['Recipient:', 'Role:', 'Goal:', 'Context:', 'Done criteria:', 'Prohibitions:', 'Deliverables:']) {
      assert.ok(content.includes(field), `missing ${field}`);
    }
  });

  test('init --apply warns when a project overlay duplicates unchanged inherited roles', async () => {
    const root = makeTempDir();
    try {
      const project = path.join(root, 'project');
      fs.mkdirSync(path.join(project, '.git'), { recursive: true });
      const env = { ...process.env, MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'global') };
      const base = loadDefaultTeamConfig();
      const overlayFile = path.join(root, 'overlay.json');
      write(overlayFile, JSON.stringify({ roles: [base.roles.find((r) => r.id === 'executor')] }));
      const { result: res } = await quiet(() =>
        runInit(['--scope', 'project', '--cwd', project, '--apply', overlayFile, '--json'], env),
      );
      assert.equal(res.ok, true);
      assert.ok(res.warnings.some((w) => w.includes('duplicates inherited role')));
    } finally {
      removeDir(root);
    }
  });
});
