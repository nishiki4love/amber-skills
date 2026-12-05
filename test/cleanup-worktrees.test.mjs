// cleanup-worktrees：T3 子会话状态门禁、合入证据、预演与执行、安全边界。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { commitFile, git, initRepo, makeTempDir, quiet, removeDir, write } from './helpers.mjs';
import { runCleanup } from '../skills/multi-agent-workflow/scripts/cleanup-worktrees.mjs';

let root;
let repo;
let t3Home;
let env;

/** 在 T3 管理目录或普通目录下建一个泳道 worktree，并提交一次。 */
function addLane(name, { t3Managed = true } = {}) {
  const dir = t3Managed ? path.join(t3Home, 'worktrees', name) : path.join(root, name);
  git(repo, 'worktree', 'add', '-q', '-b', `t3/${name}`, dir, 'main');
  commitFile(dir, `${name}.txt`, `${name}\n`);
  return fs.realpathSync(dir);
}

function threadState(entries) {
  const file = path.join(root, `thread-state-${Math.random().toString(16).slice(2)}.json`);
  write(file, JSON.stringify(entries));
  return file;
}

async function cleanup(...argv) {
  const { result } = await quiet(() => runCleanup(['--repo', repo, '--json', ...argv], env));
  return result;
}

beforeEach(() => {
  root = makeTempDir();
  repo = initRepo(path.join(root, 'repo'));
  t3Home = path.join(root, 't3home');
  fs.mkdirSync(path.join(t3Home, 'worktrees'), { recursive: true });
  env = { ...process.env, T3CODE_HOME: t3Home };
});

afterEach(() => removeDir(root));

describe('T3 thread ownership gate', () => {
  test('merged T3-managed worktree is skipped without --thread-state', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const res = await cleanup('--worktree', lane);
    const [item] = res.worktrees;
    assert.equal(item.t3Managed, true);
    assert.equal(item.mergedVia, 'ancestor');
    assert.equal(item.eligible, false);
    assert.match(item.reason, /--thread-state/);
  });

  for (const status of ['preparing', 'queued', 'starting', 'running', 'waiting']) {
    test(`session still ${status} blocks cleanup`, async () => {
      const lane = addLane('lane-a');
      git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
      const file = threadState([{ worktreePath: lane, threadId: 'c1', status, settled: true }]);
      const [item] = (await cleanup('--worktree', lane, '--thread-state', file)).worktrees;
      assert.equal(item.eligible, false);
      assert.match(item.reason, new RegExp(`still ${status}`));
    });
  }

  test('unsettled or busy finished sessions are blocked', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const unsettled = threadState([{ worktreePath: lane, threadId: 'c1', status: 'completed', settled: false }]);
    assert.match((await cleanup('--worktree', lane, '--thread-state', unsettled)).worktrees[0].reason, /not settled/);
    const busy = threadState([
      { worktreePath: lane, threadId: 'c1', status: 'idle', settled: true, pendingBackgroundTasks: [{ id: 'x' }] },
    ]);
    assert.match((await cleanup('--worktree', lane, '--thread-state', busy)).worktrees[0].reason, /pending background/);
  });

  test('missing entry for the worktree is blocked', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const file = threadState([{ worktreePath: path.join(root, 'elsewhere'), threadId: 'c9', status: 'completed', settled: true }]);
    assert.match((await cleanup('--worktree', lane, '--thread-state', file)).worktrees[0].reason, /no matching entry/);
  });

  test('finished, settled session is reclaimed on --apply', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const file = threadState([{ worktreePath: lane, threadId: 'c1', status: 'idle', settled: true, pendingBackgroundTasks: [] }]);
    const dry = await cleanup('--worktree', lane, '--thread-state', file);
    assert.equal(dry.mode, 'dry-run');
    assert.equal(dry.worktrees[0].eligible, true);
    assert.equal(fs.existsSync(lane), true, 'dry run must not delete anything');

    const applied = await cleanup('--worktree', lane, '--thread-state', file, '--apply');
    assert.equal(applied.ok, true);
    assert.equal(fs.existsSync(lane), false);
    assert.equal(git(repo, 'branch', '--list', 't3/lane-a'), '');
  });

  test('archived session counts as settled', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const file = threadState({ threads: [{ worktreePath: lane, threadId: 'c1', status: 'completed', archived: true }] });
    assert.equal((await cleanup('--worktree', lane, '--thread-state', file)).worktrees[0].eligible, true);
  });

  test('worktrees outside the T3 root need no thread state', async () => {
    const lane = addLane('plain', { t3Managed: false });
    git(repo, 'merge', '-q', '--no-edit', 't3/plain');
    const [item] = (await cleanup('--worktree', lane)).worktrees;
    assert.equal(item.t3Managed, false);
    assert.equal(item.eligible, true);
  });
});

describe('merge evidence', () => {
  test('squash-merged branch is reclaimable and reports via squash', async () => {
    // 两个提交压成一个，补丁才不同于分支上任何单个提交；只有一个提交时会被识别为 rebase
    const lane = addLane('plain', { t3Managed: false });
    commitFile(lane, 'second.txt', 'second\n');
    git(repo, 'merge', '-q', '--squash', 't3/plain');
    git(repo, 'commit', '-qm', 'squash plain');
    const [item] = (await cleanup('--worktree', lane)).worktrees;
    assert.equal(item.mergedVia, 'squash');
    assert.equal(item.eligible, true);
  });

  test('--merged-pr supplies evidence git cannot prove', async () => {
    const lane = addLane('plain', { t3Managed: false });
    const without = (await cleanup('--worktree', lane)).worktrees[0];
    assert.equal(without.eligible, false);
    const withPr = (await cleanup('--worktree', lane, '--merged-pr', 't3/plain=https://example.test/pr/1')).worktrees[0];
    assert.equal(withPr.mergedVia, 'pr');
    assert.equal(withPr.eligible, true);
  });

  test('branch-only cleanup deletes a merged branch and keeps an open one', async () => {
    git(repo, 'branch', 't3/done');
    git(repo, 'switch', '-q', 't3/done');
    commitFile(repo, 'done.txt', 'done\n');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'merge', '-q', '--no-edit', 't3/done');
    git(repo, 'branch', 't3/wip');
    git(repo, 'switch', '-q', 't3/wip');
    commitFile(repo, 'wip.txt', 'wip\n');
    git(repo, 'switch', '-q', 'main');

    const res = await cleanup('--branch', 't3/done', '--branch', 't3/wip', '--apply');
    const byName = Object.fromEntries(res.branches.map((b) => [b.branch, b]));
    assert.equal(byName['t3/done'].eligible, true);
    assert.equal(byName['t3/wip'].eligible, false);
    assert.equal(git(repo, 'branch', '--list', 't3/done'), '');
    assert.notEqual(git(repo, 'branch', '--list', 't3/wip'), '');
  });
});

describe('safety boundaries', () => {
  test('dirty worktree is never reclaimed', async () => {
    const lane = addLane('plain', { t3Managed: false });
    git(repo, 'merge', '-q', '--no-edit', 't3/plain');
    write(path.join(lane, 'scratch.txt'), 'uncommitted\n');
    const res = await cleanup('--worktree', lane, '--apply');
    assert.equal(res.worktrees[0].eligible, false);
    assert.match(res.worktrees[0].reason, /uncommitted/);
    assert.equal(fs.existsSync(lane), true);
  });

  test('main checkout is never reclaimed', async () => {
    const [item] = (await cleanup('--worktree', repo)).worktrees;
    assert.equal(item.eligible, false);
    assert.match(item.reason, /main checkout|coordinator/);
  });

  test('--scan is read-only and marks T3-managed worktrees', async () => {
    const lane = addLane('lane-a');
    git(repo, 'merge', '-q', '--no-edit', 't3/lane-a');
    const res = await cleanup('--scan');
    assert.equal(res.mode, 'scan');
    assert.equal(res.applied.length, 0);
    assert.equal(res.worktrees.find((w) => w.path === lane).t3Managed, true);
    assert.equal(fs.existsSync(lane), true);
  });

  test('argument validation', () => {
    assert.throws(() => runCleanup(['--repo', repo, '--scan', '--apply'], env), /read-only/);
    assert.throws(() => runCleanup(['--repo', repo], env), /--worktree/);
    assert.throws(() => runCleanup(['--repo', repo, '--worktree', repo, '--merged-pr', 'nobranch'], env), /<branch>=<pr-url>/);
    const bad = threadState([{ threadId: 'c1' }]);
    assert.throws(() => runCleanup(['--repo', repo, '--worktree', repo, '--thread-state', bad], env), /worktreePath/);
  });
});
