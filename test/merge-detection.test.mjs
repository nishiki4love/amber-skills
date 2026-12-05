// detectMerge：普通合并、变基、压缩合并、冲突后压缩合并与未合入分支的判定。
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { commitFile, git, initRepo, makeTempDir, removeDir, replaceLine } from './helpers.mjs';
import { detectMerge, parseWorktreeList } from '../skills/multi-agent-workflow/scripts/lib/git.mjs';

describe('detectMerge', () => {
  let root;
  let repo;
  const heads = {};
  let base;

  before(() => {
    root = makeTempDir();
    repo = initRepo(path.join(root, 'repo'));
    for (const b of ['merged', 'rebased', 'squashed', 'open', 'conflict']) git(repo, 'branch', `t3/${b}`);

    git(repo, 'switch', '-q', 't3/merged');
    heads.merged = commitFile(repo, 'm.txt', 'm\n');

    git(repo, 'switch', '-q', 't3/rebased');
    commitFile(repo, 'r.txt', 'r1\n');
    heads.rebased = commitFile(repo, 'r.txt', 'r2\n');

    git(repo, 'switch', '-q', 't3/squashed');
    commitFile(repo, 's.txt', 's1\n');
    heads.squashed = replaceLine(repo, 10, 'ten', 's2');

    git(repo, 'switch', '-q', 't3/open');
    heads.open = commitFile(repo, 'o.txt', 'o\n');

    git(repo, 'switch', '-q', 't3/conflict');
    heads.conflict = replaceLine(repo, 20, 'twenty-branch', 'branch edits line 20');

    git(repo, 'switch', '-q', 'main');
    commitFile(repo, 'z.txt', 'main work\n');
    git(repo, 'merge', '-q', '--no-edit', 't3/merged');
    git(repo, 'cherry-pick', `${heads.rebased}~1`, heads.rebased);
    git(repo, 'merge', '-q', '--squash', 't3/squashed');
    git(repo, 'commit', '-qm', 'squash s');
    commitFile(repo, 'later.txt', 'more main work\n');

    // 主线也改第 20 行，压缩合并时需要手工解决冲突，补丁与分支不再等价
    replaceLine(repo, 20, 'twenty-main', 'main edits line 20');
    replaceLine(repo, 20, 'twenty-resolved', 'squash conflict (resolved by hand)');
    base = git(repo, 'rev-parse', 'main');
  });

  after(() => removeDir(root));

  test('ancestor: merged with a merge commit', () => {
    const res = detectMerge(heads.merged, base, repo);
    assert.equal(res.merged, true);
    assert.equal(res.via, 'ancestor');
  });

  test('rebase: every commit cherry-picked onto the target', () => {
    const res = detectMerge(heads.rebased, base, repo);
    assert.equal(res.merged, true);
    assert.equal(res.via, 'rebase');
  });

  test('squash: branch diff matches a squash commit, even with later target commits', () => {
    const res = detectMerge(heads.squashed, base, repo);
    assert.equal(res.merged, true);
    assert.equal(res.via, 'squash');
  });

  test('open branch is not merged', () => {
    const res = detectMerge(heads.open, base, repo);
    assert.equal(res.merged, false);
    assert.equal(res.via, null);
  });

  test('squash that needed conflict resolution is conservatively not merged', () => {
    assert.equal(detectMerge(heads.conflict, base, repo).merged, false);
  });

  test('missing head is not merged', () => {
    assert.equal(detectMerge(null, base, repo).merged, false);
  });

  test('detection is read-only: no new objects are written', () => {
    const count = () => git(repo, 'count-objects', '-v');
    const beforeCount = count();
    detectMerge(heads.squashed, base, repo);
    detectMerge(heads.open, base, repo);
    assert.equal(count(), beforeCount);
  });
});

describe('parseWorktreeList', () => {
  test('parses branches, detached, locked and prunable entries', () => {
    const porcelain = [
      'worktree /tmp/maw-main',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree /tmp/maw-lane',
      'HEAD 2222222222222222222222222222222222222222',
      'detached',
      'locked reason here',
      '',
      'worktree /tmp/maw-gone',
      'HEAD 3333333333333333333333333333333333333333',
      'branch refs/heads/t3/gone',
      'prunable gitdir file points to non-existent location',
    ].join('\n');
    const [main, lane, gone] = parseWorktreeList(porcelain);
    assert.equal(main.branch, 'main');
    assert.equal(lane.detached, true);
    assert.equal(lane.locked, true);
    assert.equal(lane.branch, null);
    assert.equal(gone.branch, 't3/gone');
    assert.equal(gone.prunable, true);
  });
});
