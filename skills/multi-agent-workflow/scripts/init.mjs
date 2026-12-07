#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import {
  formatTarget,
  getRunnableProviders,
  loadCapabilities,
  normalizeCapabilities,
  saveCapabilitiesSnapshot,
} from './lib/capabilities.mjs';
import { resolveConfigPaths } from './lib/paths.mjs';
import {
  isStandaloneConfig,
  loadBaseLayer,
  loadEffectiveTeamConfig,
  mergeTeamLayers,
  normalizeOverlay,
  pruneInheritedOverlay,
} from './lib/config.mjs';
import {
  loadDefaultTeamConfig,
  loadTeamConfigFile,
  renderRolesMarkdown,
  saveTeamConfigFile,
  validateTeamConfig,
} from './lib/schema.mjs';

export function parseInitArgs(argv) {
  const args = {
    scope: null,
    cwd: process.cwd(),
    capabilitiesFile: null,
    saveCapabilitiesFile: null,
    inspect: false,
    fromDefault: false,
    applyFile: null,
    showRoles: false,
    syncRoles: false,
    syncSkillRoles: false,
    pruneInherited: false,
    write: false,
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
    } else if (token === '--save-capabilities') {
      args.saveCapabilitiesFile = argv[++i] || null;
      if (!args.saveCapabilitiesFile) throw new Error('--save-capabilities needs a file or "-" for stdin');
    } else if (token === '--export-capabilities') {
      // 旧参数：脚本不再自己探测 T3，改由 agent 调用 orchestrator_capabilities 后传入
      throw new Error(
        '--export-capabilities was removed. Call orchestrator_capabilities, then pipe its JSON result into: init.mjs --save-capabilities -',
      );
    } else if (token === '--inspect') {
      args.inspect = true;
    } else if (token === '--from-default') {
      args.fromDefault = true;
    } else if (token === '--apply') {
      args.applyFile = argv[++i] || null;
    } else if (token === '--show-roles') {
      args.showRoles = true;
    } else if (token === '--sync-roles') {
      args.syncRoles = true;
    } else if (token === '--sync-skill-roles') {
      throw new Error(
        '--sync-skill-roles was removed because static references/roles.md was pruned. Run init.mjs --show-roles to print the effective role catalog.',
      );
    } else if (token === '--prune-inherited') {
      args.pruneInherited = true;
    } else if (token === '--write') {
      args.write = true;
    } else if (token === '--no-sync-skill-roles') {
      // 旧参数：项目配置已不再同步 Skill 内置目录，保留解析以兼容旧调用
    } else if (token === '--json') {
      args.json = true;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  return args;
}

function printHelp() {
  console.log(`multi-agent-workflow init  Validate and write the team role config against a T3 capabilities snapshot

Usage:
  node <skill-dir>/scripts/init.mjs <action> [options]

Options:
  --scope <project|global>        Config scope (default project: .multi-agent-workflow/team.json)
                                  A project team.json is an overlay on the global config (or the built-in
                                  default when there is no global config). It only stores project-specific
                                  roles, overrides and excludeRoles. Set "inherit": false for a standalone file.
  --cwd <dir>                     Target project directory (default: current working directory)
  --capabilities <file>           Validate against the given capabilities JSON instead of the saved snapshot
  --save-capabilities <file|->    Save an orchestrator_capabilities result (file or stdin "-") as the
                                  capabilities snapshot of the chosen scope; validation reads it later
  --inspect                       Inspect the effective team.json and T3 capabilities
  --from-default                  Initialize team.json from the default three-role config
                                  (with --scope project it writes a standalone file, "inherit": false)
  --apply <file|->                Validate and write team.json from a JSON file or stdin ("-")
                                  (with --scope project the JSON is stored as an overlay unless "inherit": false)
  --show-roles                    Print the role catalog of the effective (merged) config as Markdown;
                                  writes no file. Use this for the catalog inside a project
  --sync-roles                    Regenerate roles.md next to the global team.json
                                  (project configs do not write roles.md)
  --prune-inherited [--write]     Project scope: list overlay entries identical to the base config
                                  (for example roles copied from global); --write removes them
  --json                          Print results as JSON
  -h, --help                      Show help
`);
}

function readJsonInput(filePathOrDash) {
  const raw =
    filePathOrDash === '-'
      ? fs.readFileSync(0, 'utf8')
      : fs.readFileSync(path.resolve(filePathOrDash), 'utf8');
  return JSON.parse(raw);
}

/**
 * 生成角色目录文件，只针对全局配置写 roles.md。
 * 项目配置（叠加层或独立文件）不落盘，角色目录由 --show-roles 从生效配置实时输出，避免副本过期。
 * 返回实际写入的文件列表，项目作用域返回空数组。
 */
export function syncRolesDocs(config, paths) {
  if (paths.scope !== 'global') return [];
  const markdown = renderRolesMarkdown(config, { scope: 'global', configPath: paths.teamFile });
  fs.mkdirSync(path.dirname(paths.rolesMdFile), { recursive: true });
  fs.writeFileSync(paths.rolesMdFile, markdown, 'utf8');
  return [paths.rolesMdFile];
}

/** 旧版本在项目目录生成的 roles.md 已不再更新，存在时返回其路径以便提示用户 */
export function findLegacyProjectRolesDoc(paths) {
  const legacy = path.join(paths.projectDir, 'roles.md');
  return fs.existsSync(legacy) ? legacy : null;
}

/** 写入配置后给人看的角色目录提示：列出同步的文件，项目作用域则指向 --show-roles */
export function formatRoleDocsNote(paths, syncedFiles) {
  const lines = [
    syncedFiles.length > 0
      ? `Synced role docs: ${syncedFiles.join(', ')}`
      : 'Role catalog: run init.mjs --show-roles to print the effective catalog (project configs do not write roles.md)',
  ];
  const legacy = paths.scope === 'project' ? findLegacyProjectRolesDoc(paths) : null;
  if (legacy) {
    lines.push(`Note: ${legacy} was written by an older version and is no longer updated; it can be deleted.`);
  }
  return lines.join('\n');
}

/** 用内置默认配置重新生成 Skill 自带的 references/roles.md，只在维护 Skill 时使用 */
export function syncSkillRolesDoc(paths) {
  const validation = validateTeamConfig(loadDefaultTeamConfig());
  if (!validation.valid) {
    throw new Error(`Built-in default config is invalid:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`);
  }
  const markdown = renderRolesMarkdown(validation.normalized, { builtin: true });
  fs.mkdirSync(path.dirname(paths.skillRolesMdFile), { recursive: true });
  fs.writeFileSync(paths.skillRolesMdFile, markdown, 'utf8');
  return paths.skillRolesMdFile;
}

export async function runInit(argv = process.argv.slice(2), env = process.env) {
  const args = parseInitArgs(argv);
  if (args.help) {
    printHelp();
    return { ok: true, help: true };
  }

  const scope = args.scope || 'project';
  const paths = resolveConfigPaths({ cwd: args.cwd, scope, env });

  if (args.saveCapabilitiesFile) {
    // 由 agent 调用 orchestrator_capabilities 后把结果传进来，脚本只负责规整与落盘
    const capabilities = normalizeCapabilities(readJsonInput(args.saveCapabilitiesFile));
    const savedPath = saveCapabilitiesSnapshot(capabilities, paths.snapshotFile);
    const runnable = getRunnableProviders(capabilities);
    const result = {
      ok: true,
      snapshotFile: savedPath,
      providerCount: capabilities.providers.length,
      runnableProviders: runnable.map((p) => ({
        providerInstanceId: p.providerInstanceId,
        displayName: p.displayName,
        models: p.models.map((m) => m.id),
        omittedModels: p.omittedModels,
      })),
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Saved T3 capabilities snapshot: ${savedPath}`);
      for (const p of result.runnableProviders) {
        console.log(
          `  - ${p.displayName} (${p.providerInstanceId}): ${p.models.join(', ')}${
            p.omittedModels > 0 ? ` (+${p.omittedModels} omitted)` : ''
          }`,
        );
      }
    }
    return result;
  }

  if (args.inspect) {
    const effective = loadEffectiveTeamConfig({ cwd: args.cwd, env });
    const { config } = effective;
    const capResult = loadCapabilities({
      capabilitiesFile: args.capabilitiesFile,
      cwd: args.cwd,
      env,
    });
    const validation = validateTeamConfig(config, { capabilities: capResult.capabilities });
    const summary = {
      ok: validation.valid,
      activeConfig: {
        scope: effective.scope,
        path: effective.path,
        standalone: effective.standalone,
        layers: effective.layers,
      },
      capabilities: {
        source: capResult.source,
        sourcePath: capResult.sourcePath,
        error: capResult.error,
        runnableProviders: getRunnableProviders(capResult.capabilities).map((p) => ({
          providerInstanceId: p.providerInstanceId,
          displayName: p.displayName,
          modelCount: p.models.length,
          omittedModels: p.omittedModels,
        })),
      },
      roles: config.roles.map((r) => ({
        id: r.id,
        source: effective.roleSources[r.id] || null,
        name: r.name,
        kind: r.kind,
        delegateRole: r.delegateRole,
        isolation: r.isolation,
        permissions: r.permissions,
        targets: r.targets,
        fallbacks: r.fallbacks,
      })),
      errors: validation.errors,
      warnings: validation.warnings,
    };

    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`Active config (${summary.activeConfig.scope}): ${summary.activeConfig.path}`);
      if (summary.activeConfig.layers.length > 1) {
        console.log(
          `Merged layers: ${summary.activeConfig.layers.map((l) => `${l.scope} ${l.path}`).join(' + ')}`,
        );
      }
      console.log(`Capabilities source: ${summary.capabilities.source}${summary.capabilities.sourcePath ? ` (${summary.capabilities.sourcePath})` : ''}`);
      if (summary.capabilities.runnableProviders.length > 0) {
        console.log(
          `Runnable Providers: ${summary.capabilities.runnableProviders
            .map((p) => `${p.providerInstanceId}[${p.modelCount}${p.omittedModels > 0 ? `+${p.omittedModels}` : ''}]`)
            .join(', ')}`,
        );
      }
      console.log('Configured roles:');
      for (const role of summary.roles) {
        console.log(
          `  - ${role.id} [${role.source}] (${role.name}, ${role.delegateRole}/${role.isolation}): ${role.targets
            .map((t) => formatTarget(t))
            .join(' | ')}`,
        );
      }
      if (summary.warnings.length > 0) {
        console.log('Warnings:');
        summary.warnings.forEach((w) => console.log(`  - ${w}`));
      }
      if (summary.errors.length > 0) {
        console.log('Errors:');
        summary.errors.forEach((e) => console.log(`  - ${e}`));
      }
    }
    return summary;
  }

  if (args.showRoles) {
    // 实时渲染生效配置（含叠加层合并结果），不写任何文件
    const effective = loadEffectiveTeamConfig({ cwd: args.cwd, env });
    const markdown = renderRolesMarkdown(effective.config, {
      live: true,
      layers: effective.layers,
      roleSources: effective.roleSources,
    });
    const result = {
      ok: true,
      scope: effective.scope,
      layers: effective.layers,
      roleSources: effective.roleSources,
      markdown,
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      process.stdout.write(markdown);
    }
    return result;
  }

  if (args.syncRoles || args.syncSkillRoles) {
    // --sync-roles 只刷新全局 roles.md；--sync-skill-roles 刷新 Skill 内置目录
    const globalPaths = resolveConfigPaths({ cwd: args.cwd, scope: 'global', env });
    const syncedFiles = [];
    let globalConfigFound = null;
    if (args.syncRoles) {
      globalConfigFound = fs.existsSync(globalPaths.teamFile);
      if (globalConfigFound) {
        const validation = validateTeamConfig(loadTeamConfigFile(globalPaths.teamFile));
        if (!validation.valid) {
          throw new Error(
            `Global team config validation failed:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`,
          );
        }
        syncedFiles.push(...syncRolesDocs(validation.normalized, globalPaths));
      }
    }
    if (args.syncSkillRoles) {
      syncedFiles.push(syncSkillRolesDoc(globalPaths));
    }
    const projectPaths = resolveConfigPaths({ cwd: args.cwd, scope: 'project', env });
    const legacyProjectDoc = findLegacyProjectRolesDoc(projectPaths);
    const result = { ok: true, syncedFiles, globalConfigFound, legacyProjectDoc };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (globalConfigFound === false) {
        console.log(`No global config at ${globalPaths.teamFile}; no roles.md to sync. Use --show-roles to print the effective catalog.`);
      }
      if (syncedFiles.length > 0) {
        console.log(`Synced role docs: ${syncedFiles.join(', ')}`);
      }
      if (legacyProjectDoc) {
        console.log(`Note: ${legacyProjectDoc} was written by an older version and is no longer updated; it can be deleted.`);
      }
    }
    return result;
  }

  if (args.pruneInherited) {
    return pruneProjectOverlay(args, env);
  }

  if (args.fromDefault || args.applyFile) {
    const rawConfig = args.applyFile ? readJsonInput(args.applyFile) : loadDefaultTeamConfig();
    const capResult = loadCapabilities({
      capabilitiesFile: args.capabilitiesFile,
      cwd: args.cwd,
      env,
    });
    // 项目作用域默认写入叠加层：只保存传入的内容，校验时与基础层合并
    if (paths.scope === 'project' && !args.fromDefault && !isStandaloneConfig(rawConfig)) {
      return applyProjectOverlay(rawConfig, paths, capResult, args);
    }

    const validation = validateTeamConfig(rawConfig, { capabilities: capResult.capabilities });
    if (!validation.valid) {
      const errMsg = `Team config validation failed:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`;
      throw new Error(errMsg);
    }

    // 项目作用域的完整配置显式标记为独立文件，避免被当作叠加层
    const toSave =
      paths.scope === 'project' ? { ...validation.normalized, inherit: false } : validation.normalized;
    const saved = saveTeamConfigFile(paths.teamFile, toSave);
    const syncedFiles = syncRolesDocs(saved, paths);
    const result = {
      ok: true,
      scope: paths.scope,
      standalone: paths.scope === 'project',
      teamFile: paths.teamFile,
      snapshotFile: capResult.sourcePath,
      capabilitiesSource: capResult.source,
      syncedFiles,
      warnings: validation.warnings,
      roleCount: saved.roles.length,
    };

    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Wrote team config: ${paths.teamFile} (${saved.roles.length} roles)`);
      console.log(formatRoleDocsNote(paths, syncedFiles));
      if (validation.warnings.length > 0) {
        console.log('Notes:');
        validation.warnings.forEach((w) => console.log(`  - ${w}`));
      }
    }
    return result;
  }

  printHelp();
  throw new Error(
    'Missing action: specify --inspect, --show-roles, --apply, --from-default, --sync-roles, --sync-skill-roles, --prune-inherited or --save-capabilities.',
  );
}

/** 把项目 JSON 作为叠加层写入：与基础层合并后校验，只保存项目自己的内容 */
function applyProjectOverlay(rawConfig, paths, capResult, args) {
  const overlay = normalizeOverlay(rawConfig);
  const base = loadBaseLayer(paths);
  const merged = mergeTeamLayers(base.config, overlay, base.scope);
  const validation = validateTeamConfig(merged.config, { capabilities: capResult.capabilities });
  if (!validation.valid) {
    throw new Error(
      `Merged team config validation failed:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }
  // 检测项目叠加层是否误复制了与基础层完全相同的角色，以机器告警取代冗长文字提醒
  const pruned = pruneInheritedOverlay(overlay, base.config);
  const warnings = [...validation.warnings];
  if (pruned.removedRoles.length > 0) {
    warnings.push(
      `Project overlay duplicates inherited role(s) unchanged from ${base.scope}: ${pruned.removedRoles.join(', ')}. Run init.mjs --prune-inherited --write to remove them.`,
    );
  }

  saveTeamConfigFile(paths.teamFile, overlay);
  const syncedFiles = syncRolesDocs(validation.normalized, paths);
  const projectRoles = overlay.roles.map((r) => `${r.id} (${merged.roleSources[r.id]})`);
  const result = {
    ok: true,
    scope: 'project',
    standalone: false,
    teamFile: paths.teamFile,
    baseConfig: { scope: base.scope, path: base.path },
    snapshotFile: capResult.sourcePath,
    capabilitiesSource: capResult.source,
    syncedFiles,
    warnings,
    projectRoles,
    roleCount: validation.normalized.roles.length,
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Wrote project overlay: ${paths.teamFile} (${overlay.roles.length} project roles, ${result.roleCount} effective roles on top of ${base.scope} ${base.path})`,
    );
    console.log(formatRoleDocsNote(paths, syncedFiles));
    if (warnings.length > 0) {
      console.log('Notes:');
      warnings.forEach((w) => console.log(`  - ${w}`));
    }
  }
  return result;
}

/** 精简项目叠加层：移除与基础层完全相同的角色和字段，默认只预演 */
function pruneProjectOverlay(args, env) {
  const paths = resolveConfigPaths({ cwd: args.cwd, scope: 'project', env });
  if (!fs.existsSync(paths.teamFile)) {
    throw new Error(`No project config at ${paths.teamFile}; nothing to prune.`);
  }
  const raw = loadTeamConfigFile(paths.teamFile);
  const base = loadBaseLayer(paths);
  const { overlay, removedRoles, removedFields } = pruneInheritedOverlay(normalizeOverlay(raw), base.config);
  const changed = removedRoles.length > 0 || removedFields.length > 0 || isStandaloneConfig(raw);

  if (args.write && changed) {
    const merged = mergeTeamLayers(base.config, overlay, base.scope);
    const validation = validateTeamConfig(merged.config);
    if (!validation.valid) {
      throw new Error(
        `Pruned config would be invalid:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`,
      );
    }
    saveTeamConfigFile(paths.teamFile, overlay);
  }

  const result = {
    ok: true,
    dryRun: !args.write,
    teamFile: paths.teamFile,
    baseConfig: { scope: base.scope, path: base.path },
    wasStandalone: isStandaloneConfig(raw),
    removedRoles,
    removedFields,
    keptRoles: overlay.roles.map((r) => r.id),
    legacyRolesDoc: findLegacyProjectRolesDoc(paths),
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`${args.write ? 'Pruned' : 'Dry run for'} ${paths.teamFile} against ${base.scope} ${base.path}`);
    if (result.wasStandalone) {
      console.log('  - "inherit": false removed; the file becomes an overlay');
    }
    console.log(`  - Roles identical to base: ${removedRoles.join(', ') || 'none'}`);
    console.log(`  - Fields identical to base: ${removedFields.join(', ') || 'none'}`);
    console.log(`  - Project roles kept: ${result.keptRoles.join(', ') || 'none'}`);
    if (result.legacyRolesDoc) {
      console.log(`  - ${result.legacyRolesDoc} was written by an older version and is no longer updated; it can be deleted`);
    }
    if (!args.write && changed) {
      console.log('Re-run with --write to apply.');
    }
  }
  return result;
}

const isDirectExecution = isMainModule(import.meta.url);

if (isDirectExecution) {
  runInit().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
