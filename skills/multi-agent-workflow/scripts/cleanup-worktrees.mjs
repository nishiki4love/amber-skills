#!/usr/bin/env node
// 回收已合入的泳道 worktree 与分支。
// 默认只预演（列出可回收项与跳过原因），--apply 只作用于显式传入的 --worktree / --branch，
// 从不使用 --force：有未提交改动、未合入目标分支、被锁定的 worktree 一律跳过。
// 主检出目录与协调员自己所在的 worktree 永远不会被回收。
// 合入判定识别普通合并、变基合入与压缩合并，也接受协调员核实过的 PR 合入证据。
// T3 管理的 worktree 必须提供所属子会话的状态，确认会话已结束并已 settle 才回收，避免 T3 线程指向被删目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import { canonicalPath, detectMerge, parseWorktreeList, runGit } from './lib/git.mjs';

class UsageError extends Error {}

const USAGE = `Usage:
  node cleanup-worktrees.mjs [--base main] --worktree <path>... [--branch <branch>...]          Dry run, list reclaimable items
  node cleanup-worktrees.mjs [--base main] --worktree <path>... [--branch <branch>...] --apply  Reclaim
  node cleanup-worktrees.mjs [--base main] --scan [--prefix t3/]                                Read-only scan for leftovers

Options:
  --base <ref>                 Target branch used to decide merged state, default main
  --worktree <path>            Lane worktreePath recorded in this run's STATE.md, repeatable
  --branch <branch>            Branch to delete as well (use when the worktree no longer exists), repeatable
  --thread-state <file|->      JSON array of the owning T3 child sessions, required to reclaim T3-managed worktrees:
                               [{"worktreePath": "...", "threadId": "...", "status": "completed", "settled": true,
                                 "pendingBackgroundTasks": 0}]
  --merged-pr <branch>=<url>   Merge evidence for a branch whose PR the coordinator confirmed as merged
                               (pull_request_read), for merges git cannot prove; repeatable
  --t3-root <path>             T3 data directory, default $T3CODE_HOME or ~/.t3; worktrees under <root>/worktrees are T3-managed
  --scan                       List all worktrees and branches matching the prefix, read-only, cannot be combined with --apply
  --prefix <prefix>            Branch prefix for --scan, default t3/
  --repo <path>                Run inside the given repository, default current directory
  --json                       Print JSON

Merge evidence (reported as "via"): ancestor (merge or fast-forward), rebase (every commit has an equivalent
patch in the target), squash (the branch diff matches one commit in the target), pr (--merged-pr).`;

// T3 子会话仍可能使用 worktree 的状态，处于这些状态时一律不回收
const ACTIVE_THREAD_STATES = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);

function parseArgs(argv) {
  const args = {
    base: 'main',
    worktrees: [],
    branches: [],
    threadState: null,
    mergedPrs: new Map(),
    t3Root: null,
    scan: false,
    prefix: 't3/',
    apply: false,
    json: false,
    repo: process.cwd(),
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${token} is missing a value`);
      return value;
    };
    if (token === '--base') args.base = next();
    else if (token === '--worktree') args.worktrees.push(next());
    else if (token === '--branch') args.branches.push(next());
    else if (token === '--thread-state') args.threadState = next();
    else if (token === '--merged-pr') {
      const value = next();
      const eq = value.indexOf('=');
      if (eq <= 0 || eq === value.length - 1) throw new UsageError('--merged-pr expects <branch>=<pr-url>');
      args.mergedPrs.set(value.slice(0, eq), value.slice(eq + 1));
    } else if (token === '--t3-root') args.t3Root = next();
    else if (token === '--scan') args.scan = true;
    else if (token === '--prefix') args.prefix = next();
    else if (token === '--apply') args.apply = true;
    else if (token === '--json') args.json = true;
    else if (token === '--repo') args.repo = next();
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new UsageError(`Unknown argument: ${token}`);
  }
  if (args.apply && args.scan) {
    throw new UsageError('--scan is only for read-only scans; to reclaim, list the user-approved items explicitly with --worktree / --branch');
  }
  if (!args.help && !args.scan && args.worktrees.length === 0 && args.branches.length === 0) {
    throw new UsageError('Specify --worktree / --branch, or use --scan for a read-only scan');
  }
  return args;
}

/** 合入证据：先用 git 只读判定，git 证明不了时再看协调员提供的 PR 证据。 */
function mergeEvidence(sha, branch, ctx) {
  const git = detectMerge(sha, ctx.baseSha, ctx.cwd);
  if (git.merged) return git;
  if (branch && ctx.mergedPrs.has(branch)) {
    return { merged: true, via: 'pr', detail: `PR confirmed merged: ${ctx.mergedPrs.get(branch)}` };
  }
  return git;
}

/** 读取 --thread-state，按 worktree 真实路径建索引。 */
function loadThreadState(source) {
  if (!source) return null;
  const text = source === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(source), 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--thread-state is not valid JSON: ${error.message}`);
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.threads) ? parsed.threads : null;
  if (!list) throw new UsageError('--thread-state must be a JSON array (or an object with a "threads" array)');
  const byPath = new Map();
  for (const entry of list) {
    if (!entry || typeof entry.worktreePath !== 'string' || !entry.worktreePath.trim()) {
      throw new UsageError('every --thread-state entry needs a non-empty "worktreePath"');
    }
    byPath.set(canonicalPath(entry.worktreePath), entry);
  }
  return byPath;
}

function resolveT3WorktreesRoot(explicit, env = process.env) {
  const root = explicit || (env.T3CODE_HOME && env.T3CODE_HOME.trim()) || path.join(os.homedir(), '.t3');
  return canonicalPath(path.join(root, 'worktrees'));
}

function isUnder(child, parent) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * T3 管理的 worktree 由 T3 子会话持有，T3 本身不提供回收工具，删除只能走 git。
 * 因此必须先确认所属子会话已结束、已 settle、没有后台任务，返回跳过原因或 null。
 */
function threadOwnershipBlocker(entry, ctx) {
  if (!isUnder(entry.path, ctx.t3WorktreesRoot)) return null;
  if (!ctx.threadState) {
    return 'T3-managed worktree: pass --thread-state with the owning child session state';
  }
  const owner = ctx.threadState.get(entry.path);
  if (!owner) return 'T3-managed worktree: no matching entry in --thread-state';
  const status = String(owner.status || '').toLowerCase();
  if (!status) return `T3 session ${owner.threadId ?? '(unknown)'} has no status`;
  if (ACTIVE_THREAD_STATES.has(status)) return `T3 session ${owner.threadId ?? '(unknown)'} is still ${status}`;
  const pending = Array.isArray(owner.pendingBackgroundTasks)
    ? owner.pendingBackgroundTasks.length
    : Number(owner.pendingBackgroundTasks || 0);
  if (pending > 0) return `T3 session ${owner.threadId ?? '(unknown)'} has ${pending} pending background task(s)`;
  if (owner.settled !== true && owner.archived !== true) {
    return `T3 session ${owner.threadId ?? '(unknown)'} is not settled or archived yet`;
  }
  return null;
}

function branchSha(branch, cwd) {
  const res = runGit(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`], cwd);
  return res.status === 0 ? res.stdout : null;
}

/** 评估一个 worktree 能否回收，返回带原因的结果。 */
function evaluateWorktree(entry, ctx) {
  const item = {
    path: entry.path,
    branch: entry.branch,
    head: entry.head,
    t3Managed: isUnder(entry.path, ctx.t3WorktreesRoot),
    mergedVia: null,
    eligible: false,
    reason: '',
    actions: [],
  };
  if (entry.path === ctx.mainWorktree) return { ...item, reason: 'main checkout, not reclaimed' };
  if (entry.path === ctx.selfWorktree) return { ...item, reason: "coordinator's current worktree, not reclaimed" };
  if (entry.bare) return { ...item, reason: 'bare repository entry, not reclaimed' };
  if (entry.locked) return { ...item, reason: 'worktree is locked' };
  if (entry.prunable) {
    return { ...item, eligible: true, reason: 'directory no longer exists, prune only', actions: ['prune'] };
  }
  const status = runGit(['status', '--porcelain'], entry.path);
  if (status.status !== 0) return { ...item, reason: `cannot read status: ${status.stderr}` };
  if (status.stdout) return { ...item, reason: 'has uncommitted or untracked changes' };
  const evidence = mergeEvidence(entry.head, entry.branch, ctx);
  if (!evidence.merged) {
    return { ...item, reason: `head not merged into ${ctx.base} (${evidence.detail})` };
  }
  const blocker = threadOwnershipBlocker(entry, ctx);
  if (blocker) return { ...item, mergedVia: evidence.via, reason: `merged (${evidence.via}) but ${blocker}` };
  const actions = ['remove-worktree'];
  if (entry.branch) actions.push('delete-branch');
  return {
    ...item,
    mergedVia: evidence.via,
    eligible: true,
    reason: `merged into ${ctx.base} via ${evidence.via} and working tree clean`,
    actions,
  };
}

/** 评估一个不挂在 worktree 上的分支能否删除。 */
function evaluateBranch(branch, ctx, removingPaths) {
  const sha = branchSha(branch, ctx.cwd);
  const item = { branch, head: sha, mergedVia: null, eligible: false, reason: '' };
  if (!sha) return { ...item, reason: 'branch does not exist' };
  if (branch === ctx.base) return { ...item, reason: 'target branch itself, not deleted' };
  const holder = ctx.worktrees.find((w) => w.branch === branch);
  if (holder && !removingPaths.has(holder.path)) {
    return { ...item, reason: `still checked out by worktree: ${holder.path}` };
  }
  const evidence = mergeEvidence(sha, branch, ctx);
  if (!evidence.merged) return { ...item, reason: `not merged into ${ctx.base} (${evidence.detail})` };
  return { ...item, mergedVia: evidence.via, eligible: true, reason: `merged into ${ctx.base} via ${evidence.via}` };
}

/** 删除分支：合入证据已确认，用带期望值的 update-ref 保证分支没有在此期间移动。 */
function deleteBranch(branch, expectedSha, cwd) {
  const res = runGit(['update-ref', '-d', `refs/heads/${branch}`, expectedSha], cwd);
  if (res.status === 0) {
    // 分支配置段可能不存在，忽略失败
    runGit(['config', '--remove-section', `branch.${branch}`], cwd);
  }
  return res;
}

export function runCleanup(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return null;
  }
  const cwd = path.resolve(args.repo);
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (top.status !== 0) throw new UsageError(`Not inside a Git repository: ${cwd}`);
  const base = runGit(['rev-parse', '--verify', '-q', `${args.base}^{commit}`], cwd);
  if (base.status !== 0) throw new UsageError(`Target branch does not exist: ${args.base}`);
  const listed = runGit(['worktree', 'list', '--porcelain'], cwd);
  if (listed.status !== 0) throw new Error(`Failed to read worktree list: ${listed.stderr}`);
  const worktrees = parseWorktreeList(listed.stdout);
  const ctx = {
    cwd,
    base: args.base,
    baseSha: base.stdout,
    worktrees,
    mainWorktree: worktrees[0]?.path,
    selfWorktree: canonicalPath(top.stdout),
    mergedPrs: args.mergedPrs,
    threadState: loadThreadState(args.threadState),
    t3WorktreesRoot: resolveT3WorktreesRoot(args.t3Root, env),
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
          : { path: target, branch: null, head: null, eligible: false, reason: 'not in the git worktree list', actions: [] },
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
  const label = { 'dry-run': 'dry run (nothing executed)', scan: 'read-only scan (nothing executed)', apply: 'executed' }[result.mode];
  console.log(`Worktree cleanup ${label}, target branch ${result.base} @ ${result.baseSha.slice(0, 8)}`);
  console.log('\nworktree:');
  if (result.worktrees.length === 0) console.log('  (none)');
  for (const w of result.worktrees) {
    const t3 = w.t3Managed ? '  (T3-managed)' : '';
    console.log(`  ${w.eligible ? 'reclaim' : 'skip   '}  ${w.path}  [${w.branch ?? 'detached HEAD'}]${t3}  ${w.reason}`);
  }
  console.log('\nbranches:');
  if (result.branches.length === 0) console.log('  (none)');
  for (const b of result.branches) {
    console.log(`  ${b.eligible ? 'delete ' : 'skip   '}  ${b.branch}  ${b.reason}`);
  }
  if (result.applied.length) {
    console.log('\nresults:');
    for (const a of result.applied) {
      console.log(`  ${a.ok ? 'ok    ' : 'failed'}  ${a.action}  ${a.target}${a.ok || !a.detail ? '' : `  ${a.detail}`}`);
    }
  }
}

const isDirectExecution = isMainModule(import.meta.url);

if (isDirectExecution) {
  try {
    runCleanup();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
