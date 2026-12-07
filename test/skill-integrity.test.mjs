// Skill 自身的一致性：生成文档与内置配置同步、文档里的相对链接有效、软链接入口仍被识别为直接运行。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT, SCRIPTS_DIR, SKILL_DIR, makeTempDir, removeDir } from './helpers.mjs';

/** 按 GitHub 规则把标题转成锚点：小写，去掉标点，空格换成连字符。 */
function headingSlugs(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  return new Set(
    [...text.matchAll(/^#{1,6} (.+)$/gm)].map((m) =>
      m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'),
    ),
  );
}

describe('skill integrity', () => {
  test('the removed --sync-skill-roles flag points to --show-roles', () => {
    const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'init.mjs'), '--sync-skill-roles'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--show-roles/);
  });

  test('relative links in Skill docs and READMEs point to existing files', () => {
    const refsDir = path.join(SKILL_DIR, 'references');
    const refDocs = fs.existsSync(refsDir)
      ? fs.readdirSync(refsDir).filter((f) => f.endsWith('.md')).map((f) => path.join(refsDir, f))
      : [];
    const docs = [
      path.join(REPO_ROOT, 'README.md'),
      path.join(REPO_ROOT, 'README.en.md'),
      path.join(SKILL_DIR, 'SKILL.md'),
      ...refDocs,
    ].filter((doc) => fs.existsSync(doc));
    const broken = [];
    for (const doc of docs) {
      const text = fs.readFileSync(doc, 'utf8');
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const [file, anchor] = target.split('#');
        const resolved = path.resolve(path.dirname(doc), file);
        if (!fs.existsSync(resolved)) broken.push(`${path.relative(REPO_ROOT, doc)} -> ${target}`);
        // 指向 Markdown 标题的锚点也要存在，章节改名或重新编号时能及时发现
        else if (anchor && resolved.endsWith('.md') && !headingSlugs(resolved).has(anchor)) broken.push(`${path.relative(REPO_ROOT, doc)} -> ${target}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('every script prints --help and exits 0', () => {
    for (const script of ['init', 'create-role', 'cleanup-worktrees', 'run-state']) {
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
      const res = spawnSync(process.execPath, [path.join(link, 'scripts', 'cleanup-worktrees.mjs'), '--help'], { encoding: 'utf8' });
      assert.equal(res.status, 0);
      assert.match(res.stdout, /Usage/);
    } finally {
      removeDir(dir);
    }
  });
});
