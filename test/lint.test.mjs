// 仓库可执行 Lint 规则：脚本语法、--help 可用性、上下文体积预算、冗余文档防回流、契约渲染与配置 schema 边界校验。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT, SCRIPTS_DIR, SKILL_DIR } from './helpers.mjs';
import {
  buildStructuredContract,
  loadDefaultTeamConfig,
  validateTeamConfig,
} from '../skills/multi-agent-workflow/scripts/lib/schema.mjs';

function walkMjs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMjs(full));
    else if (entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const SEVEN_FIELDS = ['Recipient:', 'Role:', 'Goal:', 'Context:', 'Done criteria:', 'Prohibitions:', 'Deliverables:'];

describe('repository lint checks', () => {
  test('all .mjs files pass node --check syntax verification', () => {
    const files = [...walkMjs(SCRIPTS_DIR), ...walkMjs(path.join(REPO_ROOT, 'test'))];
    assert.ok(files.length > 0);
    for (const file of files) {
      const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      assert.equal(res.status, 0, `${path.relative(REPO_ROOT, file)}: ${res.stderr}`);
    }
  });

  test('every CLI script supports --help and exits 0', () => {
    for (const script of ['init', 'create-role', 'cleanup-worktrees', 'run-state']) {
      const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, `${script}.mjs`), '--help'], { encoding: 'utf8' });
      assert.equal(res.status, 0, `${script}: ${res.stderr}`);
      assert.match(res.stdout, /Usage/i, script);
    }
  });

  test('SKILL.md stays within context byte budget and pruned redundant directories stay absent', () => {
    const skillMdBytes = fs.statSync(path.join(SKILL_DIR, 'SKILL.md')).size;
    assert.ok(skillMdBytes <= 3072, `SKILL.md is ${skillMdBytes}B; budget is <= 3072B`);
    assert.equal(fs.existsSync(path.join(SKILL_DIR, 'references')), false, 'pruned references/ directory must not return');
    assert.equal(fs.existsSync(path.join(SKILL_DIR, 'templates')), false, 'pruned templates/ directory must not return');
  });

  test('built-in default team config satisfies strict schema and prose conciseness bounds', () => {
    const res = validateTeamConfig(loadDefaultTeamConfig());
    assert.deepEqual(res.errors, []);
    assert.ok(res.normalized.defaults.maxDelegationDepth >= 1 && res.normalized.defaults.maxDelegationDepth <= 2);
    assert.ok(res.normalized.defaults.taskTimeoutMinutes >= 1 && res.normalized.defaults.taskTimeoutMinutes <= 120);
    for (const role of res.normalized.roles) {
      const descBytes = Buffer.byteLength(role.description, 'utf8');
      assert.ok(descBytes <= 240, `role "${role.id}" description is ${descBytes}B; keep <= 240B`);
      assert.ok(role.checklist.length <= 4, `role "${role.id}" has ${role.checklist.length} checklist items; keep <= 4`);
      for (const item of role.checklist) {
        assert.ok(Buffer.byteLength(item, 'utf8') <= 140, `role "${role.id}" checklist item too long: ${item}`);
      }
    }
  });

  test('structured contracts contain all seven fields and zero bare HTML-like angle-bracket placeholders', () => {
    const sampleRoles = [
      { id: 'worker-a', name: 'Worker A', kind: 'worker', permissions: 'read-write', checklist: ['Check A'] },
      { id: 'rev-a', name: 'Reviewer A', kind: 'reviewer', permissions: 'read-only', checklist: ['Check B'] },
      { id: 'res-a', name: 'Researcher A', kind: 'researcher', permissions: 'read-only', checklist: [] },
    ];
    for (const r of sampleRoles) {
      const text = buildStructuredContract(r);
      for (const field of SEVEN_FIELDS) {
        assert.ok(text.includes(field), `${r.id} contract missing "${field}"`);
      }
      // 去掉行内代码反引号片段后，不能残留裸尖括号占位符（防止 Markdown 渲染吞掉占位符）
      const withoutInlineCode = text.replace(/`[^`]*`/g, '');
      const bareAngles = withoutInlineCode.match(/<[A-Za-z][^>\n]*>/g) || [];
      assert.deepEqual(bareAngles, [], `${r.id} contract has bare angle placeholders: ${bareAngles.join(', ')}`);
    }
  });
});
