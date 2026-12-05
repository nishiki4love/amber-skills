#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/entry.mjs';
import {
  fetchCapabilitiesFromT3,
  formatTarget,
  getRunnableProviders,
  hasT3RuntimeEnv,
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
    exportCapabilities: false,
    exportCapabilitiesPath: null,
    inspect: false,
    fromDefault: false,
    applyFile: null,
    syncRoles: false,
    pruneInherited: false,
    write: false,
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
    } else if (token === '--export-capabilities') {
      args.exportCapabilities = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args.exportCapabilitiesPath = argv[++i];
      }
    } else if (token === '--inspect') {
      args.inspect = true;
    } else if (token === '--from-default') {
      args.fromDefault = true;
    } else if (token === '--apply') {
      args.applyFile = argv[++i] || null;
    } else if (token === '--sync-roles') {
      args.syncRoles = true;
    } else if (token === '--prune-inherited') {
      args.pruneInherited = true;
    } else if (token === '--write') {
      args.write = true;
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
  console.log(`multi-agent-workflow init  Read T3 Providers/Models and initialize or update the team role config

Usage:
  node <skill-dir>/scripts/init.mjs <action> [options]

Options:
  --scope <project|global>        Config scope (default project: .multi-agent-workflow/team.json)
                                  A project team.json is an overlay on the global config (or the built-in
                                  default when there is no global config). It only stores project-specific
                                  roles, overrides and excludeRoles. Set "inherit": false for a standalone file.
  --cwd <dir>                     Target project directory (default: current working directory)
  --capabilities <file>           Read T3 capabilities from the given JSON file
  --export-capabilities [file]    Fetch capabilities from the current T3 environment and save a JSON snapshot
  --inspect                       Inspect the effective team.json and T3 capabilities
  --from-default                  Initialize team.json from the default three-role config
                                  (with --scope project it writes a standalone file, "inherit": false)
  --apply <file|->                Validate and write team.json from a JSON file or stdin ("-")
                                  (with --scope project the JSON is stored as an overlay unless "inherit": false)
  --sync-roles                    Regenerate roles.md from the effective (merged) config
  --prune-inherited [--write]     Project scope: list overlay entries identical to the base config
                                  (for example roles copied from global); --write removes them
  --no-sync-skill-roles           Do not sync references/roles.md in the skill directory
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
 * 用生效配置生成 roles.md。项目叠加层场景下传入 layers 和 roleSources，文档会标明每个角色来自哪一层。
 */
export function syncRolesDocs(config, paths, { syncSkillRoles = true, layers = null, roleSources = null } = {}) {
  const relativeConfigPath =
    paths.scope === 'project'
      ? path.relative(paths.projectRoot, paths.teamFile) || '.multi-agent-workflow/team.json'
      : paths.teamFile;

  const markdown = renderRolesMarkdown(config, {
    scope: paths.scope,
    configPath: relativeConfigPath,
    layers,
    roleSources,
  });

  fs.mkdirSync(path.dirname(paths.rolesMdFile), { recursive: true });
  fs.writeFileSync(paths.rolesMdFile, markdown, 'utf8');

  const syncedFiles = [paths.rolesMdFile];
  if (syncSkillRoles && paths.scope === 'project' && paths.isSkillInsideProject) {
    fs.mkdirSync(path.dirname(paths.skillRolesMdFile), { recursive: true });
    fs.writeFileSync(paths.skillRolesMdFile, markdown, 'utf8');
    syncedFiles.push(paths.skillRolesMdFile);
  }
  return syncedFiles;
}

export async function runInit(argv = process.argv.slice(2), env = process.env) {
  const args = parseInitArgs(argv);
  if (args.help) {
    printHelp();
    return { ok: true, help: true };
  }

  const scope = args.scope || 'project';
  const paths = resolveConfigPaths({ cwd: args.cwd, scope, env });

  if (args.exportCapabilities) {
    if (!hasT3RuntimeEnv(env)) {
      throw new Error(
        'Cannot export capabilities: T3_ACP_MCP_NODE / T3_ACP_MCP_CALL not found. Run this command inside a T3 Code thread.',
      );
    }
    const capabilities = fetchCapabilitiesFromT3({ env });
    const targetPath = args.exportCapabilitiesPath
      ? path.resolve(args.cwd, args.exportCapabilitiesPath)
      : paths.snapshotFile;
    const savedPath = saveCapabilitiesSnapshot(capabilities, targetPath);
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
      console.log(`Exported T3 capabilities snapshot to: ${savedPath}`);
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

  if (args.syncRoles) {
    const effective = loadEffectiveTeamConfig({ cwd: args.cwd, env });
    const effectiveScope = effective.scope === 'global' ? 'global' : 'project';
    const targetPaths = resolveConfigPaths({ cwd: args.cwd, scope: effectiveScope, env });
    const syncedFiles = syncRolesDocs(effective.config, targetPaths, {
      syncSkillRoles: args.syncSkillRoles,
      layers: effective.layers,
      roleSources: effective.roleSources,
    });
    const result = { ok: true, configPath: effective.path, layers: effective.layers, syncedFiles };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Synced role docs from ${effective.path}: ${syncedFiles.join(', ')}`);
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
    if (capResult.source === 't3-live' && capResult.capabilities) {
      saveCapabilitiesSnapshot(capResult.capabilities, paths.snapshotFile);
    }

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
    const syncedFiles = syncRolesDocs(saved, paths, { syncSkillRoles: args.syncSkillRoles });
    const result = {
      ok: true,
      scope: paths.scope,
      standalone: paths.scope === 'project',
      teamFile: paths.teamFile,
      snapshotFile: capResult.source === 't3-live' ? paths.snapshotFile : capResult.sourcePath,
      capabilitiesSource: capResult.source,
      syncedFiles,
      warnings: validation.warnings,
      roleCount: saved.roles.length,
    };

    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Wrote team config: ${paths.teamFile} (${saved.roles.length} roles)`);
      console.log(`Synced role docs: ${syncedFiles.join(', ')}`);
      if (validation.warnings.length > 0) {
        console.log('Notes:');
        validation.warnings.forEach((w) => console.log(`  - ${w}`));
      }
    }
    return result;
  }

  printHelp();
  throw new Error(
    'Missing action: specify --inspect, --apply, --from-default, --sync-roles, --prune-inherited or --export-capabilities.',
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

  saveTeamConfigFile(paths.teamFile, overlay);
  const layers = [
    { scope: base.scope, path: base.path },
    { scope: 'project', path: paths.teamFile },
  ];
  const syncedFiles = syncRolesDocs(validation.normalized, paths, {
    syncSkillRoles: args.syncSkillRoles,
    layers,
    roleSources: merged.roleSources,
  });
  const projectRoles = overlay.roles.map((r) => `${r.id} (${merged.roleSources[r.id]})`);
  const result = {
    ok: true,
    scope: 'project',
    standalone: false,
    teamFile: paths.teamFile,
    baseConfig: { scope: base.scope, path: base.path },
    snapshotFile: capResult.source === 't3-live' ? paths.snapshotFile : capResult.sourcePath,
    capabilitiesSource: capResult.source,
    syncedFiles,
    warnings: validation.warnings,
    projectRoles,
    roleCount: validation.normalized.roles.length,
  };

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Wrote project overlay: ${paths.teamFile} (${overlay.roles.length} project roles, ${result.roleCount} effective roles on top of ${base.scope} ${base.path})`,
    );
    console.log(`Synced role docs: ${syncedFiles.join(', ')}`);
    if (validation.warnings.length > 0) {
      console.log('Notes:');
      validation.warnings.forEach((w) => console.log(`  - ${w}`));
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

  let syncedFiles = [];
  if (args.write && changed) {
    const merged = mergeTeamLayers(base.config, overlay, base.scope);
    const validation = validateTeamConfig(merged.config);
    if (!validation.valid) {
      throw new Error(
        `Pruned config would be invalid:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`,
      );
    }
    saveTeamConfigFile(paths.teamFile, overlay);
    syncedFiles = syncRolesDocs(validation.normalized, paths, {
      syncSkillRoles: args.syncSkillRoles,
      layers: [
        { scope: base.scope, path: base.path },
        { scope: 'project', path: paths.teamFile },
      ],
      roleSources: merged.roleSources,
    });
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
    syncedFiles,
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
