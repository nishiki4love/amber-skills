#!/usr/bin/env node
// 运行目录与 STATE.md 管理：定位仓库外部运行目录、按模板初始化 STATE.md、列出本仓库的运行及未结束泳道。
// 零 npm 依赖，git 调用一律 shell:false。
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import { resolveRepoIdentity } from './lib/git.mjs';
import { TEMPLATES_DIR, getGlobalConfigDir } from './lib/paths.mjs';

// run-id 只允许安全字符，防止路径穿越
export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// 已结束的泳道状态，其余状态都算未结束
// 同时识别旧版中文状态值，兼容此前创建的 STATE.md
const CLOSED_LANE_STATES = new Set(['Reclaimed', 'Cancelled', '已回收', '已取消']);

const USAGE = `Usage:
  node run-state.mjs --init <run-id> [--base <branch>] [--light] [--json]
                                                                 Create STATE.md in the run directory from the template (never overwrites);
                                                                 --light marks a light lane: no SPEC.md, the plan lives in STATE.md
  node run-state.mjs --path <run-id> [--json]                    Print absolute paths of the run directory, SPEC.md and STATE.md
  node run-state.mjs --list [--json]                             List this repository's runs and open lane counts (most recent first)

Run directory: $MULTI_AGENT_WORKFLOW_HOME/runs/<repo-name>/<run-id>/ (defaults to ~/.config/multi-agent-workflow/runs/... when unset)
Suggested run-id format: <YYYYMMDD>-<short-topic>, for example 20261204-auth-refactor`;

function parseArgs(argv) {
  const args = { mode: null, runId: null, base: 'main', light: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--init' || token === '--path') {
      args.mode = token.slice(2);
      args.runId = argv[++i] ?? null;
    } else if (token === '--list') {
      args.mode = 'list';
    } else if (token === '--base') {
      args.base = argv[++i] ?? 'main';
    } else if (token === '--light') {
      args.light = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--help' || token === '-h') {
      args.mode = 'help';
    } else {
      throw new UsageError(`Unknown argument: ${token}`);
    }
  }
  return args;
}

class UsageError extends Error {}

export function resolveRunPaths(runId, { cwd = process.cwd(), env = process.env } = {}) {
  if (!runId || !RUN_ID_PATTERN.test(runId)) {
    throw new UsageError(`Invalid run-id: ${runId ?? '(empty)'}; only letters, digits, dots, underscores and hyphens are allowed, starting with a letter or digit`);
  }
  const repo = resolveRepoIdentity(cwd);
  const runsDir = path.join(getGlobalConfigDir(env), 'runs', repo.repoName);
  const runDir = path.join(runsDir, runId);
  return {
    repo,
    runsDir,
    runDir,
    specPath: path.join(runDir, 'SPEC.md'),
    statePath: path.join(runDir, 'STATE.md'),
  };
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 轻量泳道的方案直接写在 STATE.md 里，不单独起草 SPEC.md
const LIGHT_PLAN_SECTION = `
## Light Plan

Light lane: one read-write lane, at most 3 files, none of the full-flow triggers in SKILL.md. Fill this in before asking for approval; the brief inlines it. If the scope grows past the light-lane limits, stop, draft SPEC.md and switch to the full flow.

- Goal: <one sentence>
- Files: <at most 3 paths>
- Done criteria and verification: <commands and checks>
- Approval: <user's words, or "pending">
`;

export function initRunState(runId, { cwd = process.cwd(), env = process.env, base = 'main', light = false } = {}) {
  const paths = resolveRunPaths(runId, { cwd, env });
  fs.mkdirSync(paths.runDir, { recursive: true });
  if (fs.existsSync(paths.statePath)) {
    return { ...summarize(paths), created: false };
  }
  const template = fs.readFileSync(path.join(TEMPLATES_DIR, 'run-state.md'), 'utf8');
  const values = {
    RUN_ID: runId,
    REPO_NAME: paths.repo.repoName,
    MAIN_WORKTREE: paths.repo.mainWorktree,
    COORDINATOR_THREAD: env.T3CODE_THREAD_ID || 'unknown (not a T3 session)',
    DISPATCH_BRANCH: paths.repo.branch || 'unknown',
    DISPATCH_SHA: paths.repo.headSha || 'unknown',
    BASE_BRANCH: base,
    TIER: light ? 'light' : 'full',
    SPEC_LINE: light
      ? 'SPEC: not used (light lane; see Light Plan below)'
      : `SPEC: \`${paths.specPath}\` (approval status: pending)`,
    LIGHT_PLAN_SECTION: light ? LIGHT_PLAN_SECTION : '',
    CREATED_AT: formatNow(),
  };
  const content = template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match,
  );
  // wx：并发初始化时不覆盖对方已写入的文件
  fs.writeFileSync(paths.statePath, content, { encoding: 'utf8', flag: 'wx' });
  return { ...summarize(paths), tier: light ? 'light' : 'full', created: true };
}

function summarize(paths) {
  return {
    ok: true,
    repoName: paths.repo.repoName,
    runDir: paths.runDir,
    specPath: paths.specPath,
    statePath: paths.statePath,
  };
}

/** 从 STATE.md 的「泳道」表读出每行最后一列（状态），统计未结束泳道。 */
export function parseLaneStates(markdown) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => /^##\s+(?:Lanes|泳道)\s*$/.test(line));
  if (start < 0) return [];
  const rows = [];
  let seenHeader = false;
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    if (!line.trim().startsWith('|')) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (!seenHeader) {
      seenHeader = true;
      continue;
    }
    if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
    rows.push({ lane: cells[0], state: cells[cells.length - 1] });
  }
  return rows;
}

export function listRuns({ cwd = process.cwd(), env = process.env } = {}) {
  const repo = resolveRepoIdentity(cwd);
  const runsDir = path.join(getGlobalConfigDir(env), 'runs', repo.repoName);
  if (!fs.existsSync(runsDir)) return { ok: true, repoName: repo.repoName, runsDir, runs: [] };
  const runs = [];
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
    const runDir = path.join(runsDir, entry.name);
    const statePath = path.join(runDir, 'STATE.md');
    const specPath = path.join(runDir, 'SPEC.md');
    const mtimes = [statePath, specPath].filter((p) => fs.existsSync(p)).map((p) => fs.statSync(p).mtimeMs);
    const stateText = fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : '';
    const lanes = stateText ? parseLaneStates(stateText) : [];
    const tierMatch = stateText.match(/^- Process tier: `(light|full)`/m);
    runs.push({
      runId: entry.name,
      runDir,
      hasSpec: fs.existsSync(specPath),
      hasState: fs.existsSync(statePath),
      tier: tierMatch ? tierMatch[1] : 'full',
      updatedAt: mtimes.length ? new Date(Math.max(...mtimes)).toISOString() : null,
      laneCount: lanes.length,
      openLanes: lanes.filter((l) => !CLOSED_LANE_STATES.has(l.state)).map((l) => l.lane),
    });
  }
  runs.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { ok: true, repoName: repo.repoName, runsDir, runs };
}

export function runRunState(argv = process.argv.slice(2), env = process.env, cwd = process.cwd()) {
  const args = parseArgs(argv);
  if (!args.mode || args.mode === 'help') {
    console.log(USAGE);
    return null;
  }
  let result;
  if (args.mode === 'init') result = initRunState(args.runId, { cwd, env, base: args.base, light: args.light });
  else if (args.mode === 'path') result = { ...summarize(resolveRunPaths(args.runId, { cwd, env })) };
  else result = listRuns({ cwd, env });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (args.mode === 'list') {
    console.log(`Run directory for repository ${result.repoName}: ${result.runsDir}`);
    if (result.runs.length === 0) console.log('  (no runs yet)');
    for (const run of result.runs) {
      const open = run.openLanes.length ? `open lanes ${run.openLanes.length}: ${run.openLanes.join(', ')}` : 'no open lanes';
      console.log(`  - ${run.runId}  [${run.tier}]  updated ${run.updatedAt ?? 'unknown'}  SPEC:${run.hasSpec ? 'yes' : 'no'}  STATE:${run.hasState ? 'yes' : 'no'}  ${open}`);
    }
  } else {
    if (args.mode === 'init') console.log(result.created ? 'Created STATE.md' : 'STATE.md already exists, not overwritten');
    console.log(`Run directory: ${result.runDir}`);
    console.log(`SPEC.md: ${result.specPath}`);
    console.log(`STATE.md: ${result.statePath}`);
  }
  return result;
}

const isDirectExecution = isMainModule(import.meta.url);

if (isDirectExecution) {
  try {
    runRunState();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
