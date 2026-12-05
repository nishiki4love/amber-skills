#!/usr/bin/env node
// 只读角色的运行时守卫。
// T3 的 delegate_task 没有真正的只读模式：runtimeMode 的收窄档位只会暂停等人批准，并不禁止写入。
// 因此 permissions: "read-only" 只是写在简报里的约束。本脚本在派发前给相关 checkout 拍快照，
// 收到交付后再比对：HEAD、分支、已跟踪文件的改动和未跟踪文件，任何变化都算越权写入。
// 被 .gitignore 忽略的构建产物不计入，审查时跑测试生成的产物不会误报。
// 快照存放在运行目录的 guards/ 下，不进入 Git。零 npm 依赖，git 调用一律 shell:false。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import { canonicalPath, runGit } from './lib/git.mjs';
import { RUN_ID_PATTERN, resolveRunPaths } from './run-state.mjs';

class UsageError extends Error {}

const USAGE = `Usage:
  node readonly-guard.mjs --record <run-id> --label <label> --path <checkout>... [--json]
      Before dispatching a read-only role: snapshot each checkout it can reach
  node readonly-guard.mjs --verify <run-id> --label <label> [--json]
      After the delivery: compare against the snapshot; exit code 3 when anything changed

Pass every checkout the read-only role can touch: the coordinator checkout for isolation "shared",
plus the lane worktree it reviews. Labels use the same characters as run-ids, for example
<lane>-reviewer-r1. Snapshots live in <run-dir>/guards/<label>.json and never enter Git.`;

function parseArgs(argv) {
  const args = { mode: null, runId: null, label: null, paths: [], json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${token} is missing a value`);
      return value;
    };
    if (token === '--record' || token === '--verify') {
      args.mode = token.slice(2);
      args.runId = next();
    } else if (token === '--label') args.label = next();
    else if (token === '--path') args.paths.push(next());
    else if (token === '--json') args.json = true;
    else if (token === '--help' || token === '-h') args.mode = 'help';
    else throw new UsageError(`Unknown argument: ${token}`);
  }
  if (args.mode === 'record' || args.mode === 'verify') {
    if (!args.label || !RUN_ID_PATTERN.test(args.label)) {
      throw new UsageError(`Invalid --label: ${args.label ?? '(empty)'}; use letters, digits, dots, underscores and hyphens`);
    }
  }
  if (args.mode === 'record' && args.paths.length === 0) {
    throw new UsageError('--record needs at least one --path');
  }
  return args;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** 给一个 checkout 拍快照：HEAD、分支、状态行、已跟踪改动的哈希、未跟踪文件的内容哈希。 */
export function snapshotCheckout(checkout) {
  const dir = canonicalPath(checkout);
  const top = runGit(['rev-parse', '--show-toplevel'], dir);
  if (top.status !== 0) throw new UsageError(`Not a Git checkout: ${dir}`);
  const head = runGit(['rev-parse', '--verify', '-q', 'HEAD'], dir);
  const branch = runGit(['symbolic-ref', '-q', '--short', 'HEAD'], dir);
  const status = runGit(['status', '--porcelain=v1', '--untracked-files=all'], dir);
  if (status.status !== 0) throw new Error(`Cannot read status of ${dir}: ${status.stderr}`);
  const diff = runGit(['diff', '--binary', '--no-color', '--no-ext-diff', 'HEAD'], dir);
  const untrackedList = runGit(['ls-files', '--others', '--exclude-standard'], dir);
  const untracked = {};
  const files = untrackedList.stdout ? untrackedList.stdout.split('\n').filter(Boolean) : [];
  if (files.length > 0) {
    const hashes = runGit(['hash-object', '--stdin-paths'], dir, { input: `${files.join('\n')}\n` });
    const ids = hashes.status === 0 ? hashes.stdout.split('\n') : [];
    files.forEach((file, idx) => {
      untracked[file] = ids[idx] || 'unreadable';
    });
  }
  return {
    path: canonicalPath(top.stdout),
    head: head.status === 0 ? head.stdout : null,
    branch: branch.status === 0 ? branch.stdout : null,
    status: status.stdout ? status.stdout.split('\n') : [],
    trackedDiffHash: sha256(diff.stdout),
    untracked,
  };
}

/** 比对两份快照，返回人类可读的变化列表；空数组表示没有越权写入。 */
export function compareSnapshots(before, after) {
  const changes = [];
  if (before.head !== after.head) changes.push(`HEAD moved: ${before.head ?? '(none)'} -> ${after.head ?? '(none)'}`);
  if (before.branch !== after.branch) changes.push(`branch changed: ${before.branch ?? '(detached)'} -> ${after.branch ?? '(detached)'}`);
  if (before.trackedDiffHash !== after.trackedDiffHash) {
    const was = new Set(before.status);
    const now = after.status.filter((line) => !was.has(line));
    changes.push(`tracked files changed${now.length ? `: ${now.join(', ')}` : ' (content of already-modified files)'}`);
  }
  const keys = new Set([...Object.keys(before.untracked), ...Object.keys(after.untracked)]);
  for (const file of [...keys].sort()) {
    const a = before.untracked[file];
    const b = after.untracked[file];
    if (a === b) continue;
    if (!a) changes.push(`untracked file added: ${file}`);
    else if (!b) changes.push(`untracked file removed or committed: ${file}`);
    else changes.push(`untracked file modified: ${file}`);
  }
  return changes;
}

function guardFile(runId, label, cwd, env) {
  const paths = resolveRunPaths(runId, { cwd, env });
  return path.join(paths.runDir, 'guards', `${label}.json`);
}

export function runGuard(argv = process.argv.slice(2), env = process.env, cwd = process.cwd()) {
  const args = parseArgs(argv);
  if (!args.mode || args.mode === 'help') {
    console.log(USAGE);
    return null;
  }
  const file = guardFile(args.runId, args.label, cwd, env);
  let result;
  if (args.mode === 'record') {
    const snapshots = args.paths.map((p) => snapshotCheckout(p));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ label: args.label, recordedAt: new Date().toISOString(), snapshots }, null, 2)}\n`, 'utf8');
    result = { ok: true, mode: 'record', file, paths: snapshots.map((s) => ({ path: s.path, head: s.head, dirty: s.status.length > 0 })) };
  } else {
    if (!fs.existsSync(file)) throw new UsageError(`No snapshot for label "${args.label}": ${file}`);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const checks = saved.snapshots.map((before) => {
      if (!fs.existsSync(before.path)) return { path: before.path, changes: ['checkout no longer exists'] };
      return { path: before.path, changes: compareSnapshots(before, snapshotCheckout(before.path)) };
    });
    const violated = checks.some((c) => c.changes.length > 0);
    result = { ok: !violated, mode: 'verify', file, checks };
    if (violated) process.exitCode = 3;
  }

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.mode === 'record') {
    console.log(`Snapshot saved: ${result.file}`);
    for (const p of result.paths) console.log(`  ${p.path}  HEAD ${p.head?.slice(0, 8) ?? '(none)'}${p.dirty ? '  (already dirty)' : ''}`);
  } else {
    console.log(result.ok ? 'Read-only guard passed: no writes detected' : 'Read-only guard FAILED: writes detected');
    for (const c of result.checks) {
      console.log(`  ${c.changes.length ? 'changed' : 'clean  '}  ${c.path}`);
      for (const change of c.changes) console.log(`      - ${change}`);
    }
  }
  return result;
}

if (isMainModule(import.meta.url)) {
  try {
    runGuard();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
