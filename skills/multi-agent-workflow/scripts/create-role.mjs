#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import {
  formatTarget,
  loadCapabilities,
  saveCapabilitiesSnapshot,
} from './lib/capabilities.mjs';
import { resolveConfigPaths } from './lib/paths.mjs';
import {
  isStandaloneConfig,
  loadBaseLayer,
  loadEffectiveTeamConfig,
  mergeTeamLayers,
  normalizeOverlay,
} from './lib/config.mjs';
import {
  loadDefaultTeamConfig,
  loadTeamConfigFile,
  normalizeRole,
  saveTeamConfigFile,
  scaffoldRoleContract,
  validateRole,
  validateTeamConfig,
} from './lib/schema.mjs';
import { syncRolesDocs } from './init.mjs';

export function parseCreateRoleArgs(argv) {
  const args = {
    scope: null,
    cwd: process.cwd(),
    capabilitiesFile: null,
    list: false,
    deleteId: null,
    force: false,
    applyFile: null,
    update: false,
    scaffoldContract: false,
    syncSkillRoles: true,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--scope') {
      args.scope = argv[++i] || 'project';
    } else if (token === '--cwd') {
      args.cwd = argv[++i] || process.cwd();
    } else if (token === '--capabilities') {
      args.capabilitiesFile = argv[++i] || null;
    } else if (token === '--list') {
      args.list = true;
    } else if (token === '--delete' || token === '--remove') {
      args.deleteId = argv[++i] || null;
    } else if (token === '--force') {
      args.force = true;
    } else if (token === '--apply') {
      args.applyFile = argv[++i] || null;
    } else if (token === '--update') {
      args.update = true;
    } else if (token === '--scaffold-contract') {
      args.scaffoldContract = true;
    } else if (token === '--no-sync-skill-roles') {
      args.syncSkillRoles = false;
    } else if (token === '--json') {
      args.json = true;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  return args;
}

function printHelp() {
  console.log(`multi-agent-workflow create-role  Add, update, list or delete custom team roles

Usage:
  node <skill-dir>/scripts/create-role.mjs <action> [options]

Actions:
  --list                                    List all roles in the effective (merged) team and where each comes from
  --apply <file|-> [--update]               Add a role from a JSON file or stdin ("-"); --update replaces the role with the same ID
  --delete <roleId> [--force]               Delete the given role (coordinator is protected by default)

Project scope:
  The project team.json is an overlay on the global config (or the built-in default when there is no
  global config). New roles are appended to it; --update on an inherited role stores a project override;
  --delete on an inherited role adds it to excludeRoles. Global roles are never copied into the project.

Options:
  --scaffold-contract                       With --apply, generate a dedicated contract template in .multi-agent-workflow/contracts/
  --scope <project|global>                  Config scope (default project)
  --cwd <dir>                               Target project directory
  --capabilities <file>                     Read T3 capabilities from the given JSON file
  --no-sync-skill-roles                     Do not sync references/roles.md in the skill directory
  --json                                    Print results as JSON
  -h, --help                                Show help
`);
}

function loadOrBootstrapConfig(paths) {
  if (fs.existsSync(paths.teamFile)) {
    return { config: loadTeamConfigFile(paths.teamFile), createdFromDefault: false };
  }
  return { config: loadDefaultTeamConfig(), createdFromDefault: true };
}

/**
 * 读取项目配置的写入目标。
 * 返回 mode：standalone 表示项目文件是独立完整配置；overlay 表示叠加层（文件不存在时为空叠加层）。
 */
function loadProjectTarget(paths) {
  if (fs.existsSync(paths.teamFile)) {
    const raw = loadTeamConfigFile(paths.teamFile);
    if (isStandaloneConfig(raw)) {
      return { mode: 'standalone', config: raw };
    }
    return { mode: 'overlay', overlay: normalizeOverlay(raw), base: loadBaseLayer(paths) };
  }
  return { mode: 'overlay', overlay: normalizeOverlay({}), base: loadBaseLayer(paths) };
}

function overlayLayers(base, paths) {
  return [
    { scope: base.scope, path: base.path },
    { scope: 'project', path: paths.teamFile },
  ];
}

/**
 * 在项目叠加层中新增或覆盖角色。先在合并后的完整配置上校验，再只把这个角色写回叠加层。
 */
export function upsertRoleInOverlay(overlay, base, rawRole, { update = false, capabilities = null } = {}) {
  const merged = mergeTeamLayers(base.config, overlay, base.scope);
  const existsIn = merged.roleSources[String(rawRole?.id || '').trim()] || null;
  if (existsIn && !update) {
    const hint =
      existsIn === 'project'
        ? 'Pass --update to overwrite it.'
        : `It is inherited from the ${existsIn} config; pass --update to override it in this project only.`;
    throw new Error(`Role "${rawRole.id}" already exists. ${hint}`);
  }

  // 复用完整配置的校验逻辑，拿到规整后的角色和需要补启用的 Provider
  const upsert = upsertRoleInConfig(merged.config, rawRole, { update, capabilities });
  const role = upsert.role;

  const roles = [...overlay.roles];
  const idx = roles.findIndex((r) => r.id === role.id);
  if (idx >= 0) roles[idx] = role;
  else roles.push(role);

  const mergedEnabled = new Set(merged.config.providers.enabled);
  const addedProviders = upsert.config.providers.enabled.filter((p) => !mergedEnabled.has(p));
  const next = { ...overlay, roles };
  if (addedProviders.length > 0) {
    next.providers = {
      ...(overlay.providers || {}),
      enabled: [...new Set([...(overlay.providers?.enabled || []), ...addedProviders])],
    };
  }
  const nextOverlay = normalizeOverlay(next);
  const nextMerged = mergeTeamLayers(base.config, nextOverlay, base.scope);

  return {
    overlay: nextOverlay,
    effective: upsert.config,
    roleSources: nextMerged.roleSources,
    role,
    action: !existsIn ? 'created' : existsIn === 'project' ? 'updated' : 'overridden',
    warnings: upsert.warnings,
  };
}

/**
 * 从项目叠加层删除角色：项目自己的角色直接移除；继承来的角色加入 excludeRoles，只在本项目隐藏。
 */
export function deleteRoleFromOverlay(overlay, base, roleId, { coordinatorId = 'coordinator', force = false } = {}) {
  const merged = mergeTeamLayers(base.config, overlay, base.scope);
  const source = merged.roleSources[roleId];
  if (!source) {
    throw new Error(`Role "${roleId}" not found in the effective project config.`);
  }
  if (roleId === coordinatorId && !force) {
    throw new Error(`Refusing to delete coordinator role "${coordinatorId}" without --force.`);
  }

  const next = { ...overlay, roles: overlay.roles.filter((r) => r.id !== roleId) };
  let action;
  if (source === 'project') {
    action = 'deleted';
  } else if (source === 'project-override') {
    // 只移除项目覆盖，继承版本会重新生效
    action = 'override-removed';
  } else {
    next.excludeRoles = [...(overlay.excludeRoles || []), roleId];
    action = 'excluded';
  }
  const nextOverlay = normalizeOverlay(next);
  const nextMerged = mergeTeamLayers(base.config, nextOverlay, base.scope);
  const validation = validateTeamConfig(nextMerged.config);
  if (!validation.valid) {
    throw new Error(
      `Effective config would be invalid after deleting "${roleId}":\n${validation.errors
        .map((e) => `  - ${e}`)
        .join('\n')}`,
    );
  }
  return { overlay: nextOverlay, effective: validation.normalized, roleSources: nextMerged.roleSources, action };
}

function readJsonInput(filePathOrDash) {
  const raw =
    filePathOrDash === '-'
      ? fs.readFileSync(0, 'utf8')
      : fs.readFileSync(path.resolve(filePathOrDash), 'utf8');
  return JSON.parse(raw);
}

export function upsertRoleInConfig(config, rawRole, { update = false, capabilities = null } = {}) {
  const normalizedRole = normalizeRole(rawRole);
  const existingIdx = config.roles.findIndex((r) => r.id === normalizedRole.id);
  if (existingIdx >= 0 && !update) {
    throw new Error(
      `Role "${normalizedRole.id}" already exists. Pass --update to overwrite it.`,
    );
  }

  const nextRoles = [...config.roles];
  if (existingIdx >= 0) {
    nextRoles[existingIdx] = normalizedRole;
  } else {
    nextRoles.push(normalizedRole);
  }

  const allRoleIds = new Set(nextRoles.map((r) => r.id));
  const roleValidation = validateRole(normalizedRole, { capabilities, allRoleIds });
  if (!roleValidation.valid) {
    throw new Error(
      `Role config validation failed:\n${roleValidation.errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }

  // Ensure any enabled provider referenced by the new role is accounted for
  const enabledProviders = new Set(config.providers?.enabled || []);
  const disabledProviders = new Set(config.providers?.disabled || []);
  for (const target of [...normalizedRole.targets, ...normalizedRole.fallbacks]) {
    if (disabledProviders.has(target.providerInstanceId)) {
      throw new Error(
        `Role "${normalizedRole.id}" uses disabled provider "${target.providerInstanceId}". Enable it via init.mjs first.`,
      );
    }
    enabledProviders.add(target.providerInstanceId);
  }

  const nextConfig = {
    ...config,
    providers: {
      enabled: [...enabledProviders],
      disabled: [...disabledProviders],
    },
    roles: nextRoles,
  };

  const teamValidation = validateTeamConfig(nextConfig, { capabilities });
  if (!teamValidation.valid) {
    throw new Error(
      `Updated team config validation failed:\n${teamValidation.errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }

  return {
    config: teamValidation.normalized,
    role: normalizedRole,
    action: existingIdx >= 0 ? 'updated' : 'created',
    warnings: teamValidation.warnings,
  };
}

export async function runCreateRole(argv = process.argv.slice(2), env = process.env) {
  const args = parseCreateRoleArgs(argv);
  if (args.help) {
    printHelp();
    return { ok: true, help: true };
  }

  if (args.list) {
    const effective = loadEffectiveTeamConfig({ cwd: args.cwd, env });
    const { config } = effective;
    const result = {
      ok: true,
      scope: effective.scope,
      configPath: effective.path,
      layers: effective.layers,
      roles: config.roles.map((r) => ({ ...r, source: effective.roleSources[r.id] || null })),
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Active config (${effective.scope}): ${effective.path}`);
      if (effective.layers.length > 1) {
        console.log(`Merged layers: ${effective.layers.map((l) => `${l.scope} ${l.path}`).join(' + ')}`);
      }
      for (const role of config.roles) {
        console.log(
          `  - ${role.id} (${role.name}) <${effective.roleSources[role.id]}> [${role.kind} | ${role.delegateRole} | ${role.isolation}]: ${role.targets
            .map((t) => formatTarget(t))
            .join(' | ')}`,
        );
      }
    }
    return result;
  }

  const scope = args.scope || 'project';
  const paths = resolveConfigPaths({ cwd: args.cwd, scope, env });

  // 项目作用域且不是独立文件时，增删改只作用于叠加层
  const projectTarget = paths.scope === 'project' ? loadProjectTarget(paths) : null;
  const useOverlay = projectTarget?.mode === 'overlay';

  if (args.deleteId && useOverlay) {
    const { overlay, base } = projectTarget;
    if (!fs.existsSync(paths.teamFile)) {
      throw new Error(
        `No project config at ${paths.teamFile}. To change a global role use --scope global; to hide it in this project, create a project overlay first.`,
      );
    }
    const coordinatorId = mergeTeamLayers(base.config, overlay, base.scope).config.defaults?.coordinatorRoleId || 'coordinator';
    const removal = deleteRoleFromOverlay(overlay, base, args.deleteId, { coordinatorId, force: args.force });
    saveTeamConfigFile(paths.teamFile, removal.overlay);
    const syncedFiles = syncRolesDocs(removal.effective, paths, {
      syncSkillRoles: args.syncSkillRoles,
      layers: overlayLayers(base, paths),
      roleSources: removal.roleSources,
    });
    const result = {
      ok: true,
      action: removal.action,
      roleId: args.deleteId,
      teamFile: paths.teamFile,
      syncedFiles,
    };
    const actionText = {
      deleted: 'Deleted project role',
      'override-removed': `Removed project override; inherited ${base.scope} role is active again for`,
      excluded: `Excluded inherited ${base.scope} role in this project:`,
    }[removal.action];
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`${actionText} "${args.deleteId}". Synced docs: ${syncedFiles.join(', ')}`);
    }
    return result;
  }

  if (args.deleteId) {
    if (!fs.existsSync(paths.teamFile)) {
      throw new Error(`Team config not found at ${paths.teamFile}. Run init.mjs first.`);
    }
    const config = loadTeamConfigFile(paths.teamFile);
    const coordinatorId = config.defaults?.coordinatorRoleId || 'coordinator';
    if (args.deleteId === coordinatorId && !args.force) {
      throw new Error(
        `Refusing to delete coordinator role "${coordinatorId}" without --force.`,
      );
    }
    const idx = config.roles.findIndex((r) => r.id === args.deleteId);
    if (idx < 0) {
      throw new Error(`Role "${args.deleteId}" not found in ${paths.teamFile}.`);
    }
    const [removed] = config.roles.splice(idx, 1);
    const saved = saveTeamConfigFile(paths.teamFile, config);
    const syncedFiles = syncRolesDocs(saved, paths, { syncSkillRoles: args.syncSkillRoles });
    const result = {
      ok: true,
      action: 'deleted',
      roleId: removed.id,
      teamFile: paths.teamFile,
      syncedFiles,
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Deleted role "${removed.id}" and synced docs: ${syncedFiles.join(', ')}`);
    }
    return result;
  }

  if (args.applyFile && useOverlay) {
    const { overlay, base } = projectTarget;
    const capResult = loadCapabilities({
      capabilitiesFile: args.capabilitiesFile,
      cwd: args.cwd,
      env,
    });
    if (capResult.source === 't3-live' && capResult.capabilities) {
      saveCapabilitiesSnapshot(capResult.capabilities, paths.snapshotFile);
    }

    const rawRole = readJsonInput(args.applyFile);
    if (args.scaffoldContract && rawRole && rawRole.contractTemplate === undefined && rawRole.id) {
      rawRole.contractTemplate = `contracts/contract-${rawRole.id}.md`;
    }

    const upsert = upsertRoleInOverlay(overlay, base, rawRole, {
      update: args.update,
      capabilities: capResult.capabilities,
    });
    saveTeamConfigFile(paths.teamFile, upsert.overlay);

    let scaffolded = null;
    if (args.scaffoldContract) {
      scaffolded = scaffoldRoleContract(upsert.role, {
        templatesDir: paths.templatesDir,
        outputDir: paths.contractsDir,
      });
    }
    const syncedFiles = syncRolesDocs(upsert.effective, paths, {
      syncSkillRoles: args.syncSkillRoles,
      layers: overlayLayers(base, paths),
      roleSources: upsert.roleSources,
    });

    const result = {
      ok: true,
      action: upsert.action,
      role: upsert.role,
      teamFile: paths.teamFile,
      baseConfig: { scope: base.scope, path: base.path },
      projectRoles: upsert.overlay.roles.map((r) => r.id),
      contractFile: scaffolded?.targetPath || null,
      syncedFiles,
      warnings: upsert.warnings,
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Role "${upsert.role.id}" (${upsert.role.name}) ${upsert.action} -> ${paths.teamFile} (project overlay on ${base.scope} ${base.path})`,
      );
      console.log(`Project overlay roles: ${result.projectRoles.join(', ')}`);
      if (scaffolded) {
        console.log(`Generated dedicated contract template: ${scaffolded.targetPath}`);
      }
      console.log(`Synced role docs: ${syncedFiles.join(', ')}`);
      if (upsert.warnings.length > 0) {
        console.log('Notes:');
        upsert.warnings.forEach((w) => console.log(`  - ${w}`));
      }
    }
    return result;
  }

  if (args.applyFile) {
    const { config } = loadOrBootstrapConfig(paths);
    const capResult = loadCapabilities({
      capabilitiesFile: args.capabilitiesFile,
      cwd: args.cwd,
      env,
    });
    if (capResult.source === 't3-live' && capResult.capabilities) {
      saveCapabilitiesSnapshot(capResult.capabilities, paths.snapshotFile);
    }

    const rawRole = readJsonInput(args.applyFile);
    // 生成专属契约且 JSON 未指定模板时，让角色指向生成的契约文件
    if (args.scaffoldContract && rawRole && rawRole.contractTemplate === undefined && rawRole.id) {
      rawRole.contractTemplate = `contracts/contract-${rawRole.id}.md`;
    }

    const upsert = upsertRoleInConfig(config, rawRole, {
      update: args.update,
      capabilities: capResult.capabilities,
    });
    const saved = saveTeamConfigFile(paths.teamFile, upsert.config);

    let scaffolded = null;
    if (args.scaffoldContract) {
      scaffolded = scaffoldRoleContract(upsert.role, {
        templatesDir: paths.templatesDir,
        outputDir: paths.contractsDir,
      });
    }
    const syncedFiles = syncRolesDocs(saved, paths, { syncSkillRoles: args.syncSkillRoles });

    const result = {
      ok: true,
      action: upsert.action,
      role: upsert.role,
      teamFile: paths.teamFile,
      contractFile: scaffolded?.targetPath || null,
      syncedFiles,
      warnings: upsert.warnings,
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Role "${upsert.role.id}" (${upsert.role.name}) ${
          upsert.action === 'updated' ? 'updated' : 'created'
        } -> ${paths.teamFile}`,
      );
      if (scaffolded) {
        console.log(`Generated dedicated contract template: ${scaffolded.targetPath}`);
      }
      console.log(`Synced role docs: ${syncedFiles.join(', ')}`);
      if (upsert.warnings.length > 0) {
        console.log('Notes:');
        upsert.warnings.forEach((w) => console.log(`  - ${w}`));
      }
    }
    return result;
  }

  printHelp();
  throw new Error('Missing action: specify --list, --apply or --delete.');
}

const isDirectExecution = isMainModule(import.meta.url);

if (isDirectExecution) {
  runCreateRole().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
