#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  fetchCapabilitiesFromT3,
  formatTarget,
  getRunnableProviders,
  hasT3RuntimeEnv,
  loadCapabilities,
  saveCapabilitiesSnapshot,
} from './lib/capabilities.mjs';
import { discoverTeamConfig, resolveConfigPaths } from './lib/paths.mjs';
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
  --cwd <dir>                     Target project directory (default: current working directory)
  --capabilities <file>           Read T3 capabilities from the given JSON file
  --export-capabilities [file]    Fetch capabilities from the current T3 environment and save a JSON snapshot
  --inspect                       Inspect the effective team.json and T3 capabilities
  --from-default                  Initialize team.json from the default three-role config
  --apply <file|->                Validate and write team.json from a JSON file or stdin ("-")
  --sync-roles                    Regenerate roles.md from the current team.json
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

export function syncRolesDocs(config, paths, { syncSkillRoles = true } = {}) {
  const relativeConfigPath =
    paths.scope === 'project'
      ? path.relative(paths.projectRoot, paths.teamFile) || '.multi-agent-workflow/team.json'
      : paths.teamFile;

  const markdown = renderRolesMarkdown(config, {
    scope: paths.scope,
    configPath: relativeConfigPath,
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
    const discovered = discoverTeamConfig({ cwd: args.cwd, env });
    const config = loadTeamConfigFile(discovered.path);
    const capResult = loadCapabilities({
      capabilitiesFile: args.capabilitiesFile,
      cwd: args.cwd,
      env,
    });
    const validation = validateTeamConfig(config, { capabilities: capResult.capabilities });
    const summary = {
      ok: validation.valid,
      activeConfig: {
        scope: discovered.scope,
        path: discovered.path,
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
          `  - ${role.id} (${role.name}, ${role.delegateRole}/${role.isolation}): ${role.targets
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
    const discovered = discoverTeamConfig({ cwd: args.cwd, env });
    const config = loadTeamConfigFile(discovered.path);
    const effectiveScope = discovered.scope === 'global' ? 'global' : 'project';
    const targetPaths = resolveConfigPaths({ cwd: args.cwd, scope: effectiveScope, env });
    const syncedFiles = syncRolesDocs(config, targetPaths, { syncSkillRoles: args.syncSkillRoles });
    const result = { ok: true, configPath: discovered.path, syncedFiles };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Synced role docs from ${discovered.path}: ${syncedFiles.join(', ')}`);
    }
    return result;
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

    const validation = validateTeamConfig(rawConfig, { capabilities: capResult.capabilities });
    if (!validation.valid) {
      const errMsg = `Team config validation failed:\n${validation.errors.map((e) => `  - ${e}`).join('\n')}`;
      throw new Error(errMsg);
    }

    const saved = saveTeamConfigFile(paths.teamFile, validation.normalized);
    const syncedFiles = syncRolesDocs(saved, paths, { syncSkillRoles: args.syncSkillRoles });
    const result = {
      ok: true,
      scope: paths.scope,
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
  throw new Error('Missing action: specify --inspect, --apply, --from-default, --sync-roles or --export-capabilities.');
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runInit().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
