import fs from 'node:fs';
import path from 'node:path';
import { discoverCapabilitiesSnapshots } from './paths.mjs';

/**
 * Normalize capability payloads from:
 * 1. MCP tool result: { content: [], structuredContent: { providers: [...] } }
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

/**
 * 读取校验用的 T3 能力：优先用 --capabilities 指定的文件，其次是项目、全局快照。
 * 脚本不再自己探测 T3。快照由 agent 调用 orchestrator_capabilities 后
 * 通过 init.mjs --save-capabilities 写入，见 references/operations.md。
 */
export function loadCapabilities({ capabilitiesFile, cwd = process.cwd(), env = process.env } = {}) {
  if (capabilitiesFile) {
    const capabilities = loadCapabilitiesFromFile(capabilitiesFile);
    return {
      source: 'file',
      sourcePath: path.resolve(capabilitiesFile),
      capabilities,
      error: null,
    };
  }

  let snapshotError = null;
  for (const snapshotPath of discoverCapabilitiesSnapshots({ cwd, env })) {
    try {
      const capabilities = loadCapabilitiesFromFile(snapshotPath);
      return {
        source: 'snapshot',
        sourcePath: snapshotPath,
        capabilities,
        error: null,
      };
    } catch (error) {
      // 快照损坏时记下原因，继续尝试下一个
      snapshotError = `${snapshotPath}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return {
    source: 'none',
    sourcePath: null,
    capabilities: null,
    error: snapshotError,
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
