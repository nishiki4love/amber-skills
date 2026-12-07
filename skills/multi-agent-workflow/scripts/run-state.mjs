#!/usr/bin/env node
// 运行台账（STATE.md）、流程档位判定与只读守卫指纹校验脚本。
// 将原本散落在文档中的 shell 配方、状态枚举、熔断上限与指纹比对收口为确定性可执行逻辑。
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import { canonicalPath, parseWorktreeList, runGit } from './lib/git.mjs';
import { getGlobalConfigDir } from './lib/paths.mjs';

export class UsageError extends Error {}
export class CircuitBreakerError extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}
export class GuardFailureError extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}

export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const VALID_TIERS = ['light', 'full'];
export const VALID_STATUSES = [
  'Running',
  'In-review',
  'Repairing',
  'Passed',
  'Merged',
  'Reclaimed',
  'Cancelled',
  'Tripped',
];
export const TERMINAL_STATUSES = new Set(['Reclaimed', 'Cancelled']);
export const VALID_EVENTS = [
  'dispatched',
  'picked-up',
  'review-dispatched',
  'review-pass',
  'review-fail',
  'repair-sent',
  'replaced',
  'merged',
  'cleanup-candidate',
  'reclaimed',
  'cancelled',
  'tripped',
  'guard-before',
  'guard-after',
  'approval',
  'tier',
  'spec-approved',
  'note',
];
export const FULL_FLOW_FLAGS = new Set([
  'parallel',
  'shared-contract',
  'deps',
  'build-ci',
  'migration',
  'env',
  'security',
  'public-api',
]);

// 自动识别触发完整流程的路径模式（依赖清单、CI/构建配置、迁移、环境变量、安全敏感目录）
const FULL_FLOW_PATH_PATTERNS = [
  { trigger: 'env', re: /(^|\/)\.env(\.|$)/i },
  { trigger: 'deps', re: /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|pyproject\.toml|poetry\.lock|requirements.*\.txt)$/i },
  { trigger: 'build-ci', re: /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml|tsconfig(\..+)?\.json|vite\.config\.|webpack\.config\.|jest\.config\.|vitest\.config\.|Dockerfile|docker-compose)/i },
  { trigger: 'migration', re: /(^|\/)(migrations?|prisma\/migrations|drizzle)\//i },
  { trigger: 'security', re: /(^|\/)(auth|authn|authz|security|crypto|secrets?|oauth|jwt|rbac|permissions?)[/._-]/i },
];

const USAGE = `Usage:
  node run-state.mjs init --run-id <id> --tier <light|full> [--base main] [--cwd <dir>] [--json]
  node run-state.mjs append --state <file> --lane <lane|-> --event <event> [--status <status>] [--round <n>] [--handoffs <n>] [--kv k=v]... [--note <text>] [--max-rounds 3] [--max-handoffs 4] [--force] [--json]
  node run-state.mjs status [--state <file> | --run-id <id>] [--cwd <dir>] [--json]
  node run-state.mjs guard-before --state <file> --lane <lane> --label <label> --checkout <path>... [--json]
  node run-state.mjs guard-after --state <file> --lane <lane> --label <label> [--checkout <path>...] [--json]
  node run-state.mjs classify-tier --file <path>... [--lines <n>] [--lanes <n>] [--flag <name>]... [--json]

Exit codes:
  0  Success
  1  Runtime / state error
  2  Invalid arguments
  3  Read-only guard failed (checkout modified)
  4  Circuit breaker tripped (round or handoffs limit exceeded)`;

function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 统一从主检出目录解析仓库名与运行根目录，确保协调员与任意子 worktree 解析到同一位置。 */
export function resolveRepoRunContext({ cwd = process.cwd(), env = process.env } = {}) {
  const resolvedCwd = path.resolve(cwd);
  const listed = runGit(['worktree', 'list', '--porcelain'], resolvedCwd);
  if (listed.status !== 0) {
    throw new UsageError(`Not inside a Git repository: ${resolvedCwd}`);
  }
  const worktrees = parseWorktreeList(listed.stdout);
  const mainWorktree = worktrees[0]?.path;
  if (!mainWorktree) {
    throw new Error(`Could not determine main worktree for ${resolvedCwd}`);
  }
  const repoName = path.basename(mainWorktree, '.git');
  const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], resolvedCwd);
  const shaRes = runGit(['rev-parse', 'HEAD'], resolvedCwd);
  const runsDir = path.join(getGlobalConfigDir(env), 'runs', repoName);
  return {
    repoName,
    mainWorktree,
    runsDir,
    dispatchBranch: branchRes.status === 0 ? branchRes.stdout : 'HEAD',
    dispatchSha: shaRes.status === 0 ? shaRes.stdout : 'unknown',
    coordinatorThread: env.T3CODE_THREAD_ID || 'unknown (not a T3 session)',
  };
}

/** 根据文件列表、改动行数、泳道数与显式标记，确定性判定流程档位。 */
export function classifyTier({ files = [], lines = null, lanes = 1, flags = [] } = {}) {
  const normalizedFiles = [...new Set(files.map((f) => String(f).trim()).filter(Boolean))];
  const triggers = new Set();

  if (lanes > 1) triggers.add('parallel');
  for (const flag of flags) {
    if (!FULL_FLOW_FLAGS.has(flag)) {
      throw new UsageError(`Unknown full-flow flag "${flag}". Allowed: ${[...FULL_FLOW_FLAGS].join(', ')}`);
    }
    triggers.add(flag);
  }
  for (const file of normalizedFiles) {
    for (const rule of FULL_FLOW_PATH_PATTERNS) {
      if (rule.re.test(file)) triggers.add(rule.trigger);
    }
  }

  const triggerList = [...triggers];
  if (triggerList.length > 0 || normalizedFiles.length > 3) {
    if (normalizedFiles.length > 3 && !triggers.has('file-count>3')) {
      triggerList.push('file-count>3');
    }
    return {
      tier: 'full',
      requiresSpec: true,
      requiresIndependentReview: true,
      triggers: triggerList,
      fileCount: normalizedFiles.length,
    };
  }

  if (normalizedFiles.length <= 1 && typeof lines === 'number' && lines >= 0 && lines <= 10) {
    return {
      tier: 'direct',
      requiresSpec: false,
      requiresIndependentReview: false,
      triggers: [],
      fileCount: normalizedFiles.length,
    };
  }

  return {
    tier: 'light',
    requiresSpec: false,
    requiresIndependentReview: false,
    triggers: [],
    fileCount: normalizedFiles.length,
  };
}

/** 创建运行目录与 STATE.md；已有 STATE.md 时拒绝覆盖。 */
export function initRunState({
  runId,
  tier = 'full',
  baseBranch = 'main',
  cwd = process.cwd(),
  env = process.env,
  now = new Date(),
} = {}) {
  if (!RUN_ID_PATTERN.test(String(runId || ''))) {
    throw new UsageError(`Invalid --run-id "${runId || ''}". Must match ${RUN_ID_PATTERN}`);
  }
  if (!VALID_TIERS.includes(tier)) {
    throw new UsageError(`Invalid --tier "${tier}". Allowed: ${VALID_TIERS.join(', ')}`);
  }

  const ctx = resolveRepoRunContext({ cwd, env });
  const runDir = path.join(ctx.runsDir, runId);
  const stateFile = path.join(runDir, 'STATE.md');
  const specFile = path.join(runDir, 'SPEC.md');

  fs.mkdirSync(runDir, { recursive: true });
  if (fs.existsSync(stateFile)) {
    throw new Error(`STATE.md already exists and will not be overwritten: ${stateFile}`);
  }

  const createdAt = formatLocalTimestamp(now);
  const specStatus =
    tier === 'full'
      ? `\`${specFile}\` (approval status: pending)`
      : 'not used (light lane; see Light Plan below)';

  const lines = [
    `# Run State: ${runId}`,
    '',
    '## Summary',
    '',
    `- Repository: \`${ctx.repoName}\` (main checkout \`${ctx.mainWorktree}\`)`,
    `- Coordinator thread: \`${ctx.coordinatorThread}\``,
    `- Dispatch origin: branch \`${ctx.dispatchBranch}\` @ \`${ctx.dispatchSha}\``,
    `- Merge target branch: \`${baseBranch}\``,
    `- Process tier: \`${tier}\``,
    `- SPEC: ${specStatus}`,
    `- Created: ${createdAt}`,
    '',
  ];

  if (tier === 'light') {
    lines.push(
      '## Light Plan',
      '',
      '- Goal: <one sentence>',
      '- Files: <at most 3 paths>',
      '- Done criteria and verification: <commands and checks>',
      '- Approval: pending',
      '',
    );
  }

  lines.push(
    '## Log',
    '',
    'Append-only ledger (`- <time> | <lane> | <event> | <key=value ...> | <note>`). Maintained via `run-state.mjs`.',
    '',
  );

  fs.writeFileSync(stateFile, `${lines.join('\n')}\n`, 'utf8');

  // 完整流程自动生成外部 SPEC.md 骨架（已存在时绝不覆盖），避免遗漏文案范围或可执行验收命令章节
  let specScaffolded = false;
  if (tier === 'full' && !fs.existsSync(specFile)) {
    const specLines = [
      `# SPEC: ${runId}`,
      '',
      `- Repository: \`${ctx.repoName}\` (external file; never commit into Git)`,
      `- Merge target branch: \`${baseBranch}\``,
      '- Approval status: pending',
      '',
      '## Goal',
      '',
      '- `<verifiable feature goal>`',
      '',
      '## Scope & Disjoint Lanes (Owned Paths)',
      '',
      '- Lane `<lane-id>`: `<owned paths>`',
      '- Forbidden Paths: everything outside Owned Paths plus this external `SPEC.md`',
      '',
      '## Docs & UI Copy Impact',
      '',
      '- README / CHANGELOG / CLI or UI copy updates required: `<list or "None">`',
      '',
      '## Risks & Mitigations',
      '',
      '- `<risk and concrete mitigation>`',
      '',
      '## Verification Plan (Executable Commands)',
      '',
      '- Gate command: `<command expecting exit code 0>`',
      '- Edge-case / security checks: `<concrete assertions or preview checks>`',
      '',
    ];
    fs.writeFileSync(specFile, `${specLines.join('\n')}\n`, 'utf8');
    specScaffolded = true;
  }

  return {
    ok: true,
    runId,
    tier,
    repoName: ctx.repoName,
    mainWorktree: ctx.mainWorktree,
    runDir,
    stateFile,
    specFile: tier === 'full' ? specFile : null,
    specScaffolded,
    dispatchBranch: ctx.dispatchBranch,
    dispatchSha: ctx.dispatchSha,
    baseBranch,
    createdAt,
  };
}

function assertCleanToken(label, value) {
  const str = String(value);
  if (!str || /[\s|\r\n]/.test(str)) {
    throw new UsageError(`${label} must be non-empty and contain no spaces, newlines or "|": ${JSON.stringify(str)}`);
  }
  return str;
}

function parseKvString(kvText) {
  const map = {};
  if (!kvText || !kvText.trim()) return map;
  for (const token of kvText.trim().split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq > 0) {
      map[token.slice(0, eq)] = token.slice(eq + 1);
    }
  }
  return map;
}

/** 解析 STATE.md 中的全部日志行与旧版表格，提取泳道当前状态与守卫记录。 */
export function parseRunState(stateText) {
  const entries = [];
  const lanes = new Map();
  const guards = [];

  for (const rawLine of stateText.split('\n')) {
    const line = rawLine.trim();
    const match = line.match(/^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \| ([^|]+) \| ([^|]+) \| ([^|]*) \|(.*)$/);
    if (!match) continue;
    const [, time, rawLane, rawEvent, rawKv, rawNote] = match;
    const lane = rawLane.trim();
    const event = rawEvent.trim();
    const kv = parseKvString(rawKv);
    const note = rawNote.trim();
    const entry = { time, lane, event, kv, note };
    entries.push(entry);

    if (event === 'guard-before' || event === 'guard-after') {
      guards.push(entry);
    }

    if (lane !== '-') {
      const current = lanes.get(lane) || {
        lane,
        status: null,
        round: 0,
        handoffs: 0,
        task: null,
        head: null,
        role: null,
        model: null,
        thread: null,
        worktree: null,
        branch: null,
        lastEvent: null,
        lastTime: null,
        lastNote: '',
      };
      if (kv.status) current.status = kv.status;
      if (kv.round !== undefined && Number.isFinite(Number(kv.round))) current.round = Number(kv.round);
      if (kv.handoffs !== undefined && Number.isFinite(Number(kv.handoffs))) current.handoffs = Number(kv.handoffs);
      for (const field of ['task', 'head', 'role', 'model', 'thread', 'worktree', 'branch']) {
        if (kv[field]) current[field] = kv[field];
      }
      current.lastEvent = event;
      current.lastTime = time;
      current.lastNote = note;
      lanes.set(lane, current);
    }
  }

  // 兼容旧版表格格式（## Lanes 表中最后一列为状态）
  if (lanes.size === 0 && /^## Lanes$/m.test(stateText)) {
    const section = stateText.slice(stateText.indexOf('## Lanes'));
    const nextHeading = section.slice(8).search(/^## /m);
    const body = nextHeading >= 0 ? section.slice(0, nextHeading + 8) : section;
    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line.startsWith('|') || line.startsWith('| ---') || /^\| *Lane\b/i.test(line)) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 2) continue;
      const lane = cells[0].replace(/^`|`$/g, '');
      let status = cells.at(-1);
      if (status === '已回收') status = 'Reclaimed';
      if (status === '已取消') status = 'Cancelled';
      if (lane) {
        lanes.set(lane, {
          lane,
          status,
          round: 0,
          handoffs: 0,
          task: null,
          head: null,
          role: null,
          model: null,
          thread: null,
          worktree: null,
          branch: null,
          lastEvent: 'legacy-table',
          lastTime: null,
          lastNote: '',
        });
      }
    }
  }

  const allLanes = [...lanes.values()];
  const unfinishedLanes = allLanes.filter((l) => !TERMINAL_STATUSES.has(l.status));
  const trippedLanes = allLanes.filter((l) => l.status === 'Tripped');
  return { entries, lanes: allLanes, unfinishedLanes, trippedLanes, guards };
}

/** 追加一条规范日志，并在写入前校验枚举、格式与熔断计数上限。 */
export function appendRunLog({
  stateFile,
  lane,
  event,
  status = null,
  round = null,
  handoffs = null,
  kv = {},
  note = '',
  maxRounds = 3,
  maxHandoffs = 4,
  force = false,
  now = new Date(),
} = {}) {
  if (!stateFile) throw new UsageError('--state is required');
  const resolved = path.resolve(stateFile);
  if (!fs.existsSync(resolved)) {
    throw new Error(`STATE.md not found: ${resolved}`);
  }
  const cleanLane = assertCleanToken('--lane', lane);
  if (!VALID_EVENTS.includes(event)) {
    throw new UsageError(`Invalid --event "${event}". Allowed: ${VALID_EVENTS.join(', ')}`);
  }
  if (status !== null && !VALID_STATUSES.includes(status)) {
    throw new UsageError(`Invalid --status "${status}". Allowed: ${VALID_STATUSES.join(', ')}`);
  }
  const cleanNote = String(note || '').trim();
  if (/[|\r\n]/.test(cleanNote)) {
    throw new UsageError('--note must not contain "|" or newlines');
  }

  const kvPairs = {};
  if (status !== null) kvPairs.status = status;
  if (round !== null && round !== undefined) {
    const n = Number(round);
    if (!Number.isInteger(n) || n < 0) throw new UsageError(`Invalid --round: ${round}`);
    kvPairs.round = String(n);
  }
  if (handoffs !== null && handoffs !== undefined) {
    const n = Number(handoffs);
    if (!Number.isInteger(n) || n < 0) throw new UsageError(`Invalid --handoffs: ${handoffs}`);
    kvPairs.handoffs = String(n);
  }
  for (const [k, v] of Object.entries(kv || {})) {
    kvPairs[assertCleanToken('kv key', k)] = assertCleanToken(`kv value for ${k}`, v);
  }

  // 硬校验熔断上限、Tripped 后继续派发拦截与只读守卫时序约束
  if (!force && cleanLane !== '-' && event !== 'tripped' && status !== 'Tripped') {
    const parsed = parseRunState(fs.readFileSync(resolved, 'utf8'));
    const prior = parsed.lanes.find((l) => l.lane === cleanLane);
    const activeDispatchEvents = new Set(['dispatched', 'review-dispatched', 'repair-sent', 'replaced']);

    // 已触发熔断的泳道在人工确认（--force）前禁止继续派发或修复
    if (prior?.status === 'Tripped' && activeDispatchEvents.has(event)) {
      throw new CircuitBreakerError(
        `Lane "${cleanLane}" is already Tripped. Obtain explicit human confirmation (pass --force) before logging "${event}".`,
        { lane: cleanLane, status: prior.status, event },
      );
    }

    // 派发独立只读审查前必须先采集 guard-before 指纹（位于上一条 guard-after 之后）
    if (event === 'review-dispatched') {
      const laneGuards = parsed.guards.filter((g) => g.lane === cleanLane);
      const lastGuard = laneGuards.at(-1);
      if (!lastGuard || lastGuard.event !== 'guard-before') {
        throw new UsageError(
          `Cannot log "review-dispatched" for lane "${cleanLane}" before running "run-state.mjs guard-before" (pass --force to override).`,
        );
      }
    }

    const effectiveRound = kvPairs.round !== undefined ? Number(kvPairs.round) : prior?.round ?? 0;
    const effectiveHandoffs = kvPairs.handoffs !== undefined ? Number(kvPairs.handoffs) : prior?.handoffs ?? 0;
    if (effectiveRound > maxRounds) {
      throw new CircuitBreakerError(
        `Circuit breaker tripped for lane "${cleanLane}": round=${effectiveRound} exceeds limit ${maxRounds}. Log --event tripped --status Tripped and escalate to human.`,
        { lane: cleanLane, round: effectiveRound, maxRounds, handoffs: effectiveHandoffs, maxHandoffs },
      );
    }
    if (effectiveHandoffs > maxHandoffs) {
      throw new CircuitBreakerError(
        `Circuit breaker tripped for lane "${cleanLane}": handoffs=${effectiveHandoffs} exceeds limit ${maxHandoffs}. Log --event tripped --status Tripped and escalate to human.`,
        { lane: cleanLane, round: effectiveRound, maxRounds, handoffs: effectiveHandoffs, maxHandoffs },
      );
    }
  }

  const time = formatLocalTimestamp(now);
  const kvText = Object.entries(kvPairs)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  const line = `- ${time} | ${cleanLane} | ${event} | ${kvText} | ${cleanNote}`;

  const existing = fs.readFileSync(resolved, 'utf8');
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(resolved, `${prefix}${line}\n`, 'utf8');
  return { ok: true, stateFile: resolved, line, time, lane: cleanLane, event, kv: kvPairs, note: cleanNote };
}

/** 计算单个 Git 检出目录的只读守卫指纹（忽略 .gitignore 产物，覆盖 HEAD、分支、跟踪 diff 与非 ASCII 未跟踪文件内容）。 */
export function computeCheckoutFingerprint(checkoutPath) {
  const checkout = canonicalPath(checkoutPath);
  const parts = [];

  const headRes = runGit(['rev-parse', '-q', '--verify', 'HEAD'], checkout);
  if (headRes.status !== 0) {
    throw new Error(`Not a valid Git checkout or missing HEAD: ${checkout}`);
  }
  const head = headRes.stdout;
  parts.push(head);

  const symRes = runGit(['symbolic-ref', '-q', 'HEAD'], checkout);
  if (symRes.stdout) parts.push(symRes.stdout);

  const statusRes = runGit(['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all'], checkout);
  if (statusRes.stdout) parts.push(statusRes.stdout);

  const diffRes = runGit(['diff', '--binary', '--no-ext-diff', 'HEAD'], checkout);
  if (diffRes.stdout) parts.push(diffRes.stdout);

  const untrackedRes = runGit(['-c', 'core.quotePath=false', 'ls-files', '-o', '--exclude-standard'], checkout);
  if (untrackedRes.stdout) {
    const hashRes = runGit(['hash-object', '--stdin-paths'], checkout, { input: `${untrackedRes.stdout}\n` });
    if (hashRes.stdout) parts.push(hashRes.stdout);
  }

  const combined = `${parts.join('\n')}\n`;
  const fpRes = runGit(['hash-object', '--stdin'], checkout, { input: combined });
  if (fpRes.status !== 0 || !fpRes.stdout) {
    throw new Error(`Failed to hash fingerprint for ${checkout}: ${fpRes.stderr}`);
  }

  return {
    checkout,
    head,
    dirty: Boolean(statusRes.stdout),
    statusLines: statusRes.stdout ? statusRes.stdout.split('\n').filter(Boolean) : [],
    fingerprint: fpRes.stdout,
  };
}

/** 派发只读角色前记录每个可触达 checkout 的指纹。 */
export function runGuardBefore({ stateFile, lane, label, checkouts = [], now = new Date() } = {}) {
  if (!checkouts.length) throw new UsageError('At least one --checkout <path> is required');
  assertCleanToken('--label', label);
  const records = [];
  for (const rawCheckout of checkouts) {
    const snap = computeCheckoutFingerprint(rawCheckout);
    const logged = appendRunLog({
      stateFile,
      lane,
      event: 'guard-before',
      kv: {
        label,
        checkout: snap.checkout,
        head: snap.head,
        dirty: snap.dirty ? 'yes' : 'no',
        fp: snap.fingerprint,
      },
      now,
    });
    records.push({ ...snap, line: logged.line });
  }
  return { ok: true, lane, label, records };
}

/** 只读角色交付后比对指纹；任何漂移均记录 fail、不擅自回滚，并抛出 GuardFailureError（退出码 3）。 */
export function runGuardAfter({ stateFile, lane, label, checkouts = [], now = new Date() } = {}) {
  if (!stateFile) throw new UsageError('--state is required');
  const resolved = path.resolve(stateFile);
  if (!fs.existsSync(resolved)) throw new Error(`STATE.md not found: ${resolved}`);
  assertCleanToken('--label', label);

  const parsed = parseRunState(fs.readFileSync(resolved, 'utf8'));
  const beforeEntries = parsed.guards.filter(
    (g) => g.event === 'guard-before' && g.lane === lane && g.kv.label === label,
  );
  if (beforeEntries.length === 0) {
    throw new Error(`No guard-before record found for lane="${lane}" label="${label}" in ${resolved}`);
  }

  // 每个 checkout 取最新一条 guard-before
  const latestBeforeByCheckout = new Map();
  for (const entry of beforeEntries) {
    if (entry.kv.checkout) latestBeforeByCheckout.set(canonicalPath(entry.kv.checkout), entry);
  }
  const targetCheckouts =
    checkouts.length > 0 ? checkouts.map((c) => canonicalPath(c)) : [...latestBeforeByCheckout.keys()];

  const results = [];
  let allPassed = true;
  for (const checkout of targetCheckouts) {
    const before = latestBeforeByCheckout.get(checkout);
    if (!before) {
      throw new Error(`No guard-before record for checkout ${checkout} (lane="${lane}", label="${label}")`);
    }
    const after = computeCheckoutFingerprint(checkout);
    const passed = after.fingerprint === before.kv.fp;
    let changes = [];
    if (!passed) {
      allPassed = false;
      const statusLines = after.statusLines;
      const logRes =
        before.kv.head && before.kv.head !== after.head
          ? runGit(['log', '--oneline', `${before.kv.head}..HEAD`], checkout)
          : { status: 0, stdout: '' };
      const commits = logRes.status === 0 && logRes.stdout ? logRes.stdout.split('\n').filter(Boolean) : [];
      changes = [
        ...statusLines.map((s) => `status:${s}`),
        ...commits.map((c) => `commit:${c}`),
      ];
      if (before.kv.dirty === 'yes') {
        changes.unshift('checkout was already dirty before dispatch');
      }
    }
    const note = passed
      ? 'verified clean'
      : `read-only violation (${changes.join('; ') || 'fingerprint changed'})`.replace(/\|/g, '/');

    const logged = appendRunLog({
      stateFile: resolved,
      lane,
      event: 'guard-after',
      kv: {
        label,
        checkout,
        head: after.head,
        fp: after.fingerprint,
        result: passed ? 'pass' : 'fail',
      },
      note,
      now,
    });

    results.push({
      checkout,
      passed,
      beforeFp: before.kv.fp,
      afterFp: after.fingerprint,
      beforeHead: before.kv.head,
      afterHead: after.head,
      wasDirtyBefore: before.kv.dirty === 'yes',
      changes,
      line: logged.line,
    });
  }

  const summary = { ok: allPassed, lane, label, results };
  if (!allPassed) {
    throw new GuardFailureError(
      `Read-only guard FAILED for lane="${lane}" label="${label}". Delivery rejected; nothing reverted.`,
      summary,
    );
  }
  return summary;
}

/** 定位并读取运行台账状态，默认选取最近更新且有未完成泳道的 run。 */
export function readRunStatus({ stateFile = null, runId = null, cwd = process.cwd(), env = process.env } = {}) {
  let targetFile = stateFile ? path.resolve(stateFile) : null;
  let availableRuns = [];

  if (!targetFile) {
    const ctx = resolveRepoRunContext({ cwd, env });
    if (runId) {
      if (!RUN_ID_PATTERN.test(runId)) throw new UsageError(`Invalid --run-id "${runId}"`);
      targetFile = path.join(ctx.runsDir, runId, 'STATE.md');
    } else if (fs.existsSync(ctx.runsDir)) {
      const dirs = fs.readdirSync(ctx.runsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      availableRuns = dirs
        .map((d) => {
          const file = path.join(ctx.runsDir, d.name, 'STATE.md');
          if (!fs.existsSync(file)) return null;
          const stat = fs.statSync(file);
          const parsed = parseRunState(fs.readFileSync(file, 'utf8'));
          return {
            runId: d.name,
            stateFile: file,
            mtimeMs: stat.mtimeMs,
            unfinishedCount: parsed.unfinishedLanes.length,
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      const picked = availableRuns.find((r) => r.unfinishedCount > 0) || availableRuns[0];
      targetFile = picked?.stateFile || null;
    }
  }

  if (!targetFile || !fs.existsSync(targetFile)) {
    return {
      ok: true,
      found: false,
      stateFile: targetFile,
      lanes: [],
      unfinishedLanes: [],
      trippedLanes: [],
      availableRuns,
    };
  }

  const parsed = parseRunState(fs.readFileSync(targetFile, 'utf8'));
  return {
    ok: true,
    found: true,
    stateFile: targetFile,
    lanes: parsed.lanes,
    unfinishedLanes: parsed.unfinishedLanes,
    trippedLanes: parsed.trippedLanes,
    entryCount: parsed.entries.length,
    availableRuns,
  };
}

export function parseRunStateArgs(argv) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    return { help: true };
  }
  const args = {
    command,
    runId: null,
    tier: 'full',
    baseBranch: 'main',
    cwd: process.cwd(),
    stateFile: null,
    lane: null,
    event: null,
    status: null,
    round: null,
    handoffs: null,
    kv: {},
    note: '',
    maxRounds: 3,
    maxHandoffs: 4,
    force: false,
    label: null,
    checkouts: [],
    files: [],
    lines: null,
    lanes: 1,
    flags: [],
    json: false,
    help: false,
  };

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${token} is missing a value`);
      return v;
    };
    if (token === '--help' || token === '-h') args.help = true;
    else if (token === '--json') args.json = true;
    else if (token === '--force') args.force = true;
    else if (token === '--run-id') args.runId = next();
    else if (token === '--tier') args.tier = next();
    else if (token === '--base') args.baseBranch = next();
    else if (token === '--cwd') args.cwd = next();
    else if (token === '--state') args.stateFile = next();
    else if (token === '--lane') args.lane = next();
    else if (token === '--event') args.event = next();
    else if (token === '--status') args.status = next();
    else if (token === '--round') args.round = Number(next());
    else if (token === '--handoffs') args.handoffs = Number(next());
    else if (token === '--max-rounds') args.maxRounds = Number(next());
    else if (token === '--max-handoffs') args.maxHandoffs = Number(next());
    else if (token === '--note') args.note = next();
    else if (token === '--label') args.label = next();
    else if (token === '--checkout') args.checkouts.push(next());
    else if (token === '--file') args.files.push(next());
    else if (token === '--lines') args.lines = Number(next());
    else if (token === '--lanes') args.lanes = Number(next());
    else if (token === '--flag') args.flags.push(next());
    else if (token === '--kv') {
      const raw = next();
      const eq = raw.indexOf('=');
      if (eq <= 0 || eq === raw.length - 1) throw new UsageError(`--kv expects key=value, got: ${raw}`);
      args.kv[raw.slice(0, eq)] = raw.slice(eq + 1);
    } else {
      throw new UsageError(`Unknown argument: ${token}`);
    }
  }
  return args;
}

export function runStateCli(argv = process.argv.slice(2), env = process.env) {
  const args = parseRunStateArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return { ok: true, help: true };
  }

  let result;
  if (args.command === 'init') {
    result = initRunState({
      runId: args.runId,
      tier: args.tier,
      baseBranch: args.baseBranch,
      cwd: args.cwd,
      env,
    });
  } else if (args.command === 'append') {
    result = appendRunLog({
      stateFile: args.stateFile,
      lane: args.lane,
      event: args.event,
      status: args.status,
      round: args.round,
      handoffs: args.handoffs,
      kv: args.kv,
      note: args.note,
      maxRounds: args.maxRounds,
      maxHandoffs: args.maxHandoffs,
      force: args.force,
    });
  } else if (args.command === 'status') {
    result = readRunStatus({
      stateFile: args.stateFile,
      runId: args.runId,
      cwd: args.cwd,
      env,
    });
  } else if (args.command === 'guard-before') {
    result = runGuardBefore({
      stateFile: args.stateFile,
      lane: args.lane,
      label: args.label,
      checkouts: args.checkouts,
    });
  } else if (args.command === 'guard-after') {
    try {
      result = runGuardAfter({
        stateFile: args.stateFile,
        lane: args.lane,
        label: args.label,
        checkouts: args.checkouts,
      });
    } catch (error) {
      if (error instanceof GuardFailureError) {
        if (args.json) console.log(JSON.stringify(error.details, null, 2));
        else console.error(error.message);
        throw error;
      }
      throw error;
    }
  } else if (args.command === 'classify-tier') {
    result = classifyTier({
      files: args.files,
      lines: args.lines,
      lanes: args.lanes,
      flags: args.flags,
    });
  } else {
    throw new UsageError(`Unknown subcommand: ${args.command}`);
  }

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (args.command === 'init') {
    console.log(`Initialized run state: ${result.stateFile} (tier=${result.tier})`);
  } else if (args.command === 'append') {
    console.log(result.line);
  } else if (args.command === 'status') {
    if (!result.found) {
      console.log('No STATE.md found.');
    } else {
      console.log(`STATE.md: ${result.stateFile}`);
      if (result.unfinishedLanes.length === 0) {
        console.log('Unfinished lanes: none');
      } else {
        for (const l of result.unfinishedLanes) {
          console.log(`${l.lane} | status=${l.status} round=${l.round} handoffs=${l.handoffs}${l.head ? ` head=${l.head}` : ''}`);
        }
      }
    }
  } else if (args.command === 'guard-before' || args.command === 'guard-after') {
    for (const r of result.records || result.results) {
      console.log(r.line);
    }
  } else if (args.command === 'classify-tier') {
    console.log(`tier=${result.tier} requiresSpec=${result.requiresSpec} requiresIndependentReview=${result.requiresIndependentReview}${result.triggers.length ? ` triggers=${result.triggers.join(',')}` : ''}`);
  }
  return result;
}

if (isMainModule(import.meta.url)) {
  try {
    runStateCli();
  } catch (error) {
    if (!(error instanceof GuardFailureError)) {
      console.error(error instanceof Error ? error.message : String(error));
    }
    if (error instanceof UsageError) process.exitCode = 2;
    else if (error instanceof GuardFailureError) process.exitCode = 3;
    else if (error instanceof CircuitBreakerError) process.exitCode = 4;
    else process.exitCode = 1;
  }
}
