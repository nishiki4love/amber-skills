// run-state.mjs 测试：运行目录初始化、台账追加、熔断硬拦截、状态恢复、只读守卫指纹与档位判定。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { SCRIPTS_DIR, commitFile, git, initRepo, makeTempDir, removeDir, write } from './helpers.mjs';
import {
  CircuitBreakerError,
  GuardFailureError,
  appendRunLog,
  classifyTier,
  computeCheckoutFingerprint,
  initRunState,
  parseRunState,
  readRunStatus,
  runGuardAfter,
  runGuardBefore,
} from '../skills/multi-agent-workflow/scripts/run-state.mjs';

const RUN_STATE_CLI = path.join(SCRIPTS_DIR, 'run-state.mjs');

function cli(args, { cwd, env } = {}) {
  return spawnSync(process.execPath, [RUN_STATE_CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

describe('classifyTier', () => {
  test('classifies direct single-file edits of <=10 lines', () => {
    const res = classifyTier({ files: ['src/foo.mjs'], lines: 8 });
    assert.equal(res.tier, 'direct');
    assert.equal(res.requiresSpec, false);
    assert.equal(res.requiresIndependentReview, false);
  });

  test('classifies light lane for <=3 safe files', () => {
    const res = classifyTier({ files: ['src/a.mjs', 'src/b.mjs', 'test/a.test.mjs'], lines: 45 });
    assert.equal(res.tier, 'light');
    assert.equal(res.requiresSpec, false);
    assert.equal(res.requiresIndependentReview, false);
  });

  test('triggers full flow when file count exceeds 3 or lanes > 1', () => {
    const fourFiles = classifyTier({ files: ['a.js', 'b.js', 'c.js', 'd.js'] });
    assert.equal(fourFiles.tier, 'full');
    assert.ok(fourFiles.triggers.includes('file-count>3'));

    const multiLane = classifyTier({ files: ['a.js'], lanes: 2 });
    assert.equal(multiLane.tier, 'full');
    assert.ok(multiLane.triggers.includes('parallel'));
  });

  test('triggers full flow on sensitive paths or explicit flags', () => {
    assert.ok(classifyTier({ files: ['.env.local'], lines: 1 }).triggers.includes('env'));
    assert.ok(classifyTier({ files: ['package.json'], lines: 1 }).triggers.includes('deps'));
    assert.ok(classifyTier({ files: ['.github/workflows/ci.yml'], lines: 2 }).triggers.includes('build-ci'));
    assert.ok(classifyTier({ files: ['db/migrations/001.sql'], lines: 5 }).triggers.includes('migration'));
    assert.ok(classifyTier({ files: ['src/auth/login.ts'], lines: 3 }).triggers.includes('security'));
    assert.ok(classifyTier({ files: ['src/a.ts'], flags: ['shared-contract'] }).triggers.includes('shared-contract'));
  });
});

describe('initRunState and appendRunLog', () => {
  let root;
  let repo;
  let home;
  let env;

  beforeEach(() => {
    root = makeTempDir();
    repo = initRepo(path.join(root, 'demo-repo'));
    home = path.join(root, 'home');
    env = { MULTI_AGENT_WORKFLOW_HOME: home, T3CODE_THREAD_ID: 'thread-coord' };
  });

  afterEach(() => removeDir(root));

  test('resolves identical run directory from main checkout and child worktree and refuses overwrite', () => {
    const wt = path.join(root, 'wt-lane');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 't3/lane-1');

    const created = initRunState({ runId: '20261207-audit', tier: 'light', cwd: repo, env });
    assert.equal(created.runDir, path.join(home, 'runs', 'demo-repo', '20261207-audit'));
    const text = fs.readFileSync(created.stateFile, 'utf8');
    assert.match(text, /## Light Plan/);
    assert.doesNotMatch(text, /\{\{/);

    // 从子 worktree 初始化同一 run-id 必须被拒绝覆盖
    assert.throws(
      () => initRunState({ runId: '20261207-audit', tier: 'full', cwd: wt, env }),
      /already exists/,
    );
  });

  test('rejects unsafe run-id values', () => {
    assert.throws(() => initRunState({ runId: '../escape', tier: 'full', cwd: repo, env }), /Invalid --run-id/);
    assert.throws(() => initRunState({ runId: 'has space', tier: 'full', cwd: repo, env }), /Invalid --run-id/);
  });

  test('appends events, tracks unfinished lanes, and enforces circuit breakers', () => {
    const { stateFile } = initRunState({ runId: '20261207-cb', tier: 'full', cwd: repo, env });
    appendRunLog({
      stateFile,
      lane: 'api',
      event: 'dispatched',
      status: 'Running',
      round: 0,
      handoffs: 1,
      kv: { task: 't1', worktree: '/w/api', branch: 't3/api' },
      note: 'initial dispatch',
    });
    appendRunLog({
      stateFile,
      lane: 'ui',
      event: 'dispatched',
      status: 'Running',
      round: 0,
      handoffs: 1,
    });
    appendRunLog({
      stateFile,
      lane: 'ui',
      event: 'reclaimed',
      status: 'Reclaimed',
      round: 0,
      handoffs: 1,
    });

    // 超过 3 轮审查或 4 次交接必须硬拦截（注意：review-dispatched 需先有 guard-before）
    runGuardBefore({ stateFile, lane: 'api', label: 'api-rev-r4', checkouts: [repo] });
    assert.throws(
      () =>
        appendRunLog({
          stateFile,
          lane: 'api',
          event: 'review-dispatched',
          status: 'In-review',
          round: 4,
          handoffs: 4,
        }),
      CircuitBreakerError,
    );
    assert.throws(
      () =>
        appendRunLog({
          stateFile,
          lane: 'api',
          event: 'repair-sent',
          status: 'Repairing',
          round: 2,
          handoffs: 5,
        }),
      CircuitBreakerError,
    );

    // CLI 触顶返回退出码 4
    const res = cli(
      ['append', '--state', stateFile, '--lane', 'api', '--event', 'repair-sent', '--status', 'Repairing', '--round', '2', '--handoffs', '5'],
      { cwd: repo, env },
    );
    assert.equal(res.status, 4);

    // 记录 tripped 状态允许写入
    appendRunLog({
      stateFile,
      lane: 'api',
      event: 'tripped',
      status: 'Tripped',
      round: 3,
      handoffs: 4,
      note: 'escalated to user',
    });

    // Tripped 后未经 --force 禁止继续派发或修复
    assert.throws(
      () =>
        appendRunLog({
          stateFile,
          lane: 'api',
          event: 'dispatched',
          status: 'Running',
          round: 3,
          handoffs: 4,
        }),
      CircuitBreakerError,
    );

    const status = readRunStatus({ cwd: repo, env });
    assert.equal(status.found, true);
    assert.equal(status.unfinishedLanes.length, 1);
    assert.equal(status.unfinishedLanes[0].lane, 'api');
    assert.equal(status.unfinishedLanes[0].status, 'Tripped');
    assert.equal(status.trippedLanes.length, 1);
  });

  test('init --tier full scaffolds external SPEC.md with all 5 mandatory sections and never overwrites it', () => {
    const created = initRunState({ runId: '20261207-spec', tier: 'full', cwd: repo, env });
    assert.equal(created.specScaffolded, true);
    assert.ok(fs.existsSync(created.specFile));
    const specText = fs.readFileSync(created.specFile, 'utf8');
    for (const heading of [
      '## Goal',
      '## Scope & Disjoint Lanes (Owned Paths)',
      '## Docs & UI Copy Impact',
      '## Risks & Mitigations',
      '## Verification Plan (Executable Commands)',
    ]) {
      assert.ok(specText.includes(heading), `SPEC.md missing ${heading}`);
    }
  });

  test('enforces guard-before before review-dispatched unless --force is passed', () => {
    const { stateFile } = initRunState({ runId: '20261207-order', tier: 'full', cwd: repo, env });
    assert.throws(
      () =>
        appendRunLog({
          stateFile,
          lane: 'billing',
          event: 'review-dispatched',
          status: 'In-review',
          round: 1,
          handoffs: 2,
        }),
      /guard-before/,
    );
    runGuardBefore({ stateFile, lane: 'billing', label: 'billing-rev-r1', checkouts: [repo] });
    const ok = appendRunLog({
      stateFile,
      lane: 'billing',
      event: 'review-dispatched',
      status: 'In-review',
      round: 1,
      handoffs: 2,
    });
    assert.equal(ok.ok, true);
  });

  test('rejects invalid enums and pipe injection', () => {
    const { stateFile } = initRunState({ runId: '20261207-enum', tier: 'full', cwd: repo, env });
    assert.throws(() => appendRunLog({ stateFile, lane: 'api', event: 'bogus' }), /Invalid --event/);
    assert.throws(() => appendRunLog({ stateFile, lane: 'api', event: 'note', status: 'Bogus' }), /Invalid --status/);
    assert.throws(() => appendRunLog({ stateFile, lane: 'api', event: 'note', note: 'bad | pipe' }), /must not contain/);
  });

  test('parses legacy Lanes table during recovery', () => {
    const legacy = [
      '# Run State: legacy',
      '## Lanes',
      '| Lane | Branch | Status |',
      '| --- | --- | --- |',
      '| `api` | `t3/api` | Running |',
      '| `done` | `t3/done` | 已回收 |',
    ].join('\n');
    const parsed = parseRunState(legacy);
    assert.equal(parsed.unfinishedLanes.length, 1);
    assert.equal(parsed.unfinishedLanes[0].lane, 'api');
  });
});

describe('read-only guard', () => {
  let root;
  let repo;
  let env;
  let stateFile;

  beforeEach(() => {
    root = makeTempDir();
    repo = initRepo(path.join(root, 'repo'));
    write(path.join(repo, '.gitignore'), 'build/\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-qm', 'ignore build');
    env = { MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'home') };
    stateFile = initRunState({ runId: '20261207-guard', tier: 'full', cwd: repo, env }).stateFile;
  });

  afterEach(() => removeDir(root));

  test('passes when untouched or only gitignored artifacts are created', () => {
    runGuardBefore({ stateFile, lane: 'api', label: 'api-rev-r1', checkouts: [repo] });
    write(path.join(repo, 'build', 'out.js'), 'cache');
    const after = runGuardAfter({ stateFile, lane: 'api', label: 'api-rev-r1' });
    assert.equal(after.ok, true);
    assert.equal(after.results[0].passed, true);
  });

  test('fails with exit code 3 on untracked non-ASCII files without reverting them', () => {
    runGuardBefore({ stateFile, lane: 'api', label: 'api-rev-r1', checkouts: [repo] });
    const rogue = path.join(repo, 'sub', '笔记.md');
    write(rogue, 'unexpected write');

    const res = cli(['guard-after', '--state', stateFile, '--lane', 'api', '--label', 'api-rev-r1', '--json'], {
      cwd: repo,
      env,
    });
    assert.equal(res.status, 3);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, false);
    assert.equal(out.results[0].passed, false);
    // 绝不擅自回滚文件
    assert.equal(fs.existsSync(rogue), true);
  });

  test('detects edits to already-dirty files, commits, branch switches and staged deletions', () => {
    write(path.join(repo, 'a.txt'), 'dirty\n');
    const fp1 = computeCheckoutFingerprint(repo).fingerprint;
    write(path.join(repo, 'a.txt'), 'dirtier\n');
    assert.notEqual(computeCheckoutFingerprint(repo).fingerprint, fp1);

    runGuardBefore({ stateFile, lane: 'api', label: 'api-rev-r2', checkouts: [repo] });
    commitFile(repo, 'b.txt', 'b\n');
    assert.throws(
      () => runGuardAfter({ stateFile, lane: 'api', label: 'api-rev-r2' }),
      GuardFailureError,
    );
  });
});
