// operations.md 里的 shell 步骤：运行目录定位与只读守卫指纹。
// 这两件事已从脚本改为 agent 按文档执行，测试直接从文档里抽出命令块运行，文档改坏了测试会失败。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { SKILL_DIR, commitFile, git, initRepo, makeTempDir, removeDir, write } from './helpers.mjs';

const OPERATIONS = fs.readFileSync(path.join(SKILL_DIR, 'references', 'operations.md'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(SKILL_DIR, 'templates', 'run-state.md'), 'utf8');

/** 取出某个二级标题下的第一个 sh 代码块，并去掉列表缩进。 */
function shellBlock(heading) {
  const start = OPERATIONS.indexOf(`## ${heading}\n`);
  assert.ok(start >= 0, `missing section: ${heading}`);
  const rest = OPERATIONS.slice(start + heading.length + 4);
  const section = rest.slice(0, rest.search(/^## /m) === -1 ? undefined : rest.search(/^## /m));
  const match = section.match(/```sh\n([\s\S]*?)\n\s*```/);
  assert.ok(match, `no sh block in: ${heading}`);
  return match[1].replace(/^ {3}/gm, '');
}

/** 用 POSIX sh 执行，确认步骤不依赖 bash 或 zsh 的扩展语法。 */
function sh(script, cwd, env = {}) {
  const res = spawnSync('/bin/sh', ['-c', script], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

function parseKeyValues(stdout) {
  return Object.fromEntries(
    stdout
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
}

describe('run directory recipe', () => {
  let root;
  let home;
  beforeEach(() => {
    root = makeTempDir();
    home = path.join(root, 'home');
  });
  afterEach(() => removeDir(root));

  const recipe = () => shellBlock('Run Directory and STATE.md').replace('<run-id>', '20261205-demo');

  test('main checkout and child worktree resolve the same run directory', () => {
    const repo = initRepo(path.join(root, 'my-repo'));
    const wt = path.join(root, 'wt');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 't3/lane');
    const env = { MULTI_AGENT_WORKFLOW_HOME: home, T3CODE_THREAD_ID: 'thread-1' };

    const fromMain = parseKeyValues(sh(recipe(), repo, env));
    const fromWt = parseKeyValues(sh(recipe(), wt, env));
    assert.equal(fromMain.run_dir, path.join(home, 'runs', 'my-repo', '20261205-demo'));
    assert.equal(fromWt.run_dir, fromMain.run_dir);
    assert.equal(fromWt.repo, 'my-repo');
    assert.equal(fromWt.branch, 't3/lane');
    assert.equal(fromMain.thread, 'thread-1');
    assert.match(fromMain.created, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.ok(fs.statSync(fromMain.run_dir).isDirectory());
  });

  test('warns instead of overwriting an existing STATE.md', () => {
    const repo = initRepo(path.join(root, 'my-repo'));
    const env = { MULTI_AGENT_WORKFLOW_HOME: home };
    const first = sh(recipe(), repo, env);
    assert.doesNotMatch(first, /already exists/);
    write(path.join(parseKeyValues(first).run_dir, 'STATE.md'), 'kept\n');
    assert.match(sh(recipe(), repo, env), /STATE\.md already exists/);
  });

  test('the template placeholders match the documented fill rules', () => {
    const placeholders = [...new Set([...TEMPLATE.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => m[1]))].sort();
    const documented = [
      'BASE_BRANCH', 'COORDINATOR_THREAD', 'CREATED_AT', 'DISPATCH_BRANCH', 'DISPATCH_SHA',
      'MAIN_WORKTREE', 'REPO_NAME', 'RUN_ID', 'SPEC_STATUS', 'TIER',
    ];
    assert.deepEqual(placeholders, documented);
    for (const name of documented) assert.match(OPERATIONS, new RegExp(`\`${name}\``), `operations.md does not explain ${name}`);
    assert.match(TEMPLATE, /<!-- light-only:start -->[\s\S]*## Light Plan[\s\S]*<!-- light-only:end -->/);
    // 台账只追加：Log 必须是最后一节，追加的行才会落在它下面
    const headings = [...TEMPLATE.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.equal(headings.at(-1), 'Log');
    assert.ok(TEMPLATE.endsWith('\n\n'), 'template must end with a blank line so appended lines start fresh');
  });
});

describe('append and recovery recipes', () => {
  let root;
  beforeEach(() => {
    root = makeTempDir();
  });
  afterEach(() => removeDir(root));

  // 用文档里的追加命令写日志，再用恢复命令找出未完成的泳道
  const append = (runDir, lane, event, kv, note = '') =>
    sh(
      shellBlock('Appending to STATE.md')
        .replace('<run_dir>', runDir)
        .replace('<lane>', lane)
        .replace('<event>', event)
        .replace('<key=value ...>', kv)
        .replace('<note>', note),
      root,
    );

  test('the last status line per lane decides which lanes are unfinished', () => {
    const runDir = path.join(root, 'run');
    fs.mkdirSync(runDir);
    fs.writeFileSync(path.join(runDir, 'STATE.md'), TEMPLATE);
    append(runDir, 'api', 'dispatched', 'status=Running task=t1 round=0 handoffs=1 worktree=/w/api branch=t3/api', '[api](https://x)');
    append(runDir, 'ui', 'dispatched', 'status=Running task=t2 round=0 handoffs=1', '');
    append(runDir, 'api', 'guard-before', 'label=api-reviewer-r1 fp=abc', '');
    append(runDir, 'api', 'review-fail', 'status=Repairing task=t3 head=aaa round=1 handoffs=2', 'two blockers');
    append(runDir, 'ui', 'merged', 'status=Merged head=bbb round=1 handoffs=2', '');
    append(runDir, 'ui', 'reclaimed', 'status=Reclaimed round=1 handoffs=2', '');
    append(runDir, '-', 'approval', '', 'merge api into main');

    const out = sh(shellBlock('Recovery and Reconciliation'), root, { run_dir: runDir });
    const lines = out.trim().split('\n');
    assert.equal(lines.length, 1, out);
    assert.match(lines[0], /^api \| status=Repairing .*round=1 handoffs=2$/);
    // 每行都带时间戳，追加没有破坏文件结构
    assert.match(fs.readFileSync(path.join(runDir, 'STATE.md'), 'utf8'), /\n## Log\n[\s\S]*\n- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \| api \| dispatched \|/);
  });
});

describe('read-only guard fingerprint', () => {
  let root;
  let repo;
  beforeEach(() => {
    root = makeTempDir();
    repo = initRepo(path.join(root, 'repo'));
    write(path.join(repo, '.gitignore'), 'build/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-qm', 'ignore build');
  });
  afterEach(() => removeDir(root));

  // 在仓库外执行，确认函数只依赖传入的路径
  const fp = (checkout) => sh(`${shellBlock('Read-Only Guard')}\nfp "$1"`.replace('fp "$1"', `fp '${checkout}'`), root).trim();

  test('is stable for an untouched checkout and ignores .gitignore output', () => {
    const before = fp(repo);
    assert.match(before, /^[0-9a-f]{40}$/);
    assert.equal(fp(repo), before);
    write(path.join(repo, 'build', 'out.js'), 'artifact');
    assert.equal(fp(repo), before);
  });

  test('detects untracked files, including non-ASCII names, and their content changes', () => {
    const before = fp(repo);
    write(path.join(repo, 'sub', '笔记.md'), 'one');
    const added = fp(repo);
    assert.notEqual(added, before);
    write(path.join(repo, 'sub', '笔记.md'), 'two');
    assert.notEqual(fp(repo), added);
    fs.rmSync(path.join(repo, 'sub'), { recursive: true });
    assert.equal(fp(repo), before);
  });

  test('detects further edits to a file that was already dirty', () => {
    write(path.join(repo, 'a.txt'), 'dirty\n');
    const before = fp(repo);
    write(path.join(repo, 'a.txt'), 'dirtier\n');
    assert.notEqual(fp(repo), before);
  });

  test('detects commits, branch switches and staged deletions', () => {
    const before = fp(repo);
    commitFile(repo, 'b.txt', 'b\n');
    const committed = fp(repo);
    assert.notEqual(committed, before);
    git(repo, 'switch', '-q', '-c', 'other');
    assert.notEqual(fp(repo), committed);
    git(repo, 'rm', '-q', 'a.txt');
    assert.notEqual(fp(repo), committed);
  });
});
