#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  formatTarget,
  loadCapabilities,
  saveCapabilitiesSnapshot,
} from './lib/capabilities.mjs';
import { discoverTeamConfig, resolveConfigPaths } from './lib/paths.mjs';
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
  --list                                    List all roles in the effective team
  --apply <file|-> [--update]               Add a role from a JSON file or stdin ("-"); --update replaces the role with the same ID
  --delete <roleId> [--force]               Delete the given role (coordinator is protected by default)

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
    const discovered = discoverTeamConfig({ cwd: args.cwd, env });
    const config = loadTeamConfigFile(discovered.path);
    const result = {
      ok: true,
      scope: discovered.scope,
      configPath: discovered.path,
      roles: config.roles,
    };
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Active config (${discovered.scope}): ${discovered.path}`);
      for (const role of config.roles) {
        console.log(
          `  - ${role.id} (${role.name}) [${role.kind} | ${role.delegateRole} | ${role.isolation}]: ${role.targets
            .map((t) => formatTarget(t))
            .join(' | ')}`,
        );
      }
    }
    return result;
  }

  const scope = args.scope || 'project';
  const paths = resolveConfigPaths({ cwd: args.cwd, scope, env });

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

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runCreateRole().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
