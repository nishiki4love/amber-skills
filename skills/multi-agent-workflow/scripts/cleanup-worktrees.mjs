#!/usr/bin/env node
// 回收已合入的泳道 worktree 与分支。
// 默认只预演（列出可回收项与跳过原因），--apply 只作用于显式传入的 --worktree / --branch，
// 从不使用 --force：有未提交改动、未合入目标分支、被锁定的 worktree 一律跳过。
// 主检出目录与协调员自己所在的 worktree 永远不会被回收。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalPath, parseWorktreeList, runGit } from './lib/git.mjs';

class UsageError extends Error {}

const USAGE = `用法:
  node cleanup-worktrees.mjs [--base main] --worktree <路径>... [--branch <分支>...]          预演，列出可回收项
  node cleanup-worktrees.mjs [--base main] --worktree <路径>... [--branch <分支>...] --apply  执行回收
  node cleanup-worktrees.mjs [--base main] --scan [--prefix t3/]                              只读扫描历史残留

选项:
  --base <ref>       合入判定的目标分支，默认 main
  --worktree <路径>  本次运行 STATE.md 中记录的泳道 worktreePath，可重复
  --branch <分支>    需要一并删除的分支（worktree 已不存在时使用），可重复
  --scan             列出所有前缀匹配的 worktree 与分支，只读，不能与 --apply 同用
  --prefix <前缀>    --scan 的分支前缀，默认 t3/
  --repo <路径>      在指定仓库内执行，默认当前目录
  --json             输出 JSON`;

function parseArgs(argv) {
  const args = { base: 'main', worktrees: [], branches: [], scan: false, prefix: 't3/', apply: false, json: false, repo: process.cwd(), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${token} 缺少参数值`);
      return value;
    };
    if (token === '--base') args.base = next();
    else if (token === '--worktree') args.worktrees.push(next());
    else if (token === '--branch') args.branches.push(next());
    else if (token === '--scan') args.scan = true;
    else if (token === '--prefix') args.prefix = next();
    else if (token === '--apply') args.apply = true;
    else if (token === '--json') args.json = true;
    else if (token === '--repo') args.repo = next();
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new UsageError(`未知参数: ${token}`);
  }
  if (args.apply && args.scan) {
    throw new UsageError('--scan 只用于只读扫描；执行回收时请用 --worktree / --branch 显式列出用户已批准的项');
  }
  if (!args.help && !args.scan && args.worktrees.length === 0 && args.branches.length === 0) {
    throw new UsageError('请指定 --worktree / --branch，或使用 --scan 只读扫描');
  }
  return args;
}

function isMerged(sha, baseSha, cwd) {
  return runGit(['merge-base', '--is-ancestor', sha, baseSha], cwd).status === 0;
}

function branchSha(branch, cwd) {
  const res = runGit(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`], cwd);
  return res.status === 0 ? res.stdout : null;
}

/** 评估一个 worktree 能否回收，返回带原因的结果。 */
function evaluateWorktree(entry, ctx) {
  const item = { path: entry.path, branch: entry.branch, head: entry.head, eligible: false, reason: '', actions: [] };
  if (entry.path === ctx.mainWorktree) return { ...item, reason: '主检出目录，不回收' };
  if (entry.path === ctx.selfWorktree) return { ...item, reason: '协调员当前所在的 worktree，不回收' };
  if (entry.bare) return { ...item, reason: '裸仓库条目，不回收' };
  if (entry.locked) return { ...item, reason: 'worktree 已被锁定' };
  if (entry.prunable) {
    return { ...item, eligible: true, reason: '目录已不存在，只需 prune', actions: ['prune'] };
  }
  const status = runGit(['status', '--porcelain'], entry.path);
  if (status.status !== 0) return { ...item, reason: `无法读取状态: ${status.stderr}` };
  if (status.stdout) return { ...item, reason: '存在未提交或未跟踪的改动' };
  if (!entry.head || !isMerged(entry.head, ctx.baseSha, ctx.cwd)) {
    return { ...item, reason: `head 未合入 ${ctx.base}` };
  }
  const actions = ['remove-worktree'];
  if (entry.branch) actions.push('delete-branch');
  return { ...item, eligible: true, reason: `已合入 ${ctx.base} 且工作树干净`, actions };
}

/** 评估一个不挂在 worktree 上的分支能否删除。 */
function evaluateBranch(branch, ctx, removingPaths) {
  const sha = branchSha(branch, ctx.cwd);
  const item = { branch, head: sha, eligible: false, reason: '' };
  if (!sha) return { ...item, reason: '分支不存在' };
  if (branch === ctx.base) return { ...item, reason: '目标分支本身，不删除' };
  const holder = ctx.worktrees.find((w) => w.branch === branch);
  if (holder && !removingPaths.has(holder.path)) {
    return { ...item, reason: `仍被 worktree 检出: ${holder.path}` };
  }
  if (!isMerged(sha, ctx.baseSha, ctx.cwd)) return { ...item, reason: `未合入 ${ctx.base}` };
  return { ...item, eligible: true, reason: `已合入 ${ctx.base}` };
}

/** 删除分支：已确认是目标分支的祖先，用带期望值的 update-ref 保证分支没有在此期间移动。 */
function deleteBranch(branch, expectedSha, cwd) {
  const res = runGit(['update-ref', '-d', `refs/heads/${branch}`, expectedSha], cwd);
  if (res.status === 0) {
    // 分支配置段可能不存在，忽略失败
    runGit(['config', '--remove-section', `branch.${branch}`], cwd);
  }
  return res;
}

export function runCleanup(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return null;
  }
  const cwd = path.resolve(args.repo);
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (top.status !== 0) throw new UsageError(`不在 Git 仓库内: ${cwd}`);
  const base = runGit(['rev-parse', '--verify', '-q', `${args.base}^{commit}`], cwd);
  if (base.status !== 0) throw new UsageError(`目标分支不存在: ${args.base}`);
  const listed = runGit(['worktree', 'list', '--porcelain'], cwd);
  if (listed.status !== 0) throw new Error(`读取 worktree 列表失败: ${listed.stderr}`);
  const worktrees = parseWorktreeList(listed.stdout);
  const ctx = {
    cwd,
    base: args.base,
    baseSha: base.stdout,
    worktrees,
    mainWorktree: worktrees[0]?.path,
    selfWorktree: canonicalPath(top.stdout),
  };

  // 1. 确定候选 worktree
  const worktreeItems = [];
  if (args.scan) {
    for (const entry of worktrees.slice(1)) {
      if (entry.branch && entry.branch.startsWith(args.prefix)) worktreeItems.push(evaluateWorktree(entry, ctx));
    }
  } else {
    for (const raw of args.worktrees) {
      const target = canonicalPath(raw);
      const entry = worktrees.find((w) => w.path === target);
      worktreeItems.push(
        entry
          ? evaluateWorktree(entry, ctx)
          : { path: target, branch: null, head: null, eligible: false, reason: '不在 git worktree 列表中', actions: [] },
      );
    }
  }

  // 2. 确定候选分支（不重复处理已随 worktree 一起删除的分支）
  const removingPaths = new Set(worktreeItems.filter((w) => w.eligible).map((w) => w.path));
  const coveredBranches = new Set(worktreeItems.filter((w) => w.branch).map((w) => w.branch));
  let branchNames = args.branches;
  if (args.scan) {
    const refs = runGit(['for-each-ref', '--format=%(refname:short)', `refs/heads/${args.prefix}`], cwd);
    branchNames = refs.status === 0 && refs.stdout ? refs.stdout.split('\n') : [];
    branchNames = branchNames.filter((b) => !worktrees.some((w) => w.branch === b));
  }
  const branchItems = branchNames
    .filter((b) => !coveredBranches.has(b))
    .map((b) => evaluateBranch(b, ctx, removingPaths));

  // 3. 执行（只在 --apply 且显式列出时）
  const applied = [];
  let failed = false;
  if (args.apply) {
    for (const item of worktreeItems.filter((w) => w.eligible)) {
      if (item.actions.includes('remove-worktree')) {
        const res = runGit(['worktree', 'remove', item.path], cwd);
        applied.push({ action: 'remove-worktree', target: item.path, ok: res.status === 0, detail: res.stderr });
        if (res.status !== 0) {
          failed = true;
          continue;
        }
      }
      if (item.actions.includes('delete-branch')) {
        const res = deleteBranch(item.branch, item.head, cwd);
        applied.push({ action: 'delete-branch', target: item.branch, ok: res.status === 0, detail: res.stderr });
        if (res.status !== 0) failed = true;
      }
    }
    for (const item of branchItems.filter((b) => b.eligible)) {
      const res = deleteBranch(item.branch, item.head, cwd);
      applied.push({ action: 'delete-branch', target: item.branch, ok: res.status === 0, detail: res.stderr });
      if (res.status !== 0) failed = true;
    }
    const prune = runGit(['worktree', 'prune'], cwd);
    applied.push({ action: 'prune', target: '.', ok: prune.status === 0, detail: prune.stderr });
  }

  const result = {
    ok: !failed,
    mode: args.apply ? 'apply' : args.scan ? 'scan' : 'dry-run',
    base: args.base,
    baseSha: ctx.baseSha,
    worktrees: worktreeItems,
    branches: branchItems,
    applied,
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(result);
  }
  if (failed) process.exitCode = 1;
  return result;
}

function printHuman(result) {
  const label = { 'dry-run': '预演（未执行）', scan: '只读扫描（未执行）', apply: '已执行' }[result.mode];
  console.log(`worktree 回收 ${label}，目标分支 ${result.base} @ ${result.baseSha.slice(0, 8)}`);
  console.log('\nworktree:');
  if (result.worktrees.length === 0) console.log('  （无）');
  for (const w of result.worktrees) {
    console.log(`  ${w.eligible ? '可回收' : '跳过  '}  ${w.path}  [${w.branch ?? '分离 HEAD'}]  ${w.reason}`);
  }
  console.log('\n分支:');
  if (result.branches.length === 0) console.log('  （无）');
  for (const b of result.branches) {
    console.log(`  ${b.eligible ? '可删除' : '跳过  '}  ${b.branch}  ${b.reason}`);
  }
  if (result.applied.length) {
    console.log('\n执行结果:');
    for (const a of result.applied) {
      console.log(`  ${a.ok ? '成功' : '失败'}  ${a.action}  ${a.target}${a.ok || !a.detail ? '' : `  ${a.detail}`}`);
    }
  }
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  try {
    runCleanup();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
