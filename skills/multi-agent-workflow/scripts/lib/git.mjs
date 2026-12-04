import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 以 shell:false 调用系统 git，返回去掉首尾空白的输出。
 * 不抛异常，由调用方按 status 判断成败。
 */
export function runGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  return {
    status: typeof res.status === 'number' ? res.status : 1,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || (res.error ? String(res.error.message) : '')).trim(),
  };
}

/** 路径存在时返回真实路径（macOS 上 /tmp 与 /private/tmp 需要归一），否则返回绝对路径。 */
export function canonicalPath(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * 解析 `git worktree list --porcelain` 输出。
 * 第一条固定是主检出目录。
 */
export function parseWorktreeList(porcelain) {
  const entries = [];
  let current = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = {
        path: canonicalPath(line.slice('worktree '.length)),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) current.head = line.slice(5);
    else if (line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length);
    else if (line === 'detached') current.detached = true;
    else if (line === 'bare') current.bare = true;
    else if (line === 'locked' || line.startsWith('locked ')) current.locked = true;
    else if (line === 'prunable' || line.startsWith('prunable ')) current.prunable = true;
  }
  return entries;
}

/**
 * 识别当前仓库：仓库名取主检出目录名（在 T3 子 worktree 里运行也能得到同一个名字），
 * 同时返回协调员所在 worktree 与当前提交。
 */
export function resolveRepoIdentity(cwd = process.cwd()) {
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (top.status !== 0) {
    throw new Error(`Current directory is not inside a Git repository: ${path.resolve(cwd)}`);
  }
  const list = runGit(['worktree', 'list', '--porcelain'], cwd);
  const worktrees = list.status === 0 ? parseWorktreeList(list.stdout) : [];
  const common = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
  let mainWorktree = worktrees[0]?.path || canonicalPath(top.stdout);
  if (common.status === 0 && path.basename(common.stdout) === '.git') {
    mainWorktree = canonicalPath(path.dirname(common.stdout));
  }
  const head = runGit(['rev-parse', 'HEAD'], cwd);
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return {
    worktreeRoot: canonicalPath(top.stdout),
    mainWorktree,
    repoName: path.basename(mainWorktree).replace(/\.git$/, ''),
    headSha: head.status === 0 ? head.stdout : null,
    branch: branch.status === 0 ? branch.stdout : null,
    worktrees,
  };
}
