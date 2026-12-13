import { invokeAdapter, isCliProvider } from './adapters/index.mjs';
import { ProviderError, extractTextFromContent } from './adapters/common.mjs';

const HEAVY_KEYWORDS = [
  'kiến trúc',
  'architecture',
  'debug',
  'refactor',
  'phân tích sâu',
  'chiến lược',
  'tối ưu',
  'thuật toán',
  'algorithm',
  'bảo mật',
  'security',
  'toàn bộ code',
  'full code',
  'thiết kế hệ thống',
  'system design',
  'so sánh chi tiết',
  'chứng minh',
  'proof',
  'review code',
  'viết tool',
  'xây dựng hệ thống',
];

const FAST_KEYWORDS = [
  'dịch sang',
  'translate',
  'tóm tắt ngắn',
  'định nghĩa',
  'viết lại câu',
  'sửa chính tả',
  'là gì',
  'ngắn gọn',
  '1 câu',
  'trả lời nhanh',
];

/**
 * Automatically classify prompt complexity into fast | balanced | heavy when tierMode === 'auto'.
 */
export function classifyComplexity(request, explicitComplexity = '') {
  if (['fast', 'balanced', 'heavy'].includes(explicitComplexity)) {
    return explicitComplexity;
  }
  const text = (request.messages || [])
    .map((m) => extractTextFromContent(m.content))
    .join('\n')
    .trim();
  const lower = text.toLowerCase();

  if (text.length > 900 || HEAVY_KEYWORDS.some((kw) => lower.includes(kw))) {
    return 'heavy';
  }
  if (text.length < 160 && (FAST_KEYWORDS.some((kw) => lower.includes(kw)) || text.length < 70)) {
    return 'fast';
  }
  return 'balanced';
}

export function resolveModelForProvider(provider, tier, pinnedProviderId = '', pinnedModel = '', explicitModel = '') {
  if (explicitModel) return explicitModel;
  if (pinnedProviderId && provider.id === pinnedProviderId && pinnedModel) {
    return pinnedModel;
  }
  const m = provider.models || {};
  if (tier === 'fast' && m.fast) return m.fast;
  if (tier === 'heavy' && m.heavy) return m.heavy;
  if (tier === 'balanced' && m.balanced) return m.balanced;
  return provider.model || m.balanced || m.fast || m.heavy || '';
}

export class QuotaRouter {
  constructor(configStore, state) {
    this.configStore = configStore;
    this.state = state;
  }

  buildCandidates({ preferredProviderId = '', allowToolsOnly = false, includeCoolingFallback = false, preview = false } = {}) {
    const cfg = this.configStore.get();
    const { routing, providers } = cfg;

    const enabledProviders = providers.filter((p) => {
      if (!p.enabled || (routing.mode === 'round_robin' && p.isMainFallback)) return false;
      if (allowToolsOnly && isCliProvider(p.type)) return false;
      if (isCliProvider(p.type)) return true;
      return p.apiKeys.some((k) => k.enabled && k.key && k.key.trim().length > 0);
    });

    const nonFallback = enabledProviders
      .filter((p) => !p.isMainFallback)
      .sort((a, b) => a.priority - b.priority);
    const mainFallbacks = enabledProviders
      .filter((p) => p.isMainFallback)
      .sort((a, b) => a.priority - b.priority);

    let orderedProviders = [];

    if (preferredProviderId) {
      const target = enabledProviders.find((p) => p.id === preferredProviderId);
      if (target) orderedProviders.push(target);
      for (const p of [...nonFallback, ...mainFallbacks]) {
        if (p.id !== preferredProviderId) orderedProviders.push(p);
      }
    } else if (routing.mode === 'claude_main') {
      orderedProviders = [...mainFallbacks, ...nonFallback];
    } else if (routing.mode === 'manual' && routing.pinnedProviderId) {
      const pinned = enabledProviders.find((p) => p.id === routing.pinnedProviderId);
      if (pinned) orderedProviders.push(pinned);
      if (routing.fallbackOnPinnedError) {
        for (const p of [...nonFallback, ...mainFallbacks]) {
          if (p.id !== routing.pinnedProviderId) orderedProviders.push(p);
        }
      }
    } else {
      orderedProviders = [...nonFallback, ...mainFallbacks];
    }

    const rotate = routing.mode === 'round_robin' && !preferredProviderId;
    if (rotate && this.lastAssigned) {
      const start = nonFallback.findIndex(p => p.id === this.lastAssigned) + 1;
      orderedProviders = [...nonFallback.slice(start), ...nonFallback.slice(0, start), ...mainFallbacks];
    }
    const readyCandidates = [];
    const coolingCandidates = [];

    for (const provider of orderedProviders) {
      if (isCliProvider(provider.type)) {
        const keyEntry = { id: 'cli', label: 'CLI Account', key: '' };
        if (this.state.isInCooldown(provider.id, 'cli')) {
          coolingCandidates.push({ provider, keyEntry });
        } else {
          readyCandidates.push({ provider, keyEntry });
        }
        continue;
      }

      const validKeys = provider.apiKeys.filter((k) => k.enabled && k.key && k.key.trim().length > 0);
      if (validKeys.length === 0) continue;

      let rotatedKeys = validKeys;
      if (!preview && provider.keyStrategy === 'round-robin' && validKeys.length > 1) {
        const startIdx = this.state.nextCursor(provider.id, validKeys.length);
        rotatedKeys = [...validKeys.slice(startIdx), ...validKeys.slice(0, startIdx)];
      }

      for (const keyEntry of rotatedKeys) {
        if (this.state.isInCooldown(provider.id, keyEntry.id)) {
          coolingCandidates.push({ provider, keyEntry });
        } else {
          readyCandidates.push({ provider, keyEntry });
        }
      }
    }

    if (!rotate && includeCoolingFallback && readyCandidates.length === 0) {
      const recoverable = coolingCandidates.filter(({ provider, keyEntry }) => {
        const h = this.state.getKeyHealth(provider.id, keyEntry.id);
        return h.errorCategory !== 'auth_error';
      });
      recoverable.sort((a, b) => {
        const ha = this.state.getKeyHealth(a.provider.id, a.keyEntry.id);
        const hb = this.state.getKeyHealth(b.provider.id, b.keyEntry.id);
        return ha.cooldownUntil - hb.cooldownUntil;
      });
      return recoverable;
    }

    // Reserve before the first await so simultaneous calls get different providers.
    if (rotate && !preview && readyCandidates.length && !readyCandidates[0].provider.isMainFallback) {
      this.lastAssigned = readyCandidates[0].provider.id;
    }
    return readyCandidates;
  }

  getCooldownSeconds(err) {
    const defaults = this.configStore.get().routing.defaultCooldownSec;
    if (err.retryAfterSec && err.retryAfterSec > 0) {
      return Math.min(3600, Math.max(5, err.retryAfterSec));
    }
    return defaults[err.category] || defaults.transient || 30;
  }

  async execute(request, options = {}) {
    const {
      source = 'mcp',
      label = 'Chat',
      promptPreview = '',
      preferredProviderId = '',
      preferredModel = '',
      complexity = '',
      allowClaudeMainSignal = false,
      onDelta = null,
    } = options;

    const cfg = this.configStore.get();
    const resolvedTier =
      cfg.routing.tierMode && cfg.routing.tierMode !== 'auto'
        ? cfg.routing.tierMode
        : classifyComplexity(request, complexity);

    const reqRecord = this.state.startRequest({ source, label, promptPreview });

    if (allowClaudeMainSignal && !preferredProviderId && cfg.routing.mode === 'claude_main') {
      this.state.finishRequest(reqRecord.id, {
        status: 'claude_main',
        activeProviderName: 'Claude Desktop (Acc chính)',
        activeModel: 'claude-desktop-main',
        tier: resolvedTier,
      });
      return {
        useClaudeMain: true,
        tier: resolvedTier,
        reason: 'Chế độ trên Dashboard đang đặt là "Nhường Claude chính".',
        requestId: reqRecord.id,
      };
    }

    const hasTools = Array.isArray(request.tools) && request.tools.length > 0;
    let candidates = this.buildCandidates({
      preferredProviderId,
      allowToolsOnly: hasTools,
      includeCoolingFallback: false,
    });

    if (candidates.length === 0 && !allowClaudeMainSignal) {
      candidates = this.buildCandidates({
        preferredProviderId,
        allowToolsOnly: hasTools,
        includeCoolingFallback: true,
      });
    }

    if (candidates.length === 0) {
      const reason =
        'Chưa có API key/CLI ngoài nào sẵn sàng (hoặc tất cả đang cooldown). Tự động chuyển về tài khoản Claude chính dự phòng.';
      if (allowClaudeMainSignal) {
        this.state.finishRequest(reqRecord.id, {
          status: 'claude_main',
          activeProviderName: 'Claude Desktop (Dự phòng cuối)',
          activeModel: 'claude-desktop-main',
          tier: resolvedTier,
          error: reason,
        });
        return { useClaudeMain: true, tier: resolvedTier, reason, requestId: reqRecord.id };
      }
      this.state.finishRequest(reqRecord.id, { status: 'failed', error: reason });
      throw new ProviderError(reason, { category: 'quota_exhausted', status: 503, retryable: false });
    }

    const failures = [];

    for (const { provider, keyEntry } of candidates) {
      const chosenModel = resolveModelForProvider(
        provider,
        resolvedTier,
        cfg.routing.mode === 'manual' ? cfg.routing.pinnedProviderId : preferredProviderId,
        cfg.routing.mode === 'manual' ? cfg.routing.pinnedModel : '',
        preferredModel
      );
      const effectiveProvider = chosenModel ? { ...provider, model: chosenModel } : provider;

      const attemptStart = Date.now();
      this.state.recordAttempt(reqRecord.id, {
        providerId: provider.id,
        providerName: provider.name,
        keyId: keyEntry.id,
        keyLabel: keyEntry.label,
        model: chosenModel || provider.type,
        tier: resolvedTier,
        status: 'trying',
      });

      let emittedToCaller = false;
      const wrappedOnDelta = (chunk) => {
        if (chunk?.type === 'text' && chunk.text) {
          this.state.appendStream(reqRecord.id, chunk.text);
        }
        if (onDelta) {
          emittedToCaller = true;
          onDelta(chunk);
        }
      };

      try {
        const result = await invokeAdapter({
          provider: effectiveProvider,
          apiKey: keyEntry.key,
          request,
          onDelta: wrappedOnDelta,
        });

        const latencyMs = Date.now() - attemptStart;
        this.state.markSuccess(effectiveProvider, keyEntry, latencyMs, result.usage);
        this.state.recordAttempt(reqRecord.id, {
          providerId: provider.id,
          providerName: provider.name,
          keyId: keyEntry.id,
          keyLabel: keyEntry.label,
          model: result.model || chosenModel || provider.type,
          tier: resolvedTier,
          status: 'ok',
          latencyMs,
        });
        this.state.finishRequest(reqRecord.id, {
          status: 'completed',
          activeProviderId: provider.id,
          activeProviderName: provider.name,
          activeKeyLabel: keyEntry.label,
          activeModel: result.model || chosenModel || provider.type,
          tier: resolvedTier,
          usage: result.usage,
        });

        return {
          useClaudeMain: false,
          requestId: reqRecord.id,
          provider: effectiveProvider,
          keyEntry,
          tier: resolvedTier,
          latencyMs,
          failoverCount: failures.length,
          failures,
          ...result,
        };
      } catch (rawErr) {
        const err =
          rawErr instanceof ProviderError
            ? rawErr
            : new ProviderError(rawErr?.message || String(rawErr), {
                category: 'transient',
                retryable: true,
              });

        const cooldownSec = this.getCooldownSeconds(err);
        this.state.markCooldown(provider.id, keyEntry.id, err.category, err.message, cooldownSec);
        const failInfo = {
          providerId: provider.id,
          providerName: provider.name,
          keyId: keyEntry.id,
          keyLabel: keyEntry.label,
          model: chosenModel || provider.type,
          tier: resolvedTier,
          status: 'failed',
          category: err.category,
          error: err.message,
          cooldownSec,
          latencyMs: Date.now() - attemptStart,
        };
        failures.push(failInfo);
        this.state.recordAttempt(reqRecord.id, failInfo);

        if (emittedToCaller) {
          this.state.finishRequest(reqRecord.id, { status: 'failed', error: err.message });
          throw err;
        }
      }
    }

    const summaryErr = `Tất cả ${failures.length} nguồn đã thử đều thất bại: ${failures
      .map((f) => `${f.providerName}/${f.keyLabel} (${f.category})`)
      .join(' -> ')}`;

    if (allowClaudeMainSignal) {
      this.state.finishRequest(reqRecord.id, {
        status: 'claude_main',
        activeProviderName: 'Claude Desktop (Dự phòng cuối)',
        activeModel: 'claude-desktop-main',
        tier: resolvedTier,
        error: summaryErr,
      });
      return {
        useClaudeMain: true,
        tier: resolvedTier,
        reason: summaryErr,
        failures,
        requestId: reqRecord.id,
      };
    }

    this.state.finishRequest(reqRecord.id, { status: 'failed', error: summaryErr });
    throw new ProviderError(summaryErr, { category: 'quota_exhausted', status: 503, retryable: false });
  }

  async executeParallel(tasks, options = {}) {
    const { source = 'mcp-parallel', allowClaudeMainSignal = false } = options;
    const settled = await Promise.allSettled(
      tasks.map((task, idx) =>
        this.execute(
          {
            system: task.system || '',
            messages: [{ role: 'user', content: task.prompt }],
            maxTokens: task.maxTokens || 4096,
            temperature: task.temperature,
          },
          {
            source,
            label: task.label || `Agent #${idx + 1}`,
            promptPreview: task.prompt,
            preferredProviderId: task.providerId || '',
            preferredModel: task.model || '',
            complexity: task.complexity || '',
            allowClaudeMainSignal,
          }
        )
      )
    );

    return settled.map((res, idx) => {
      const task = tasks[idx];
      if (res.status === 'fulfilled') {
        return {
          index: idx,
          label: task.label || `Agent #${idx + 1}`,
          ok: true,
          ...res.value,
        };
      }
      return {
        index: idx,
        label: task.label || `Agent #${idx + 1}`,
        ok: false,
        error: res.reason?.message || String(res.reason),
      };
    });
  }

  async testProvider(providerId, keyId = '', testModel = '') {
    const cfg = this.configStore.get();
    const provider = cfg.providers.find((p) => p.id === providerId);
    if (!provider) {
      throw new Error(`Không tìm thấy provider: ${providerId}`);
    }

    let keyEntry = { id: 'cli', label: 'CLI Account', key: '' };
    if (!isCliProvider(provider.type)) {
      keyEntry = keyId
        ? provider.apiKeys.find((k) => k.id === keyId)
        : provider.apiKeys.find((k) => k.enabled && k.key);
      if (!keyEntry || !keyEntry.key) {
        throw new Error('Provider này chưa có API key hợp lệ để test.');
      }
    }

    const effectiveProvider = testModel ? { ...provider, model: testModel } : provider;
    const start = Date.now();
    const result = await invokeAdapter({
      provider: effectiveProvider,
      apiKey: keyEntry.key,
      request: {
        system: 'Reply with a short confirmation only.',
        messages: [{ role: 'user', content: 'Trả lời ngắn gọn: OK' }],
        maxTokens: 32,
        temperature: 0,
      },
    });
    const latencyMs = Date.now() - start;
    this.state.clearCooldown(provider.id, keyEntry.id);
    this.state.markSuccess(effectiveProvider, keyEntry, latencyMs, result.usage);

    return {
      ok: true,
      providerId: provider.id,
      providerName: provider.name,
      keyLabel: keyEntry.label,
      model: result.model || effectiveProvider.model,
      latencyMs,
      reply: result.text.slice(0, 120),
    };
  }

  /**
   * Auto-fetch available model IDs from OpenAI-compat, Gemini, or Anthropic APIs
   * so users with multi-model keys (like Anthropic/OpenRouter) can pick from a dropdown.
   */
  async fetchProviderModels(providerId) {
    const cfg = this.configStore.get();
    const provider = cfg.providers.find((p) => p.id === providerId);
    if (!provider) throw new Error('Không tìm thấy nhà cung cấp.');
    if (isCliProvider(provider.type)) {
      return [];
    }
    const keyEntry = provider.apiKeys.find((k) => k.enabled && k.key);
    if (!keyEntry) throw new Error('Hãy lưu ít nhất 1 API key trước khi tải danh sách model.');

    const baseUrl = (provider.baseUrl || '').replace(/\/+$/, '');
    let url = '';
    const headers = { ...(provider.extraHeaders || {}) };

    if (provider.type === 'gemini-api') {
      url = `${baseUrl || 'https://generativelanguage.googleapis.com/v1beta'}/models`;
      headers['x-goog-api-key'] = keyEntry.key;
    } else if (provider.type === 'anthropic-api') {
      url = `${baseUrl || 'https://api.anthropic.com'}/v1/models`;
      headers['x-api-key'] = keyEntry.key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      url = `${baseUrl || 'https://api.openai.com/v1'}/models`;
      headers.Authorization = `Bearer ${keyEntry.key}`;
    }

    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Không tải được danh sách model (HTTP ${res.status}): ${txt.slice(0, 160)}`);
    }
    const json = await res.json();

    let models = [];
    if (provider.type === 'gemini-api' && Array.isArray(json.models)) {
      models = json.models
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''));
    } else if (Array.isArray(json.data)) {
      models = json.data.map((m) => String(m.id || '')).filter(Boolean);
    }

    models = [...new Set(models)].sort();
    this.configStore.upsertProvider({ id: provider.id, availableModels: models });
    this.state.broadcast('config_updated', { config: this.configStore.getSanitized() });
    return models;
  }
}
