import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SKILL_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_TEAM_CONFIG_PATH = path.join(SKILL_ROOT, 'config', 'team.default.json');
export const TEMPLATES_DIR = path.join(SKILL_ROOT, 'templates');
export const SKILL_ROLES_MD_PATH = path.join(SKILL_ROOT, 'references', 'roles.md');

/**
 * Walk upward from cwd to locate project root (.multi-agent-workflow or .git).
 * Falls back to resolved cwd when outside a git repo.
 */
export function findProjectRoot(cwd = process.cwd()) {
  const start = path.resolve(cwd);
  let current = start;

  while (true) {
    if (
      fs.existsSync(path.join(current, '.multi-agent-workflow')) ||
      fs.existsSync(path.join(current, '.git'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return start;
    }
    current = parent;
  }
}

export function getGlobalConfigDir(env = process.env) {
  if (env.MULTI_AGENT_WORKFLOW_HOME && env.MULTI_AGENT_WORKFLOW_HOME.trim()) {
    return path.resolve(env.MULTI_AGENT_WORKFLOW_HOME.trim());
  }
  return path.join(os.homedir(), '.config', 'multi-agent-workflow');
}

export function isSubPath(parentDir, childPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolveConfigPaths({ cwd = process.cwd(), scope = 'project', env = process.env } = {}) {
  const projectRoot = findProjectRoot(cwd);
  const projectDir = path.join(projectRoot, '.multi-agent-workflow');
  const globalDir = getGlobalConfigDir(env);
  const normalizedScope = scope === 'global' ? 'global' : 'project';
  const activeDir = normalizedScope === 'global' ? globalDir : projectDir;

  return {
    scope: normalizedScope,
    projectRoot,
    projectDir,
    globalDir,
    activeDir,
    teamFile: path.join(activeDir, 'team.json'),
    snapshotFile: path.join(activeDir, 'capabilities.snapshot.json'),
    rolesMdFile: path.join(activeDir, 'roles.md'),
    contractsDir: path.join(activeDir, 'contracts'),
    projectTeamFile: path.join(projectDir, 'team.json'),
    globalTeamFile: path.join(globalDir, 'team.json'),
    projectSnapshotFile: path.join(projectDir, 'capabilities.snapshot.json'),
    globalSnapshotFile: path.join(globalDir, 'capabilities.snapshot.json'),
    skillRoot: SKILL_ROOT,
    skillRolesMdFile: SKILL_ROLES_MD_PATH,
    defaultTeamFile: DEFAULT_TEAM_CONFIG_PATH,
    templatesDir: TEMPLATES_DIR,
    isSkillInsideProject: isSubPath(projectRoot, SKILL_ROOT),
  };
}

/**
 * Discover active team.json in priority order:
 * 1. Project (<projectRoot>/.multi-agent-workflow/team.json)
 * 2. Global (~/.config/multi-agent-workflow/team.json or $MULTI_AGENT_WORKFLOW_HOME/team.json)
 * 3. Skill default (<skillRoot>/config/team.default.json)
 */
export function discoverTeamConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const paths = resolveConfigPaths({ cwd, env });
  if (fs.existsSync(paths.projectTeamFile)) {
    return { scope: 'project', path: paths.projectTeamFile, paths };
  }
  if (fs.existsSync(paths.globalTeamFile)) {
    return { scope: 'global', path: paths.globalTeamFile, paths };
  }
  return { scope: 'default', path: paths.defaultTeamFile, paths };
}

export function discoverCapabilitiesSnapshots({ cwd = process.cwd(), env = process.env } = {}) {
  const paths = resolveConfigPaths({ cwd, env });
  const candidates = [paths.projectSnapshotFile, paths.globalSnapshotFile];
  return candidates.filter((filePath, idx) => candidates.indexOf(filePath) === idx && fs.existsSync(filePath));
}
