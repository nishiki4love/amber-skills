import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { discoverCapabilitiesSnapshots } from './paths.mjs';

export function escapeNonAscii(text) {
  return String(text).replace(/[^\x00-\x7f]/g, (ch) => {
    const code = ch.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });
}

export function hasT3RuntimeEnv(env = process.env) {
  return Boolean(
    (env.T3_ACP_MCP_NODE && env.T3_ACP_MCP_NODE.trim()) ||
      (env.T3_ACP_MCP_CALL && env.T3_ACP_MCP_CALL.trim()),
  );
}

/**
 * Normalize capability payloads from:
 * 1. acp-mcp-call stdout: { content: [], structuredContent: { providers: [...] } }
 * 2. direct orchestrator_capabilities result / snapshot: { providers: [...] }
 * 3. MCP text content wrapper: { content: [{ type: 'text', text: '{"providers":[...]}' }] }
 */
export function normalizeCapabilities(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Capabilities payload must be a JSON object.');
  }

  let payload = raw;
  if (raw.structuredContent && Array.isArray(raw.structuredContent.providers)) {
    payload = raw.structuredContent;
  } else if (!Array.isArray(raw.providers) && Array.isArray(raw.content)) {
    const textPart = raw.content.find(
      (item) => item && item.type === 'text' && typeof item.text === 'string',
    );
    if (textPart) {
      const parsedText = JSON.parse(textPart.text);
      if (parsedText && Array.isArray(parsedText.providers)) {
        payload = parsedText;
      }
    }
  }

  if (!Array.isArray(payload.providers)) {
    throw new Error('Capabilities payload is missing a valid "providers" array.');
  }

  const providers = payload.providers
    .filter((provider) => provider && typeof provider.providerInstanceId === 'string')
    .map((provider) => ({
      providerInstanceId: provider.providerInstanceId,
      driverKind: provider.driverKind || provider.providerInstanceId,
      displayName: provider.displayName || provider.providerInstanceId,
      canRunChildTask: provider.canRunChildTask !== false,
      canRunCrossProviderChildTask: provider.canRunCrossProviderChildTask !== false,
      constraints: Array.isArray(provider.constraints) ? provider.constraints.map(String) : [],
      runtimeModes: Array.isArray(provider.runtimeModes) ? provider.runtimeModes.map(String) : [],
      omittedModels: typeof provider.omittedModels === 'number' ? provider.omittedModels : 0,
      models: Array.isArray(provider.models)
        ? provider.models
            .filter((model) => model && typeof model.id === 'string')
            .map((model) => ({
              id: model.id,
              label: model.label || model.id,
              options: Array.isArray(model.options)
                ? model.options
                    .filter((opt) => opt && typeof opt.id === 'string')
                    .map((opt) => ({
                      id: opt.id,
                      values: Array.isArray(opt.values) ? [...opt.values] : [],
                      ...(Object.prototype.hasOwnProperty.call(opt, 'default')
                        ? { default: opt.default }
                        : {}),
                    }))
                : [],
            }))
        : [],
    }));

  return {
    fetchedAt: payload.fetchedAt || new Date().toISOString(),
    inheritedProviderInstanceId: payload.inheritedProviderInstanceId || null,
    inheritedModel: payload.inheritedModel || null,
    runtimeMode: payload.runtimeMode || null,
    interactionMode: payload.interactionMode || null,
    providers,
    features: payload.features && typeof payload.features === 'object' ? payload.features : {},
  };
}

export function fetchCapabilitiesFromT3({
  search,
  environmentId,
  env = process.env,
  platform = process.platform,
  runner = spawnSync,
} = {}) {
  const argsPayload = {};
  if (search && String(search).trim()) {
    argsPayload.search = String(search).trim();
  }
  if (environmentId && String(environmentId).trim()) {
    argsPayload.environmentId = String(environmentId).trim();
  }
  const jsonPayload = JSON.stringify(argsPayload);

  let result;
  if (platform === 'win32' && env.T3_ACP_MCP_CALL) {
    result = runner(env.T3_ACP_MCP_CALL, ['orchestrator_capabilities', '-'], {
      input: escapeNonAscii(jsonPayload),
      encoding: 'utf8',
      shell: false,
      timeout: 15000,
      env,
    });
  } else if (env.T3_ACP_MCP_NODE) {
    const cmdArgs = [
      ...(env.T3_ACP_MCP_ENTRYPOINT ? [env.T3_ACP_MCP_ENTRYPOINT] : []),
      'acp-mcp-call',
      'orchestrator_capabilities',
      jsonPayload,
    ];
    result = runner(env.T3_ACP_MCP_NODE, cmdArgs, {
      encoding: 'utf8',
      shell: false,
      timeout: 15000,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    });
  } else {
    throw new Error(
      'T3 runtime environment variables (T3_ACP_MCP_NODE / T3_ACP_MCP_CALL) are not present in this shell.',
    );
  }

  if (result.error) {
    throw new Error(`Failed to invoke T3 orchestrator_capabilities: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    throw new Error(
      `T3 orchestrator_capabilities exited with status ${result.status}${stderr ? `: ${stderr}` : ''}`,
    );
  }

  const stdout = (result.stdout || '').trim();
  if (!stdout) {
    throw new Error('T3 orchestrator_capabilities returned empty output.');
  }

  const parsed = JSON.parse(stdout);
  return normalizeCapabilities(parsed);
}

export function loadCapabilitiesFromFile(filePath) {
  const resolved = path.resolve(filePath);
  const text = fs.readFileSync(resolved, 'utf8');
  return normalizeCapabilities(JSON.parse(text));
}

export function saveCapabilitiesSnapshot(capabilities, filePath) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const normalized = normalizeCapabilities(capabilities);
  fs.writeFileSync(resolved, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  return resolved;
}

export function loadCapabilities({
  capabilitiesFile,
  cwd = process.cwd(),
  env = process.env,
  search,
  runner = spawnSync,
} = {}) {
  if (capabilitiesFile) {
    const capabilities = loadCapabilitiesFromFile(capabilitiesFile);
    return {
      source: 'file',
      sourcePath: path.resolve(capabilitiesFile),
      capabilities,
      error: null,
    };
  }

  let liveError = null;
  if (hasT3RuntimeEnv(env)) {
    try {
      const capabilities = fetchCapabilitiesFromT3({ search, env, runner });
      return {
        source: 't3-live',
        sourcePath: null,
        capabilities,
        error: null,
      };
    } catch (error) {
      liveError = error instanceof Error ? error.message : String(error);
    }
  }

  const snapshots = discoverCapabilitiesSnapshots({ cwd, env });
  for (const snapshotPath of snapshots) {
    try {
      const capabilities = loadCapabilitiesFromFile(snapshotPath);
      return {
        source: 'snapshot',
        sourcePath: snapshotPath,
        capabilities,
        error: liveError,
      };
    } catch {
      // Try next snapshot candidate
    }
  }

  return {
    source: 'none',
    sourcePath: null,
    capabilities: null,
    error: liveError,
  };
}

export function getRunnableProviders(capabilities) {
  if (!capabilities || !Array.isArray(capabilities.providers)) {
    return [];
  }
  return capabilities.providers.filter((provider) => provider.canRunChildTask !== false);
}

export function findProvider(capabilities, providerInstanceId) {
  if (!capabilities || !Array.isArray(capabilities.providers)) {
    return null;
  }
  return (
    capabilities.providers.find(
      (provider) => provider.providerInstanceId === providerInstanceId,
    ) || null
  );
}

export function findModel(provider, modelId) {
  if (!provider || !Array.isArray(provider.models)) {
    return null;
  }
  return provider.models.find((model) => model.id === modelId) || null;
}

export function validateTargetAgainstCapabilities(target, capabilities, label = 'target') {
  const errors = [];
  const warnings = [];
  if (!capabilities) {
    return { errors, warnings };
  }

  const provider = findProvider(capabilities, target.providerInstanceId);
  if (!provider) {
    errors.push(`${label}: unknown providerInstanceId "${target.providerInstanceId}".`);
    return { errors, warnings };
  }

  if (provider.canRunChildTask === false) {
    const reason = provider.constraints.length > 0 ? ` (${provider.constraints.join('; ')})` : '';
    errors.push(
      `${label}: provider "${provider.providerInstanceId}" cannot run child tasks${reason}.`,
    );
    return { errors, warnings };
  }

  const model = findModel(provider, target.model);
  if (!model) {
    if (provider.omittedModels > 0 || provider.models.length === 0) {
      warnings.push(
        `${label}: model "${target.model}" is not in "${provider.providerInstanceId}" short list (${provider.omittedModels} catalog models omitted); verify it exists in T3 catalog.`,
      );
    } else {
      errors.push(
        `${label}: model "${target.model}" is not listed under provider "${provider.providerInstanceId}".`,
      );
    }
    return { errors, warnings };
  }

  const options = target.options && typeof target.options === 'object' ? target.options : {};
  const optionMap = new Map(model.options.map((opt) => [opt.id, opt]));

  for (const [key, value] of Object.entries(options)) {
    const schema = optionMap.get(key);
    if (!schema) {
      errors.push(
        `${label}: option "${key}" is not supported by ${provider.providerInstanceId}/${model.id}. Supported: ${
          model.options.map((o) => o.id).join(', ') || '(none)'
        }.`,
      );
      continue;
    }
    if (schema.values.length > 0 && !schema.values.includes(value)) {
      errors.push(
        `${label}: option "${key}" value ${JSON.stringify(value)} is invalid for ${provider.providerInstanceId}/${model.id}. Allowed: ${schema.values.map((v) => JSON.stringify(v)).join(', ')}.`,
      );
    }
  }

  return { errors, warnings };
}

export function formatTarget(target) {
  const opts =
    target.options && Object.keys(target.options).length > 0
      ? ` (${Object.entries(target.options)
          .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
          .join(', ')})`
      : '';
  return `${target.providerInstanceId} / ${target.model}${opts}`;
}
