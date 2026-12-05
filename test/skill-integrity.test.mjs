// Skill 自身的一致性：生成文档与内置配置同步、文档里的相对链接有效、软链接入口仍被识别为直接运行。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT, SCRIPTS_DIR, SKILL_DIR, makeTempDir, removeDir } from './helpers.mjs';
import { loadDefaultTeamConfig, renderRolesMarkdown, validateTeamConfig } from '../skills/multi-agent-workflow/scripts/lib/schema.mjs';

describe('skill integrity', () => {
  test('references/roles.md matches the built-in default config (run init.mjs --sync-skill-roles)', () => {
    const { normalized } = validateTeamConfig(loadDefaultTeamConfig());
    const expected = renderRolesMarkdown(normalized, { builtin: true });
    const actual = fs.readFileSync(path.join(SKILL_DIR, 'references', 'roles.md'), 'utf8');
    assert.equal(actual, expected);
  });

  test('relative links in Skill docs and READMEs point to existing files', () => {
    const docs = [
      path.join(REPO_ROOT, 'README.md'),
      path.join(REPO_ROOT, 'README.en.md'),
      path.join(SKILL_DIR, 'SKILL.md'),
      ...fs.readdirSync(path.join(SKILL_DIR, 'references')).map((f) => path.join(SKILL_DIR, 'references', f)),
    ];
    const broken = [];
    for (const doc of docs) {
      const text = fs.readFileSync(doc, 'utf8');
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const file = target.split('#')[0];
        if (!fs.existsSync(path.resolve(path.dirname(doc), file))) broken.push(`${path.relative(REPO_ROOT, doc)} -> ${target}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('every script prints --help and exits 0', () => {
    for (const script of ['init', 'create-role', 'run-state', 'cleanup-worktrees', 'readonly-guard']) {
      const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, `${script}.mjs`), '--help'], { encoding: 'utf8' });
      assert.equal(res.status, 0, `${script}: ${res.stderr}`);
      assert.match(res.stdout, /Usage/i, script);
    }
  });

  test('running a script through a symlinked skill directory still executes it', () => {
    const dir = makeTempDir();
    try {
      const link = path.join(dir, 'linked-skill');
      fs.symlinkSync(SKILL_DIR, link, 'dir');
      const res = spawnSync(process.execPath, [path.join(link, 'scripts', 'run-state.mjs'), '--help'], { encoding: 'utf8' });
      assert.equal(res.status, 0);
      assert.match(res.stdout, /Usage/);
    } finally {
      removeDir(dir);
    }
  });
});
