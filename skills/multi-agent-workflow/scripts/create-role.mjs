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
  console.log(`multi-agent-workflow create-role  新增、更新、查看或删除自定义团队角色

用法:
  node <skill-dir>/scripts/create-role.mjs <操作> [选项]

操作:
  --list                                    列出当前生效团队的所有角色
  --apply <file|-> [--update]               从 JSON 文件或 stdin("-") 新增角色，--update 覆盖同 ID 角色
  --delete <roleId> [--force]               删除指定角色（默认保护 coordinator）

选项:
  --scaffold-contract                       配合 --apply，在 .multi-agent-workflow/contracts/ 生成专属契约模板
  --scope <project|global>                  配置作用域（默认 project）
  --cwd <dir>                               目标项目目录
  --capabilities <file>                     从指定 JSON 文件读取 T3 capabilities
  --no-sync-skill-roles                     不同步更新 skill 目录内 references/roles.md
  --json                                    JSON 输出
  -h, --help                                显示帮助信息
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
      `角色配置校验失败:\n${roleValidation.errors.map((e) => `  - ${e}`).join('\n')}`,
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
      `更新后的团队配置校验失败:\n${teamValidation.errors.map((e) => `  - ${e}`).join('\n')}`,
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
      console.log(`当前配置 (${discovered.scope}): ${discovered.path}`);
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
      console.log(`已删除角色 "${removed.id}" 并同步文档: ${syncedFiles.join(', ')}`);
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
        `角色 "${upsert.role.id}" (${upsert.role.name}) 已${
          upsert.action === 'updated' ? '更新' : '创建'
        } -> ${paths.teamFile}`,
      );
      if (scaffolded) {
        console.log(`已生成专属契约模板: ${scaffolded.targetPath}`);
      }
      console.log(`已同步角色文档: ${syncedFiles.join(', ')}`);
      if (upsert.warnings.length > 0) {
        console.log('提醒:');
        upsert.warnings.forEach((w) => console.log(`  - ${w}`));
      }
    }
    return result;
  }

  printHelp();
  throw new Error('缺少操作参数：请指定 --list、--apply 或 --delete。');
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runCreateRole().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
