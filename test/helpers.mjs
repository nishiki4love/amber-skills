// 测试公共工具：临时目录、隔离的 git 环境、静默输出。
// 所有测试只在系统临时目录里建仓库，不读写用户的全局配置和 ~/.t3。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..');
export const SKILL_DIR = path.join(REPO_ROOT, 'skills', 'multi-agent-workflow');
export const SCRIPTS_DIR = path.join(SKILL_DIR, 'scripts');

// 屏蔽用户和系统级 git 配置（签名、钩子、默认分支等），保证测试结果可复现。
// 被测脚本通过 spawnSync 继承 process.env，所以这里设置一次即可覆盖全部 git 调用。
const gitConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maw-gitcfg-'));
const emptyGitConfig = path.join(gitConfigDir, 'config');
fs.writeFileSync(emptyGitConfig, '');
process.on('exit', () => fs.rmSync(gitConfigDir, { recursive: true, force: true }));
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: emptyGitConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});

/** 创建临时目录并返回真实路径（macOS 上 /var 与 /private/var 需要归一）。 */
export function makeTempDir(prefix = 'maw-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** 运行 git，失败时直接抛错，方便定位测试准备阶段的问题。 */
export function git(cwd, ...args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}:\n${res.stderr}`);
  }
  return res.stdout.trim();
}

export function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** 新建一个只有 main 分支和一次初始提交的仓库。 */
export function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(path.join(dir, 'a.txt'), `${Array.from({ length: 50 }, (_, i) => i + 1).join('\n')}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

/** 在当前分支追加文件内容并提交。 */
export function commitFile(repo, file, content, message = `edit ${file}`) {
  const full = path.join(repo, file);
  const prev = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
  write(full, prev + content);
  git(repo, 'add', file);
  git(repo, 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** 把 a.txt 的第 line 行替换成 text 并提交，用于制造同一行上的冲突。 */
export function replaceLine(repo, line, text, message) {
  const full = path.join(repo, 'a.txt');
  const lines = fs.readFileSync(full, 'utf8').split('\n');
  lines[line - 1] = text;
  fs.writeFileSync(full, lines.join('\n'));
  git(repo, 'commit', '-qam', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** 执行 fn 期间吞掉 console.log，并在结束后恢复 process.exitCode。 */
export async function quiet(fn) {
  const original = console.log;
  const exitCode = process.exitCode;
  const lines = [];
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const result = await fn();
    return { result, lines, exitCode: process.exitCode };
  } finally {
    console.log = original;
    process.exitCode = exitCode;
  }
}
