import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeAntiBan, normalizeRotation } from './anti-ban.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const OUTPUTS_DIR = path.join(DATA_DIR, 'outputs');
export const DEFAULT_CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const EXAMPLE_CONFIG_PATH = path.join(ROOT_DIR, 'config.example.json');

export function ensureDataDirs(configPath = DEFAULT_CONFIG_PATH) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
}

export function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function generateId(prefix = 'id') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

export function inferDefaultModels(provider) {
  const base = provider.model || '';
  const existing = provider.models && typeof provider.models === 'object' ? provider.models : {};
  const url = String(provider.baseUrl || '').toLowerCase();

  let defaults = { fast: base, balanced: base, heavy: base };
  if (provider.type === 'anthropic-api') {
    defaults = {
      fast: base || 'claude-haiku-4-5-20251001',
      balanced: base || 'claude-sonnet-4-5-20250929',
      heavy: base || 'claude-opus-4-6',
    };
  } else if (provider.type === 'gemini-api') {
    defaults = {
      fast: 'gemini-2.5-flash-lite',
      balanced: base || 'gemini-2.5-flash',
      heavy: 'gemini-2.5-pro',
    };
  } else if (url.includes('deepseek.com')) {
    defaults = {
      fast: base || 'deepseek-chat',
      balanced: base || 'deepseek-chat',
      heavy: 'deepseek-reasoner',
    };
  } else if (url.includes('api.openai.com')) {
    defaults = {
      fast: 'gpt-4o-mini',
      balanced: base || 'gpt-4o',
      heavy: 'o3-mini',
    };
  } else if (url.includes('openrouter.ai')) {
    defaults = {
      fast: base || 'google/gemini-2.5-flash',
      balanced: base || 'anthropic/claude-sonnet-4',
      heavy: 'anthropic/claude-opus-4',
    };
  }

  return {
    fast: existing.fast !== undefined ? String(existing.fast).trim() : defaults.fast,
    balanced: existing.balanced !== undefined ? String(existing.balanced).trim() : (base || defaults.balanced),
    heavy: existing.heavy !== undefined ? String(existing.heavy).trim() : defaults.heavy,
  };
}

export function normalizeConfig(raw) {
  const cfg = structuredClone(raw || {});
  cfg.server = {
    host: cfg.server?.host || '127.0.0.1',
    port: Number(cfg.server?.port) || 8787,
  };
  cfg.routing = {
    quotaMode: ['gateway', 'hybrid', 'pro'].includes(cfg.routing?.quotaMode) ? cfg.routing.quotaMode : 'hybrid',
    mode: ['auto', 'manual', 'claude_main'].includes(cfg.routing?.mode)
      ? cfg.routing.mode
      : 'auto',
    tierMode: ['auto', 'fast', 'balanced', 'heavy'].includes(cfg.routing?.tierMode)
      ? cfg.routing.tierMode
      : 'auto',
    pinnedProviderId: cfg.routing?.pinnedProviderId || '',
    pinnedModel: cfg.routing?.pinnedModel || '',
    fallbackOnPinnedError: cfg.routing?.fallbackOnPinnedError !== false,
    blockMainFallback: cfg.routing?.blockMainFallback !== false,
    outputMode: ['full', 'economy'].includes(cfg.routing?.outputMode)
      ? cfg.routing.outputMode
      : 'full',
    economyCharThreshold: Number(cfg.routing?.economyCharThreshold) || 1500,
    showSourceBadge: cfg.routing?.showSourceBadge !== false,
    autoOpenDashboard: cfg.routing?.autoOpenDashboard !== false,
    defaultCooldownSec: {
      rate_limit: Number(cfg.routing?.defaultCooldownSec?.rate_limit) || 65,
      quota_exhausted: Number(cfg.routing?.defaultCooldownSec?.quota_exhausted) || 3600,
      auth_error: Number(cfg.routing?.defaultCooldownSec?.auth_error) || 86400,
      transient: Number(cfg.routing?.defaultCooldownSec?.transient) || 20,
    },
  };

  const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
  cfg.providers = providers.map((p, idx) => {
    const normalized = {
      id: p.id || generateId('prov'),
      name: p.name || `Provider #${idx + 1}`,
      type: p.type || 'openai-compat',
      enabled: p.enabled !== false,
      priority: Number.isFinite(Number(p.priority)) ? Number(p.priority) : idx + 1,
      isMainFallback: Boolean(p.isMainFallback),
      baseUrl: p.baseUrl || '',
      model: p.model || '',
      models: null,
      availableModels: Array.isArray(p.availableModels)
        ? [...new Set(p.availableModels.map((m) => String(m).trim()).filter(Boolean))]
        : [],
      keyStrategy: p.keyStrategy === 'sequential' ? 'sequential' : 'round-robin',
      rotation: normalizeRotation(p.rotation),
      antiBan: normalizeAntiBan(p.antiBan),
      timeoutMs: Number(p.timeoutMs) || 120000,
      cliCommand: p.cliCommand || '',
      cliArgs: Array.isArray(p.cliArgs) ? p.cliArgs : [],
      cliHome: typeof p.cliHome === 'string' ? p.cliHome.trim() : '',
      seats: Array.isArray(p.seats)
        ? p.seats
            .map((s, sIdx) => ({
              id: s.id || generateId('seat'),
              label: s.label || `Seat ${sIdx + 1}`,
              cliHome: typeof s.cliHome === 'string' ? s.cliHome.trim() : '',
              enabled: s.enabled !== false,
            }))
            .filter((s) => s.cliHome)
        : [],
      extraHeaders: p.extraHeaders && typeof p.extraHeaders === 'object' ? p.extraHeaders : {},
      apiKeys: Array.isArray(p.apiKeys)
        ? p.apiKeys.map((k, kIdx) => ({
            id: k.id || generateId('key'),
            label: k.label || `Key #${kIdx + 1}`,
            key: typeof k.key === 'string' ? k.key.trim() : '',
            enabled: k.enabled !== false,
          }))
        : [],
    };
    normalized.models = inferDefaultModels({ ...normalized, models: p.models });
    if (!normalized.model && normalized.models.balanced) {
      normalized.model = normalized.models.balanced;
    }
    return normalized;
  });

  cfg.providers.sort((a, b) => a.priority - b.priority);
  return cfg;
}

export class ConfigStore {
  constructor(configPath = DEFAULT_CONFIG_PATH) {
    this.configPath = configPath;
    ensureDataDirs(configPath);
    this.config = this.load();
  }

  load() {
    ensureDataDirs(this.configPath);
    if (!fs.existsSync(this.configPath)) {
      const example = fs.existsSync(EXAMPLE_CONFIG_PATH)
        ? JSON.parse(fs.readFileSync(EXAMPLE_CONFIG_PATH, 'utf8'))
        : { providers: [] };
      const normalized = normalizeConfig(example);
      this.save(normalized);
      return normalized;
    }
    const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
    return normalizeConfig(parsed);
  }

  save(nextConfig) {
    ensureDataDirs(this.configPath);
    const normalized = normalizeConfig(nextConfig);
    const tmpPath = `${this.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.configPath);
    this.config = normalized;
    return this.config;
  }

  get() {
    return this.config;
  }

  getSanitized() {
    const cfg = structuredClone(this.config);
    for (const provider of cfg.providers) {
      delete provider.extraHeaders;
      provider.apiKeys = provider.apiKeys.map((k) => ({
        id: k.id,
        label: k.label,
        enabled: k.enabled,
        hasKey: Boolean(k.key && k.key.trim()),
        maskedKey: maskSecret(k.key),
      }));
    }
    return cfg;
  }

  updateRouting(patch) {
    const next = structuredClone(this.config);
    next.routing = {
      ...next.routing,
      ...patch,
      defaultCooldownSec: {
        ...next.routing.defaultCooldownSec,
        ...(patch.defaultCooldownSec || {}),
      },
    };
    return this.save(next);
  }

  upsertProvider(input) {
    const next = structuredClone(this.config);
    const existingIdx = input.id ? next.providers.findIndex((p) => p.id === input.id) : -1;
    const existing = existingIdx >= 0 ? next.providers[existingIdx] : null;

    let mergedKeys = [];
    if (Array.isArray(input.apiKeys)) {
      const existingById = new Map((existing?.apiKeys || []).map((k) => [k.id, k]));
      mergedKeys = input.apiKeys.map((k, idx) => {
        const prev = k.id ? existingById.get(k.id) : null;
        const incomingKey = typeof k.key === 'string' ? k.key.trim() : '';
        const keepOld = !incomingKey && prev && k.keepExisting !== false;
        return {
          id: k.id || generateId('key'),
          label: k.label || prev?.label || `Key #${idx + 1}`,
          key: keepOld ? prev.key : incomingKey,
          enabled: k.enabled !== false,
        };
      });
    } else if (existing) {
      mergedKeys = existing.apiKeys;
    }

    const record = {
      ...(existing || {}),
      ...input,
      id: existing?.id || input.id || generateId('prov'),
      apiKeys: mergedKeys,
      models: input.models ? { ...(existing?.models || {}), ...input.models } : existing?.models,
    };

    if (existingIdx >= 0) {
      next.providers[existingIdx] = record;
    } else {
      if (!Number.isFinite(Number(record.priority))) {
        const nonFallbackMax = next.providers
          .filter((p) => !p.isMainFallback)
          .reduce((m, p) => Math.max(m, p.priority), 0);
        record.priority = record.isMainFallback ? 99 : nonFallbackMax + 1;
      }
      next.providers.push(record);
    }

    return this.save(next);
  }

  deleteProvider(providerId) {
    const next = structuredClone(this.config);
    next.providers = next.providers.filter((p) => p.id !== providerId);
    if (next.routing.pinnedProviderId === providerId) {
      next.routing.pinnedProviderId = '';
      next.routing.pinnedModel = '';
      if (next.routing.mode === 'manual') next.routing.mode = 'auto';
    }
    return this.save(next);
  }

  reorderProviders(orderedIds) {
    const next = structuredClone(this.config);
    const byId = new Map(next.providers.map((p) => [p.id, p]));
    const seen = new Set();
    const reordered = [];

    let rank = 1;
    for (const id of orderedIds) {
      const p = byId.get(id);
      if (p && !seen.has(id)) {
        seen.add(id);
        p.priority = rank++;
        reordered.push(p);
      }
    }
    for (const p of next.providers) {
      if (!seen.has(p.id)) {
        p.priority = rank++;
        reordered.push(p);
      }
    }
    next.providers = reordered;
    return this.save(next);
  }
}
