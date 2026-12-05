import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 以 shell:false 调用系统 git，返回去掉首尾空白的输出。
 * 不抛异常，由调用方按 status 判断成败。
 * input 用于把上一条命令的输出喂给 git patch-id 这类读 stdin 的子命令。
 */
export function runGit(args, cwd, { input } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 256 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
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

/** 把 `git patch-id --stable` 的输出解析成 patch-id 集合。 */
function patchIds(patchText, cwd) {
  if (!patchText) return new Set();
  const res = runGit(['patch-id', '--stable'], cwd, { input: `${patchText}\n` });
  if (res.status !== 0 || !res.stdout) return new Set();
  return new Set(res.stdout.split('\n').map((line) => line.split(' ')[0]).filter(Boolean));
}

// 两边生成补丁时必须用同一组参数，patch-id 才可比较
const PATCH_FLAGS = ['--no-color', '--no-ext-diff', '--no-renames', '--binary'];

/**
 * 判断 sha 指向的提交是否已经进入 baseSha，全部只读，不写任何对象。
 * 依次识别三种合入方式：
 *   ancestor 普通合并或快进，sha 是 baseSha 的祖先
 *   rebase   变基或 cherry-pick 合入，分支上每个提交都能在目标分支找到等价补丁
 *   squash   压缩合并，分支相对分叉点的整体 diff 与目标分支上某一个提交的补丁等价
 * 冲突解决后才合入的压缩提交补丁不同，会判为未合入，宁可漏报也不误删。
 */
export function detectMerge(sha, baseSha, cwd) {
  if (!sha) return { merged: false, via: null, detail: 'no head' };
  if (runGit(['merge-base', '--is-ancestor', sha, baseSha], cwd).status === 0) {
    return { merged: true, via: 'ancestor', detail: 'head is an ancestor of the target' };
  }

  // git cherry：以 "-" 开头的行表示目标分支已有等价补丁
  const cherry = runGit(['cherry', baseSha, sha], cwd);
  if (cherry.status === 0 && cherry.stdout) {
    const lines = cherry.stdout.split('\n').filter(Boolean);
    if (lines.length > 0 && lines.every((line) => line.startsWith('-'))) {
      return { merged: true, via: 'rebase', detail: `all ${lines.length} commit(s) have equivalent patches in the target` };
    }
  }

  const mb = runGit(['merge-base', baseSha, sha], cwd);
  if (mb.status !== 0 || !mb.stdout) return { merged: false, via: null, detail: 'no merge base with the target' };
  const branchDiff = runGit(['diff', ...PATCH_FLAGS, mb.stdout, sha], cwd);
  if (branchDiff.status !== 0 || !branchDiff.stdout) {
    return { merged: false, via: null, detail: 'branch has no diff against its merge base' };
  }
  const branchIds = patchIds(branchDiff.stdout, cwd);
  if (branchIds.size === 0) return { merged: false, via: null, detail: 'could not compute branch patch-id' };
  const baseLog = runGit(['log', '-p', '--no-merges', '--format=commit %H', ...PATCH_FLAGS, `${mb.stdout}..${baseSha}`], cwd);
  if (baseLog.status === 0 && baseLog.stdout) {
    const baseIds = patchIds(baseLog.stdout, cwd);
    const [branchId] = branchIds;
    if (baseIds.has(branchId)) {
      return { merged: true, via: 'squash', detail: 'branch diff matches a squash commit in the target' };
    }
  }
  return { merged: false, via: null, detail: 'no ancestor, rebase or squash evidence' };
}
