// readonly-guard：快照记录与比对，覆盖各类越权写入和不应误报的情况。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { commitFile, git, initRepo, makeTempDir, quiet, removeDir, write } from './helpers.mjs';
import { runGuard } from '../skills/multi-agent-workflow/scripts/readonly-guard.mjs';

let root;
let repo;
let lane;
let env;

async function guard(...argv) {
  return quiet(() => runGuard([...argv, '--json'], env, repo));
}

async function record(label = 'lane-a-reviewer-r1') {
  return guard('--record', 'run1', '--label', label, '--path', repo, '--path', lane);
}

async function verify(label = 'lane-a-reviewer-r1') {
  return guard('--verify', 'run1', '--label', label);
}

beforeEach(() => {
  root = makeTempDir();
  repo = initRepo(path.join(root, 'repo'));
  write(path.join(repo, '.gitignore'), 'dist/\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-qm', 'ignore dist');
  lane = path.join(root, 'lane');
  git(repo, 'worktree', 'add', '-q', '-b', 't3/lane', lane, 'main');
  lane = fs.realpathSync(lane);
  env = { ...process.env, MULTI_AGENT_WORKFLOW_HOME: path.join(root, 'maw-home') };
});

afterEach(() => removeDir(root));

describe('readonly-guard', () => {
  test('record stores the snapshot in the run directory, outside the repository', async () => {
    const { result } = await record();
    assert.equal(result.ok, true);
    assert.ok(result.file.startsWith(path.join(root, 'maw-home', 'runs')));
    assert.ok(fs.existsSync(result.file));
    assert.equal(git(repo, 'status', '--porcelain'), '');
  });

  test('no change passes with exit code 0', async () => {
    await record();
    const { result, exitCode } = await verify();
    assert.equal(result.ok, true);
    assert.equal(exitCode, undefined);
  });

  test('gitignored build output does not count as a write', async () => {
    await record();
    write(path.join(lane, 'dist', 'bundle.js'), 'built\n');
    assert.equal((await verify()).result.ok, true);
  });

  test('new untracked file fails with exit code 3', async () => {
    await record();
    write(path.join(lane, 'notes.md'), 'reviewer wrote this\n');
    const { result, exitCode } = await verify();
    assert.equal(result.ok, false);
    assert.equal(exitCode, 3);
    const laneCheck = result.checks.find((c) => c.path === lane);
    assert.deepEqual(laneCheck.changes, ['untracked file added: notes.md']);
  });

  test('editing a tracked file is detected', async () => {
    await record();
    fs.appendFileSync(path.join(repo, 'a.txt'), 'edit\n');
    const { result } = await verify();
    assert.equal(result.ok, false);
    assert.match(result.checks.find((c) => c.path === repo).changes[0], /tracked files changed/);
  });

  test('further edits to an already-dirty file are detected', async () => {
    fs.appendFileSync(path.join(repo, 'a.txt'), 'coordinator wip\n');
    await record();
    fs.appendFileSync(path.join(repo, 'a.txt'), 'reviewer edit\n');
    const { result } = await verify();
    assert.equal(result.ok, false);
    assert.match(result.checks.find((c) => c.path === repo).changes[0], /already-modified/);
  });

  test('a commit or branch switch is detected', async () => {
    await record();
    commitFile(lane, 'sneaky.txt', 'x\n');
    git(repo, 'switch', '-q', '-c', 'other');
    const { result } = await verify();
    assert.match(result.checks.find((c) => c.path === lane).changes.join('\n'), /HEAD moved/);
    assert.match(result.checks.find((c) => c.path === repo).changes.join('\n'), /branch changed/);
  });

  test('editing an untracked file that existed before is detected', async () => {
    write(path.join(lane, 'draft.txt'), 'v1\n');
    await record();
    write(path.join(lane, 'draft.txt'), 'v2\n');
    const { result } = await verify();
    assert.deepEqual(result.checks.find((c) => c.path === lane).changes, ['untracked file modified: draft.txt']);
  });

  test('removed checkout is reported', async () => {
    await record();
    git(repo, 'worktree', 'remove', lane);
    const { result } = await verify();
    assert.deepEqual(result.checks.find((c) => c.path === lane).changes, ['checkout no longer exists']);
  });

  test('argument validation', async () => {
    assert.throws(() => runGuard(['--record', 'run1', '--label', '../escape', '--path', repo], env, repo), /Invalid --label/);
    assert.throws(() => runGuard(['--record', 'run1', '--label', 'ok-label'], env, repo), /--path/);
    assert.throws(() => runGuard(['--verify', 'run1', '--label', 'never-recorded'], env, repo), /No snapshot/);
    assert.throws(() => runGuard(['--record', 'run1', '--label', 'x1', '--path', root], env, repo), /Not a Git checkout/);
  });
});
