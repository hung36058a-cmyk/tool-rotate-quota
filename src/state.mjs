import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { OUTPUTS_DIR, ensureDataDirs, generateId } from './config.mjs';
import { isCliProvider } from './adapters/index.mjs';

export class RouterState extends EventEmitter {
  constructor(configStore) {
    super();
    this.configStore = configStore;
    this.keyHealth = new Map(); // `${providerId}::${keyId}` -> health obj
    this.rrCursors = new Map(); // providerId -> index
    this.activeRequests = new Map(); // reqId -> live request obj
    this.history = []; // last 100 requests
    this.savedOutputs = new Map(); // outputId -> { id, title, providerName, model, text, createdAt, filePath }
    this.lastActive = null; // { providerId, providerName, keyLabel, model, at }
    this.stats = {
      totalRequests: 0,
      externalHandled: 0,
      mainFallbackHandled: 0,
      failoverCount: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    };
    this.sseClients = new Set();
  }

  healthKey(providerId, keyId = 'default') {
    return `${providerId}::${keyId || 'default'}`;
  }

  getKeyHealth(providerId, keyId = 'default') {
    const k = this.healthKey(providerId, keyId);
    if (!this.keyHealth.has(k)) {
      this.keyHealth.set(k, {
        providerId,
        keyId: keyId || 'default',
        status: 'ready', // ready | cooldown | error
        cooldownUntil: 0,
        lastError: '',
        errorCategory: '',
        failCount: 0,
        successCount: 0,
        lastLatencyMs: 0,
        lastUsedAt: 0,
        totalTokens: 0,
      });
    }
    const h = this.keyHealth.get(k);
    if (h.cooldownUntil && Date.now() >= h.cooldownUntil) {
      h.cooldownUntil = 0;
      h.status = 'ready';
      h.errorCategory = '';
    }
    return h;
  }

  isInCooldown(providerId, keyId = 'default') {
    const h = this.getKeyHealth(providerId, keyId);
    return h.cooldownUntil > Date.now();
  }

  markCooldown(providerId, keyId, category, errorMessage, cooldownSec) {
    const h = this.getKeyHealth(providerId, keyId);
    const ms = Math.max(5, Number(cooldownSec) || 60) * 1000;
    h.cooldownUntil = Date.now() + ms;
    h.status = category === 'auth_error' ? 'error' : 'cooldown';
    h.errorCategory = category;
    h.lastError = String(errorMessage || '').slice(0, 300);
    h.failCount += 1;
    this.broadcast('health', { health: this.getAllHealth() });
  }

  clearCooldown(providerId, keyId) {
    if (keyId) {
      const h = this.getKeyHealth(providerId, keyId);
      h.cooldownUntil = 0;
      h.status = 'ready';
      h.lastError = '';
      h.errorCategory = '';
    } else {
      for (const h of this.keyHealth.values()) {
        if (!providerId || h.providerId === providerId) {
          h.cooldownUntil = 0;
          h.status = 'ready';
          h.lastError = '';
          h.errorCategory = '';
        }
      }
    }
    this.broadcast('health', { health: this.getAllHealth() });
  }

  markSuccess(provider, keyEntry, latencyMs, usage) {
    const keyId = keyEntry?.id || 'default';
    const h = this.getKeyHealth(provider.id, keyId);
    h.cooldownUntil = 0;
    h.status = 'ready';
    h.lastError = '';
    h.errorCategory = '';
    h.successCount += 1;
    h.lastLatencyMs = latencyMs;
    h.lastUsedAt = Date.now();
    const inTok = Number(usage?.inputTokens) || 0;
    const outTok = Number(usage?.outputTokens) || 0;
    h.totalTokens += inTok + outTok;

    this.stats.totalInputTokens += inTok;
    this.stats.totalOutputTokens += outTok;
    if (provider.isMainFallback) {
      this.stats.mainFallbackHandled += 1;
    } else {
      this.stats.externalHandled += 1;
    }

    this.lastActive = {
      providerId: provider.id,
      providerName: provider.name,
      providerType: provider.type,
      keyLabel: keyEntry?.label || (isCliProvider(provider.type) ? 'CLI Pro Account' : 'Default'),
      model: provider.model || 'default',
      at: Date.now(),
      isMainFallback: Boolean(provider.isMainFallback),
    };
    this.broadcast('health', {
      health: this.getAllHealth(),
      lastActive: this.lastActive,
      stats: this.stats,
    });
  }

  nextCursor(providerId, totalKeys) {
    if (!totalKeys || totalKeys <= 1) return 0;
    const current = this.rrCursors.get(providerId) || 0;
    this.rrCursors.set(providerId, (current + 1) % totalKeys);
    return current % totalKeys;
  }

  startRequest({ source = 'mcp', label = 'Chat', promptPreview = '' }) {
    const id = generateId('req');
    const req = {
      id,
      source,
      label,
      promptPreview: String(promptPreview || '').slice(0, 180),
      status: 'running', // running | completed | failed | claude_main
      startedAt: Date.now(),
      finishedAt: 0,
      latencyMs: 0,
      activeProviderId: '',
      activeProviderName: '',
      activeKeyLabel: '',
      activeModel: '',
      attempts: [],
      streamText: '',
      usage: { inputTokens: 0, outputTokens: 0 },
      outputId: '',
      error: '',
    };
    this.stats.totalRequests += 1;
    this.activeRequests.set(id, req);
    this.broadcast('request_start', { request: this.serializeRequest(req), stats: this.stats });
    return req;
  }

  recordAttempt(reqId, attempt) {
    const req = this.activeRequests.get(reqId);
    if (!req) return;
    req.attempts.push({ ...attempt, at: Date.now() });
    if (attempt.status === 'trying') {
      req.activeProviderId = attempt.providerId;
      req.activeProviderName = attempt.providerName;
      req.activeKeyLabel = attempt.keyLabel;
      req.activeModel = attempt.model;
    }
    if (attempt.status === 'failed' && req.attempts.filter((a) => a.status === 'failed').length >= 1) {
      this.stats.failoverCount += 1;
    }
    this.broadcast('request_update', { request: this.serializeRequest(req), stats: this.stats });
  }

  appendStream(reqId, delta) {
    if (!delta) return;
    const req = this.activeRequests.get(reqId);
    if (!req) return;
    req.streamText += delta;
    if (req.streamText.length > 32000) {
      req.streamText = req.streamText.slice(-32000);
    }
    this.broadcast('stream_delta', {
      reqId,
      delta,
      providerName: req.activeProviderName,
      model: req.activeModel,
      keyLabel: req.activeKeyLabel,
    });
  }

  finishRequest(reqId, patch) {
    const req = this.activeRequests.get(reqId);
    if (!req) return;
    Object.assign(req, patch);
    req.finishedAt = Date.now();
    req.latencyMs = req.finishedAt - req.startedAt;
    this.activeRequests.delete(reqId);

    const summary = this.serializeRequest(req, true);
    this.history.unshift(summary);
    if (this.history.length > 80) this.history.length = 80;

    this.broadcast('request_finish', {
      request: summary,
      lastActive: this.lastActive,
      stats: this.stats,
    });
  }

  saveOutput({ title, providerName, model, keyLabel, text }) {
    ensureDataDirs();
    const id = generateId('out');
    const filePath = path.join(OUTPUTS_DIR, `${id}.md`);
    const header = `<!-- source: ${providerName} | model: ${model} | key: ${keyLabel} -->\n\n`;
    fs.writeFileSync(filePath, header + text, 'utf8');
    const entry = {
      id,
      title: String(title || 'Output').slice(0, 120),
      providerName,
      model,
      keyLabel,
      text,
      charCount: text.length,
      filePath,
      createdAt: Date.now(),
    };
    this.savedOutputs.set(id, entry);
    // Keep last 40 in memory
    if (this.savedOutputs.size > 40) {
      const oldestKey = this.savedOutputs.keys().next().value;
      this.savedOutputs.delete(oldestKey);
    }
    this.broadcast('output_saved', {
      output: {
        id: entry.id,
        title: entry.title,
        providerName: entry.providerName,
        model: entry.model,
        keyLabel: entry.keyLabel,
        charCount: entry.charCount,
        createdAt: entry.createdAt,
        preview: entry.text.slice(0, 300),
      },
    });
    return entry;
  }

  getSavedOutput(id) {
    if (this.savedOutputs.has(id)) return this.savedOutputs.get(id);
    const filePath = path.join(OUTPUTS_DIR, `${path.basename(id)}.md`);
    if (fs.existsSync(filePath)) {
      const text = fs.readFileSync(filePath, 'utf8');
      return { id, text, filePath, charCount: text.length };
    }
    return null;
  }

  serializeRequest(req, compact = false) {
    return {
      id: req.id,
      source: req.source,
      label: req.label,
      promptPreview: req.promptPreview,
      status: req.status,
      startedAt: req.startedAt,
      finishedAt: req.finishedAt,
      latencyMs: req.latencyMs || Date.now() - req.startedAt,
      activeProviderId: req.activeProviderId,
      activeProviderName: req.activeProviderName,
      activeKeyLabel: req.activeKeyLabel,
      activeModel: req.activeModel,
      attempts: req.attempts,
      streamText: compact ? req.streamText.slice(0, 600) : req.streamText,
      usage: req.usage,
      outputId: req.outputId,
      error: req.error,
    };
  }

  getAllHealth() {
    const now = Date.now();
    const out = {};
    for (const [k, h] of this.keyHealth.entries()) {
      if (h.cooldownUntil && now >= h.cooldownUntil) {
        h.cooldownUntil = 0;
        h.status = 'ready';
        h.errorCategory = '';
      }
      out[k] = {
        ...h,
        cooldownRemainingSec: h.cooldownUntil > now ? Math.ceil((h.cooldownUntil - now) / 1000) : 0,
      };
    }
    return out;
  }

  getSnapshot() {
    return {
      config: this.configStore.getSanitized(),
      health: this.getAllHealth(),
      lastActive: this.lastActive,
      stats: this.stats,
      activeRequests: Array.from(this.activeRequests.values()).map((r) => this.serializeRequest(r)),
      history: this.history.slice(0, 40),
      savedOutputs: Array.from(this.savedOutputs.values())
        .slice(-20)
        .reverse()
        .map((o) => ({
          id: o.id,
          title: o.title,
          providerName: o.providerName,
          model: o.model,
          keyLabel: o.keyLabel,
          charCount: o.charCount,
          createdAt: o.createdAt,
          preview: o.text.slice(0, 240),
        })),
      serverTime: Date.now(),
    };
  }

  addSseClient(res, isMini = false) {
    res._isMiniWindow = Boolean(isMini);
    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  hasMiniWindowOpen() {
    for (const res of this.sseClients) {
      if (res._isMiniWindow) return true;
    }
    return false;
  }

  broadcast(event, payload) {
    if (this.sseClients.size === 0) return;
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(data);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }
}
