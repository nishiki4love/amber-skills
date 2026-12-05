import fs from 'node:fs';
import { resolveConfigPaths } from './paths.mjs';
import { loadDefaultTeamConfig, loadTeamConfigFile, normalizeRole } from './schema.mjs';

/**
 * 配置分层规则：
 * - 基础层：全局 team.json 存在时用全局，否则用 Skill 内置默认配置。
 * - 项目层：项目 team.json 默认是叠加层，只保存本项目新增、覆盖或排除的内容，运行时与基础层合并。
 * - 项目 team.json 写明 "inherit": false 时视为独立完整配置，不再读取基础层。
 */

/** 项目文件是否声明为独立完整配置 */
export function isStandaloneConfig(raw) {
  return Boolean(raw) && raw.inherit === false;
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];
}

/** 按键排序后序列化，用于判断两个角色或配置片段是否完全相同 */
export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function rolesEqual(a, b) {
  return stableStringify(normalizeRole(a)) === stableStringify(normalizeRole(b));
}

/** 读取基础层：全局配置优先，没有时退回内置默认配置 */
export function loadBaseLayer(paths) {
  if (fs.existsSync(paths.globalTeamFile)) {
    return { scope: 'global', path: paths.globalTeamFile, config: loadTeamConfigFile(paths.globalTeamFile) };
  }
  return { scope: 'default', path: paths.defaultTeamFile, config: loadDefaultTeamConfig() };
}

/**
 * 规整项目叠加层，只保留有内容的字段。
 * roles 为新增或覆盖的角色，excludeRoles 为本项目要隐藏的继承角色。
 */
export function normalizeOverlay(raw = {}) {
  const overlay = {
    schemaVersion: 1,
    roles: Array.isArray(raw.roles) ? raw.roles.map(normalizeRole) : [],
  };
  const overlayIds = new Set(overlay.roles.map((r) => r.id));

  if (raw.providers && typeof raw.providers === 'object') {
    const enabled = uniqueStrings(raw.providers.enabled);
    const disabled = uniqueStrings(raw.providers.disabled);
    if (enabled.length > 0 || disabled.length > 0) {
      overlay.providers = {};
      if (enabled.length > 0) overlay.providers.enabled = enabled;
      if (disabled.length > 0) overlay.providers.disabled = disabled;
    }
  }

  if (raw.defaults && typeof raw.defaults === 'object' && Object.keys(raw.defaults).length > 0) {
    overlay.defaults = { ...raw.defaults };
  }

  // 被覆盖的角色已在 roles 里，不需要再排除
  const exclude = uniqueStrings(raw.excludeRoles).filter((id) => !overlayIds.has(id));
  if (exclude.length > 0) {
    overlay.excludeRoles = exclude;
  }
  return overlay;
}

/**
 * 合并基础层与项目叠加层，返回完整配置和每个角色的来源。
 * 来源取值：global / default（继承）、project（项目新增）、project-override（项目覆盖同名角色）。
 */
export function mergeTeamLayers(base, overlay, baseScope = 'global') {
  const baseRoles = Array.isArray(base?.roles) ? base.roles : [];
  const overlayRoles = Array.isArray(overlay?.roles) ? overlay.roles : [];
  const overlayById = new Map(overlayRoles.map((r) => [r.id, r]));
  const baseIds = new Set(baseRoles.map((r) => r.id));
  const exclude = new Set(uniqueStrings(overlay?.excludeRoles));

  const roles = [];
  const roleSources = {};
  for (const role of baseRoles) {
    if (overlayById.has(role.id)) {
      roles.push(overlayById.get(role.id));
      roleSources[role.id] = 'project-override';
    } else if (!exclude.has(role.id)) {
      roles.push(role);
      roleSources[role.id] = baseScope;
    }
  }
  for (const role of overlayRoles) {
    if (!baseIds.has(role.id)) {
      roles.push(role);
      roleSources[role.id] = 'project';
    }
  }

  // Provider：项目启用的会从基础层禁用列表中移除，项目禁用的会从启用列表中移除
  const overlayEnabled = uniqueStrings(overlay?.providers?.enabled);
  const overlayDisabled = uniqueStrings(overlay?.providers?.disabled);
  const enabled = uniqueStrings([...(base?.providers?.enabled || []), ...overlayEnabled]).filter(
    (p) => !overlayDisabled.includes(p),
  );
  const disabled = uniqueStrings([
    ...uniqueStrings(base?.providers?.disabled).filter((p) => !overlayEnabled.includes(p)),
    ...overlayDisabled,
  ]);

  return {
    config: {
      schemaVersion: 1,
      providers: { enabled, disabled },
      defaults: { ...(base?.defaults || {}), ...(overlay?.defaults || {}) },
      roles,
    },
    roleSources,
  };
}

/**
 * 读取当前生效的团队配置。
 * 返回 scope（最上层来源）、path（最上层文件）、layers（参与合并的文件）、config（合并结果）、roleSources。
 */
export function loadEffectiveTeamConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const paths = resolveConfigPaths({ cwd, env });
  const base = loadBaseLayer(paths);

  if (fs.existsSync(paths.projectTeamFile)) {
    const project = loadTeamConfigFile(paths.projectTeamFile);
    if (isStandaloneConfig(project)) {
      const roleSources = Object.fromEntries((project.roles || []).map((r) => [r.id, 'project']));
      return {
        scope: 'project',
        path: paths.projectTeamFile,
        standalone: true,
        layers: [{ scope: 'project', path: paths.projectTeamFile }],
        config: project,
        roleSources,
        paths,
      };
    }
    const merged = mergeTeamLayers(base.config, project, base.scope);
    return {
      scope: 'project',
      path: paths.projectTeamFile,
      standalone: false,
      layers: [
        { scope: base.scope, path: base.path },
        { scope: 'project', path: paths.projectTeamFile },
      ],
      config: merged.config,
      roleSources: merged.roleSources,
      paths,
    };
  }

  const roleSources = Object.fromEntries((base.config.roles || []).map((r) => [r.id, base.scope]));
  return {
    scope: base.scope,
    path: base.path,
    standalone: false,
    layers: [{ scope: base.scope, path: base.path }],
    config: base.config,
    roleSources,
    paths,
  };
}

/**
 * 找出项目叠加层中与基础层完全相同的内容，用于迁移旧版整份复制的项目配置。
 * 返回精简后的叠加层和被移除的条目。
 */
export function pruneInheritedOverlay(overlay, base) {
  const baseById = new Map((base?.roles || []).map((r) => [r.id, r]));
  const removedRoles = [];
  const keptRoles = [];
  for (const role of overlay.roles || []) {
    const baseRole = baseById.get(role.id);
    if (baseRole && rolesEqual(role, baseRole)) {
      removedRoles.push(role.id);
    } else {
      keptRoles.push(role);
    }
  }

  const removedFields = [];
  const next = { ...overlay, roles: keptRoles };

  if (overlay.providers) {
    const baseEnabled = new Set(uniqueStrings(base?.providers?.enabled));
    const baseDisabled = new Set(uniqueStrings(base?.providers?.disabled));
    const enabled = uniqueStrings(overlay.providers.enabled).filter((p) => !baseEnabled.has(p));
    const disabled = uniqueStrings(overlay.providers.disabled).filter((p) => !baseDisabled.has(p));
    const before = stableStringify(overlay.providers);
    next.providers = {
      ...(enabled.length > 0 ? { enabled } : {}),
      ...(disabled.length > 0 ? { disabled } : {}),
    };
    if (stableStringify(next.providers) !== before) removedFields.push('providers (same as base)');
    if (Object.keys(next.providers).length === 0) delete next.providers;
  }

  if (overlay.defaults) {
    const kept = {};
    for (const [key, value] of Object.entries(overlay.defaults)) {
      if (stableStringify(value) === stableStringify(base?.defaults?.[key])) {
        removedFields.push(`defaults.${key}`);
      } else {
        kept[key] = value;
      }
    }
    if (Object.keys(kept).length > 0) next.defaults = kept;
    else delete next.defaults;
  }

  return { overlay: normalizeOverlay(next), removedRoles, removedFields };
}
