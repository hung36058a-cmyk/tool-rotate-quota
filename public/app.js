const CLI_TYPES = new Set(['gemini-cli', 'codex-cli', 'agy-cli', 'deepseek-harness']);

const TIER_LABELS = {
  auto: 'Tự chọn',
  fast: 'Nhẹ',
  balanced: 'Vừa',
  heavy: 'Nặng',
};

const PRESETS = {
  'anthropic-multi': {
    name: 'Claude API ngoài (Haiku · Sonnet · Opus)',
    type: 'anthropic-api',
    baseUrl: 'https://api.anthropic.com',
    models: {
      fast: 'claude-haiku-4-5-20251001',
      balanced: 'claude-sonnet-4-5-20250929',
      heavy: 'claude-opus-4-6',
    },
    isMainFallback: false,
  },
  'gemini-api': {
    name: 'Google Gemini API',
    type: 'gemini-api',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: {
      fast: 'gemini-2.5-flash-lite',
      balanced: 'gemini-2.5-flash',
      heavy: 'gemini-2.5-pro',
    },
    isMainFallback: false,
  },
  deepseek: {
    name: 'DeepSeek API',
    type: 'openai-compat',
    baseUrl: 'https://api.deepseek.com/v1',
    models: {
      fast: 'deepseek-chat',
      balanced: 'deepseek-chat',
      heavy: 'deepseek-reasoner',
    },
    isMainFallback: false,
  },
  openrouter: {
    name: 'OpenRouter (Nhiều Model)',
    type: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: {
      fast: 'google/gemini-2.5-flash',
      balanced: 'anthropic/claude-sonnet-4',
      heavy: 'anthropic/claude-opus-4',
    },
    isMainFallback: false,
  },
  openai: {
    name: 'OpenAI API',
    type: 'openai-compat',
    baseUrl: 'https://api.openai.com/v1',
    models: {
      fast: 'gpt-4o-mini',
      balanced: 'gpt-4o',
      heavy: 'o3-mini',
    },
    isMainFallback: false,
  },
  'agy-cli': {
    name: 'Antigravity CLI (agy)',
    type: 'agy-cli',
    baseUrl: '',
    cliCommand: 'agy',
    models: { fast: '', balanced: '', heavy: '' },
    isMainFallback: false,
  },
  'codex-cli': {
    name: 'Codex CLI (ChatGPT Plus / Pro)',
    type: 'codex-cli',
    baseUrl: '',
    cliCommand: 'codex',
    models: { fast: '', balanced: '', heavy: '' },
    isMainFallback: false,
  },
  'deepseek-harness': {
    name: 'DeepSeek Harness (dsh)',
    type: 'deepseek-harness',
    baseUrl: '',
    cliCommand: 'dsh',
    models: { fast: '', balanced: '', heavy: '' },
    isMainFallback: false,
  },
};

const state = {
  config: null,
  health: {},
  lastActive: null,
  stats: {},
  activeRequests: new Map(),
  history: [],
  savedOutputs: [],
};

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtCompact(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toast(msg, type = 'info') {
  const wrap = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type === 'ok' ? 'ok' : type === 'err' ? 'err' : ''}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

async function api(url, method = 'GET', body = null) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

// ---------- Theme ----------
function initTheme() {
  const saved = localStorage.getItem('qr_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('btnThemeToggle').textContent = saved === 'dark' ? '☀' : '☾';
}
document.getElementById('btnThemeToggle').onclick = () => {
  const curr = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = curr === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('qr_theme', next);
  document.getElementById('btnThemeToggle').textContent = next === 'dark' ? '☀' : '☾';
};

// ---------- View Switching ----------
function switchView(viewName) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
}

document.querySelectorAll('.nav-btn').forEach((b) => {
  b.onclick = () => switchView(b.dataset.view);
});
document.getElementById('btnGoProviders').onclick = () => switchView('providers');

document.querySelectorAll('.subtab').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.subtab').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.subpane').forEach((p) => p.classList.toggle('active', p.id === `subpane-${b.dataset.subtab}`));
  };
});

// ---------- Rendering ----------

function renderHero() {
  const dot = document.getElementById('headerDot');
  const heroCard = document.getElementById('heroCard');
  const statusLbl = document.getElementById('heroStatusLabel');
  const quotaTag = document.getElementById('heroQuotaTag');
  const modelEl = document.getElementById('heroModelName');
  const sourceEl = document.getElementById('heroSourceLine');
  const liveBox = document.getElementById('heroLiveBox');
  const liveMeta = document.getElementById('heroLiveMeta');
  const liveText = document.getElementById('heroLiveText');
  const activeBadge = document.getElementById('activeCountBadge');

  const running = Array.from(state.activeRequests.values());
  activeBadge.textContent = String(running.length);
  activeBadge.classList.toggle('hidden', running.length === 0);

  if (running.length > 0) {
    const r = running[0];
    dot.className = 'status-ring running';
    heroCard.classList.add('is-running');
    statusLbl.textContent = running.length > 1 ? `Đang chạy song song ${running.length} Agent` : 'Đang xử lý câu hỏi...';
    quotaTag.className = 'quota-tag tag-running';
    quotaTag.textContent = 'Đang chạy';
    modelEl.textContent = r.activeModel || 'Đang chọn model...';
    sourceEl.textContent = `Quota: ${r.activeProviderName || 'Router'}${r.activeKeyLabel ? ` · ${r.activeKeyLabel}` : ''}`;

    liveBox.classList.remove('hidden');
    liveMeta.textContent = `${r.label} · ${r.activeProviderName || '...'}`;
    liveText.textContent = r.streamText || 'Đang chờ phản hồi đầu tiên...';
    liveText.scrollTop = liveText.scrollHeight;
  } else {
    heroCard.classList.remove('is-running');
    liveBox.classList.add('hidden');
    const last = state.history[0];
    const visible = last && last.id !== localStorage.getItem('qr_reset');
    const failed = visible && last.status !== 'completed';
    dot.className = failed ? 'status-ring warn' : 'status-ring ok';
    statusLbl.textContent = visible ? 'Lượt cuối · ' + fmtTime(last.finishedAt) : 'Model lượt cuối';
    modelEl.textContent = visible ? last.activeModel || last.activeProviderName || 'Chưa chọn được model' : 'Chưa có lượt mới';
    sourceEl.textContent = visible ? [last.activeProviderName, last.status === 'claude_main' ? 'Chuyển về Claude' :
      failed ? 'Thất bại' : 'Thành công', (last.latencyMs/1000).toFixed(1)+' s'].filter(Boolean).join(' · ')
      : 'Gửi yêu cầu để xem nguồn xử lý.';
  }
  document.getElementById('resetLast').disabled = running.length > 0 || !state.history.length || state.history[0].id === localStorage.getItem('qr_reset');
  const s = state.stats || {};
  document.getElementById('statExternal').textContent = fmtCompact(s.externalHandled);
  document.getElementById('statFailover').textContent = fmtCompact(s.failoverCount);
  document.getElementById('statMainFallback').textContent = fmtCompact(s.mainFallbackHandled);
  document.getElementById('statTokens').textContent = fmtCompact((s.totalInputTokens || 0) + (s.totalOutputTokens || 0));
}

function renderControls() {
  if (!state.config) return;
  const { routing, providers } = state.config;

  document.querySelectorAll('#modeSegmented .seg-item, #mainChoice').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === routing.mode);
  });
  document.querySelectorAll('#tierSegmented .seg-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tier === (routing.tierMode || 'auto'));
  });

  document.getElementById('chkEconomy').checked = routing.outputMode === 'economy';
  document.getElementById('chkAutoPopup').checked = routing.autoOpenDashboard !== false;

  // Build grouped Quick Model Picker across all enabled providers & their models!
  const picker = document.getElementById('quickModelPicker');
  const currentVal =
    routing.mode === 'manual' && routing.pinnedProviderId
      ? `${routing.pinnedProviderId}::${routing.pinnedModel || ''}`
      : 'AUTO';

  let html = `<option value="AUTO" ${currentVal === 'AUTO' ? 'selected' : ''}>${routing.mode === "round_robin" ? "Xoay đều" : "Theo cài đặt"} (${TIER_LABELS[routing.tierMode || 'auto']})</option>`;

  for (const p of providers) {
    const isCli = CLI_TYPES.has(p.type);
    const hasUsable = isCli || p.apiKeys.some((k) => k.enabled && k.hasKey);
    if (!p.enabled && !(routing.mode === 'manual' && routing.pinnedProviderId === p.id)) continue;

    if (isCli) {
      const val = `${p.id}::`;
      html += `<option value="${esc(val)}" ${currentVal === val ? 'selected' : ''}>🖥 ${esc(p.name)}${p.model ? ` (${esc(p.model)})` : ''}</option>`;
      continue;
    }

    const modelSet = new Set();
    const m = p.models || {};
    if (m.fast) modelSet.add(m.fast);
    if (m.balanced) modelSet.add(m.balanced);
    if (m.heavy) modelSet.add(m.heavy);
    if (p.model) modelSet.add(p.model);
    for (const am of (p.availableModels || []).slice(0, 12)) modelSet.add(am);

    const statusMark = hasUsable ? '' : ' (chưa có key)';
    html += `<optgroup label="${esc(p.name)}${statusMark}">`;
    const defVal = `${p.id}::`;
    html += `<option value="${esc(defVal)}" ${currentVal === defVal ? 'selected' : ''}>📌 ${esc(p.name)} — Tự chọn Nhẹ/Vừa/Nặng</option>`;

    for (const modelName of modelSet) {
      const tags = [];
      if (modelName === m.fast) tags.push('Nhẹ');
      if (modelName === m.balanced) tags.push('Vừa');
      if (modelName === m.heavy) tags.push('Nặng');
      const tagStr = tags.length ? ` [${tags.join('/')}]` : '';
      const val = `${p.id}::${modelName}`;
      html += `<option value="${esc(val)}" ${currentVal === val ? 'selected' : ''}>${esc(modelName)}${tagStr}</option>`;
    }
    html += `</optgroup>`;
  }

  picker.innerHTML = html;
}

function getProviderHealthSummary(p) {
  const isCli = CLI_TYPES.has(p.type);
  if (isCli) {
    const h = state.health[`${p.id}::cli`];
    if (h?.cooldownRemainingSec > 0) return { dot: 'cool', text: `Chờ ${h.cooldownRemainingSec}s` };
    if (h?.status === 'error') return { dot: 'err', text: 'Lỗi CLI' };
    return { dot: 'ok', text: p.model || p.cliCommand || p.type };
  }
  const usable = p.apiKeys.filter((k) => k.enabled && k.hasKey);
  if (usable.length === 0) return { dot: 'err', text: 'Chưa dán key' };
  const ready = usable.filter((k) => !(state.health[`${p.id}::${k.id}`]?.cooldownRemainingSec > 0));
  if (ready.length === 0) return { dot: 'cool', text: 'Đang cooldown' };
  const m = p.models || {};
  const uniqModels = [...new Set([m.fast, m.balanced, m.heavy].filter(Boolean))];
  return {
    dot: 'ok',
    text: `${ready.length}/${usable.length} key · ${uniqModels.length > 1 ? `${uniqModels.length} model` : uniqModels[0] || p.model}`,
  };
}

function renderMiniQueue() {
  if (!state.config) return;
  const wrap = document.getElementById('miniQueueList');
  const routing = state.config.routing;
  const enabled = (state.config.providers || []).filter((p) => {
    if (!p.enabled) return false;
    return CLI_TYPES.has(p.type) || p.apiKeys.some((k) => k.enabled && k.hasKey);
  });

  if (enabled.length === 0) {
    wrap.innerHTML = `<div class="empty">Chưa có nguồn nào sẵn sàng. Vào <b>Nguồn &amp; Key</b> để dán key hoặc bật CLI.</div>`;
    return;
  }

  wrap.innerHTML = enabled
    .slice(0, 6)
    .map((p, idx) => {
      const hs = getProviderHealthSummary(p);
      const isPinned = routing.mode === 'manual' && routing.pinnedProviderId === p.id;
      return `
        <div class="mini-row ${isPinned ? 'is-pinned' : ''}">
          <div class="mini-row-left">
            <span class="mini-dot ${hs.dot === 'ok' ? '' : hs.dot}"></span>
            <div class="mini-info">
              <span class="mini-name">${idx + 1}. ${esc(p.name)}</span>
              <span class="mini-sub">${esc(hs.text)}${p.isMainFallback ? ' · Dự phòng cuối' : ''}</span>
            </div>
          </div>
          <button class="mini-icon" data-quick-pin="${esc(p.id)}" title="Đổi ngay sang nguồn này">${isPinned ? '📌 Đang ghim' : 'Dùng ngay'}</button>
        </div>
      `;
    })
    .join('');
}

function renderProviders() {
  if (!state.config) return;
  const wrap = document.getElementById('providerList');
  const providers = state.config.providers || [];
  const routing = state.config.routing;

  if (providers.length === 0) {
    wrap.innerHTML = `<div class="empty">Chưa có nguồn nào. Bấm "+ Thêm nguồn mới".</div>`;
    return;
  }

  wrap.innerHTML = providers
    .map((p, idx) => {
      const isCli = CLI_TYPES.has(p.type);
      const isPinned = routing.mode === 'manual' && routing.pinnedProviderId === p.id;
      const m = p.models || {};

      let keysHtml = '';
      if (isCli) {
        const h = state.health[`${p.id}::cli`];
        const cls = h?.cooldownRemainingSec > 0 ? 'k-cool' : h?.status === 'error' ? 'k-err' : 'k-ok';
        const txt = h?.cooldownRemainingSec > 0 ? `Chờ ${h.cooldownRemainingSec}s` : 'Sẵn sàng';
        keysHtml = `<span class="key-pill ${cls}">🖥 ${esc(p.cliCommand || p.type)} · ${txt}</span>`;
      } else if (!p.apiKeys.length) {
        keysHtml = `<span class="key-pill k-empty">Chưa có key — bấm ✎ để dán</span>`;
      } else {
        keysHtml = p.apiKeys
          .map((k) => {
            if (!k.hasKey) return `<span class="key-pill k-empty">${esc(k.label)}: trống</span>`;
            const h = state.health[`${p.id}::${k.id}`];
            let cls = 'k-ok';
            let st = h?.successCount ? `✓${h.successCount}` : 'OK';
            if (!k.enabled) { cls = 'k-empty'; st = 'Tắt'; }
            else if (h?.cooldownRemainingSec > 0) {
              cls = h.errorCategory === 'auth_error' ? 'k-err' : 'k-cool';
              st = `${h.cooldownRemainingSec}s`;
            }
            return `<span class="key-pill ${cls}" title="${esc(h?.lastError || k.maskedKey)}">${esc(k.label)} · ${st}</span>`;
          })
          .join('');
      }

      const tiersHtml = !isCli
        ? `<div class="prov-tiers">
            <span class="tier-pill">⚡ ${esc(m.fast || '-')}</span>
            <span class="tier-pill">⚖️ ${esc(m.balanced || p.model || '-')}</span>
            <span class="tier-pill">🔥 ${esc(m.heavy || '-')}</span>
          </div>`
        : '';

      return `
        <div class="prov-card ${!p.enabled ? 'is-disabled' : ''} ${isPinned ? 'is-pinned' : ''}">
          <div class="prov-head">
            <div class="prov-title">
              <span class="rank-num">#${idx + 1}</span>
              <span class="prov-name">${esc(p.name)}</span>
              ${p.isMainFallback ? `<span class="quota-tag tag-main">Sau cùng</span>` : ''}
            </div>
            <div class="prov-actions">
              <button class="mini-icon" data-act="up" data-id="${esc(p.id)}" ${idx === 0 ? 'disabled' : ''}>↑</button>
              <button class="mini-icon" data-act="down" data-id="${esc(p.id)}" ${idx === providers.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="mini-icon" data-act="test" data-id="${esc(p.id)}">⚡</button>
              <button class="mini-icon" data-act="toggle" data-id="${esc(p.id)}">${p.enabled ? '🟢' : '⚪'}</button>
              <button class="mini-icon" data-act="edit" data-id="${esc(p.id)}">✎</button>
            </div>
          </div>
          ${tiersHtml}
          <div class="key-pills">${keysHtml}</div>
        </div>
      `;
    })
    .join('');
}

function renderActivity() {
  // Active streams
  const streamWrap = document.getElementById('activeStreamsContainer');
  const running = Array.from(state.activeRequests.values());
  if (running.length === 0) {
    streamWrap.innerHTML = `<div class="empty">Chưa có agent nào đang chạy.</div>`;
  } else {
    streamWrap.innerHTML = running
      .map(
        (r) => `
        <div class="log-card" style="border-color:var(--accent)">
          <div class="log-top">
            <strong>${esc(r.label)} · ${esc(r.activeModel || '...')}</strong>
            <span class="quota-tag tag-running">● Live</span>
          </div>
          <div class="log-sub">${esc(r.activeProviderName)} ${r.activeKeyLabel ? `· ${esc(r.activeKeyLabel)}` : ''}</div>
          <pre class="code-box" id="live-req-${esc(r.id)}" style="margin-top:8px;">${esc(r.streamText || 'Đang chờ...')}</pre>
        </div>`
      )
      .join('');
  }

  // History
  const histWrap = document.getElementById('historyList');
  if (!state.history.length) {
    histWrap.innerHTML = `<div class="empty">Chưa có lịch sử request nào.</div>`;
  } else {
    histWrap.innerHTML = state.history
      .map((h) => {
        const badge =
          h.status === 'completed'
            ? `<span class="quota-tag tag-external">${(h.latencyMs / 1000).toFixed(1)}s</span>`
            : h.status === 'claude_main'
              ? `<span class="quota-tag tag-main">Acc chính</span>`
              : `<span class="quota-tag" style="background:var(--red-soft);color:var(--red)">Lỗi</span>`;
        const trail = (h.attempts || [])
          .filter((a) => a.status === 'ok' || a.status === 'failed')
          .map((a) =>
            a.status === 'ok'
              ? `<span class="trail-chip ok">✓ ${esc(a.providerName)} (${esc(a.model)})</span>`
              : `<span class="trail-chip fail" title="${esc(a.error || '')}">✕ ${esc(a.providerName)} [${esc(a.category)}]</span>`
          )
          .join(' → ');
        return `
          <div class="log-card">
            <div class="log-top">
              <strong>${esc(h.activeModel || h.activeProviderName || h.label)}</strong>
              ${badge}
            </div>
            <div class="log-sub">${esc(h.activeProviderName)} · ${fmtTime(h.finishedAt || h.startedAt)}</div>
            <div class="log-sub" style="margin-top:3px;">${esc(h.promptPreview)}</div>
            ${trail ? `<div class="trail">${trail}</div>` : ''}
          </div>`;
      })
      .join('');
  }

  // Saved outputs
  const outWrap = document.getElementById('savedOutputsList');
  if (!state.savedOutputs.length) {
    outWrap.innerHTML = `<div class="empty">Khi bật "Tiết kiệm quota bài dài", các bài viết dài sẽ hiện đầy đủ ở đây để bạn đọc &amp; copy.</div>`;
  } else {
    outWrap.innerHTML = state.savedOutputs
      .map(
        (o) => `
        <div class="log-card">
          <div class="log-top">
            <strong>${esc(o.title)}</strong>
            <button class="btn btn-primary btn-sm" data-view-output="${esc(o.id)}">Đọc &amp; Copy</button>
          </div>
          <div class="log-sub">${esc(o.providerName)} · ${esc(o.model)} · ${fmtCompact(o.charCount)} ký tự</div>
        </div>`
      )
      .join('');
  }
}

function renderAll() {
  renderHero();
  renderControls();
  renderMiniQueue();
  renderProviders();
  renderActivity();
}

// ---------- SSE ----------
function connectSse() {
  const isMini = new URLSearchParams(window.location.search).get('mini') === '1';
  const es = new EventSource(isMini ? '/api/events?mini=1' : '/api/events');
  es.addEventListener('snapshot', (e) => {
    const snap = JSON.parse(e.data);
    state.config = snap.config;
    state.health = snap.health || {};
    state.lastActive = snap.lastActive;
    state.stats = snap.stats || {};
    state.history = snap.history || [];
    state.savedOutputs = snap.savedOutputs || [];
    state.activeRequests.clear();
    for (const r of snap.activeRequests || []) state.activeRequests.set(r.id, r);
    renderAll();
  });
  es.addEventListener('config_updated', (e) => {
    state.config = JSON.parse(e.data).config;
    renderHero();
    renderControls();
    renderMiniQueue();
    renderProviders();
  });
  es.addEventListener('health', (e) => {
    const d = JSON.parse(e.data);
    if (d.health) state.health = d.health;
    if (d.lastActive !== undefined) state.lastActive = d.lastActive;
    if (d.stats) state.stats = d.stats;
    renderHero();
    renderMiniQueue();
    renderProviders();
  });
  es.addEventListener('request_start', (e) => {
    const d = JSON.parse(e.data);
    state.activeRequests.set(d.request.id, d.request);
    if (d.stats) state.stats = d.stats;
    renderHero();
    renderActivity();
  });
  es.addEventListener('request_update', (e) => {
    const d = JSON.parse(e.data);
    state.activeRequests.set(d.request.id, d.request);
    if (d.stats) state.stats = d.stats;
    renderHero();
    renderActivity();
  });
  es.addEventListener('stream_delta', (e) => {
    const d = JSON.parse(e.data);
    const req = state.activeRequests.get(d.reqId);
    if (!req) return;
    req.streamText = (req.streamText || '') + (d.delta || '');
    const heroText = document.getElementById('heroLiveText');
    if (heroText) {
      heroText.textContent = req.streamText;
      heroText.scrollTop = heroText.scrollHeight;
    }
    const actEl = document.getElementById(`live-req-${d.reqId}`);
    if (actEl) {
      actEl.textContent = req.streamText;
      actEl.scrollTop = actEl.scrollHeight;
    }
  });
  es.addEventListener('request_finish', (e) => {
    const d = JSON.parse(e.data);
    state.activeRequests.delete(d.request.id);
    state.history.unshift(d.request);
    if (state.history.length > 50) state.history.length = 50;
    if (d.lastActive !== undefined) state.lastActive = d.lastActive;
    if (d.stats) state.stats = d.stats;
    renderHero();
    renderMiniQueue();
    renderActivity();
  });
  es.addEventListener('output_saved', (e) => {
    state.savedOutputs.unshift(JSON.parse(e.data).output);
    renderActivity();
  });
}

setInterval(() => {
  let dirty = false;
  for (const h of Object.values(state.health)) {
    if (h.cooldownRemainingSec > 0) {
      h.cooldownRemainingSec = Math.max(0, h.cooldownRemainingSec - 1);
      dirty = true;
    }
  }
  if (dirty) {
    renderMiniQueue();
    renderProviders();
  }
}, 1000);

// ---------- Controls Binding ----------

let isPinnedOnTop = new URLSearchParams(window.location.search).get('mini') === '1';
if (isPinnedOnTop) {
  document.getElementById('btnPinOnTop').classList.add('is-on');
}
document.getElementById('btnPinOnTop').onclick = async () => {
  isPinnedOnTop = !isPinnedOnTop;
  await api('/api/pin-window', 'POST', { topMost: isPinnedOnTop });
  document.getElementById('btnPinOnTop').classList.toggle('is-on', isPinnedOnTop);
  toast(isPinnedOnTop ? 'Đã ghim Widget luôn nổi trên cùng!' : 'Đã bỏ ghim nổi trên cùng', 'ok');
};

document.getElementById('btnPopMini').onclick = async () => {
  await api('/api/open-dashboard', 'POST', { force: true });
  toast('Đã mở cửa sổ mini riêng đặt cạnh Claude!', 'ok');
};

document.querySelectorAll('#modeSegmented .seg-item, #mainChoice').forEach((b) => {
  b.onclick = async () => {
    const mode = b.dataset.mode;
    const patch = { mode };
    if (mode === 'manual' && !state.config?.routing?.pinnedProviderId && state.config?.providers?.length) {
      patch.pinnedProviderId = state.config.providers[0].id;
    }
    if (mode === 'auto' || mode === 'round_robin') {
      patch.pinnedProviderId = '';
      patch.pinnedModel = '';
    }
    await api('/api/routing', 'PATCH', patch);
    toast(`Chế độ: ${b.textContent.trim()}`, 'ok');
  };
});

document.querySelectorAll('#tierSegmented .seg-item').forEach((b) => {
  b.onclick = async () => {
    await api('/api/routing', 'PATCH', { tierMode: b.dataset.tier, pinnedModel: '' });
    toast(`Mức Model: ${b.textContent.trim()}`, 'ok');
  };
});

document.getElementById('quickModelPicker').onchange = async (e) => {
  const val = e.target.value;
  if (val === 'AUTO') {
    await api('/api/routing', 'PATCH', { mode: 'auto', pinnedProviderId: '', pinnedModel: '' });
    toast('Đã chuyển về Tự động theo hàng đợi & độ khó', 'ok');
    return;
  }
  const [providerId, model] = val.split('::');
  await api('/api/routing', 'PATCH', {
    mode: 'manual',
    pinnedProviderId: providerId,
    pinnedModel: model || '',
  });
  toast(`Đã đổi ngay sang: ${model || providerId}`, 'ok');
};

document.getElementById('chkEconomy').onchange = async (e) => {
  await api('/api/routing', 'PATCH', { outputMode: e.target.checked ? 'economy' : 'full' });
  toast(e.target.checked ? 'Đã bật Tiết kiệm quota bài dài' : 'Đã chuyển về Trả đầy đủ', 'ok');
};

document.getElementById('chkAutoPopup').onchange = async (e) => {
  await api('/api/routing', 'PATCH', { autoOpenDashboard: e.target.checked });
  toast(e.target.checked ? 'Sẽ tự bật Widget khi mở Claude Desktop' : 'Đã tắt tự bật Widget', 'ok');
};

document.getElementById('miniQueueList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-quick-pin]');
  if (!btn) return;
  const id = btn.dataset.quickPin;
  const p = state.config?.providers?.find((x) => x.id === id);
  await api('/api/routing', 'PATCH', { mode: 'manual', pinnedProviderId: id, pinnedModel: '' });
  toast(`Đang ghim: ${p?.name || id}`, 'ok');
});

document.getElementById('btnResetAllCooldown').onclick = async () => {
  await api('/api/cooldown/clear', 'POST', {});
  toast('Đã xoá toàn bộ cooldown!', 'ok');
};

// ---------- Provider Modal CRUD ----------

let editingKeyRows = [];

function renderKeyRows() {
  document.getElementById('fKeyRows').innerHTML = editingKeyRows
    .map(
      (k, idx) => `
      <div class="key-row" data-kidx="${idx}">
        <input type="text" class="k-label" value="${esc(k.label)}" placeholder="Key #${idx + 1}" />
        <input type="password" class="k-secret" value="${esc(k.newKey || '')}" placeholder="${k.hasKey ? `${esc(k.maskedKey)} (giữ nguyên)` : 'Dán API key...'}" />
        <input type="checkbox" class="k-enabled" ${k.enabled !== false ? 'checked' : ''} title="Bật key" />
        <button type="button" class="mini-icon k-del">✕</button>
      </div>`
    )
    .join('');
}

function syncKeyRows() {
  document.querySelectorAll('#fKeyRows .key-row').forEach((row) => {
    const idx = Number(row.dataset.kidx);
    if (!editingKeyRows[idx]) return;
    editingKeyRows[idx].label = row.querySelector('.k-label').value.trim() || `Key #${idx + 1}`;
    editingKeyRows[idx].newKey = row.querySelector('.k-secret').value.trim();
    editingKeyRows[idx].enabled = row.querySelector('.k-enabled').checked;
  });
}

function updateModalVisibility() {
  const type = document.getElementById('fType').value;
  const isCli = CLI_TYPES.has(type);
  const hasId = Boolean(document.getElementById('fId').value);
  document.getElementById('fBaseUrlWrap').classList.toggle('hidden', isCli);
  document.getElementById('fCliWrap').classList.toggle('hidden', !isCli);
  document.getElementById('fKeysSection').classList.toggle('hidden', isCli);
  document.getElementById('btnFetchModels').classList.toggle('hidden', isCli || !hasId);
}

function fillModelDatalist(models) {
  document.getElementById('modelSuggestionsList').innerHTML = (models || [])
    .map((m) => `<option value="${esc(m)}"></option>`)
    .join('');
}

function openProviderModal(p = null) {
  document.getElementById('modalTitle').textContent = p ? `Sửa: ${p.name}` : 'Thêm nguồn mới';
  document.getElementById('fId').value = p?.id || '';
  document.getElementById('fName').value = p?.name || '';
  document.getElementById('fType').value = p?.type || 'openai-compat';
  document.getElementById('fBaseUrl').value = p?.baseUrl || '';
  document.getElementById('fModelFast').value = p?.models?.fast || '';
  document.getElementById('fModelBalanced').value = p?.models?.balanced || p?.model || '';
  document.getElementById('fModelHeavy').value = p?.models?.heavy || '';
  document.getElementById('fCliCommand').value = p?.cliCommand || '';
  document.getElementById('fCliArgs').value = (p?.cliArgs || []).join(', ');
  document.getElementById('fKeyStrategy').value = p?.keyStrategy || 'round-robin';
  document.getElementById('fEnabled').checked = p ? p.enabled !== false : true;
  document.getElementById('fIsMainFallback').checked = Boolean(p?.isMainFallback);
  document.getElementById('fBulkKeys').value = '';
  document.getElementById('btnDeleteProvider').classList.toggle('hidden', !p);
  fillModelDatalist(p?.availableModels || []);

  editingKeyRows = (p?.apiKeys || []).map((k) => ({
    id: k.id,
    label: k.label,
    hasKey: k.hasKey,
    maskedKey: k.maskedKey,
    enabled: k.enabled,
    newKey: '',
  }));
  if (!editingKeyRows.length) {
    editingKeyRows.push({ id: '', label: 'Key #1', hasKey: false, maskedKey: '', enabled: true, newKey: '' });
  }
  renderKeyRows();
  updateModalVisibility();
  document.getElementById('providerModal').classList.remove('hidden');
}

function closeProviderModal() {
  document.getElementById('providerModal').classList.add('hidden');
}

document.getElementById('btnAddProvider').onclick = () => openProviderModal(null);
document.getElementById('btnCloseModal').onclick = closeProviderModal;
document.getElementById('btnCancelModal').onclick = closeProviderModal;
document.getElementById('fType').onchange = updateModalVisibility;

document.getElementById('btnAddKeyRow').onclick = () => {
  syncKeyRows();
  editingKeyRows.push({ id: '', label: `Key #${editingKeyRows.length + 1}`, hasKey: false, maskedKey: '', enabled: true, newKey: '' });
  renderKeyRows();
};

document.getElementById('fKeyRows').addEventListener('click', (e) => {
  if (e.target.classList.contains('k-del')) {
    syncKeyRows();
    editingKeyRows.splice(Number(e.target.closest('.key-row').dataset.kidx), 1);
    renderKeyRows();
  }
});

document.querySelectorAll('.preset-bar .chip').forEach((chip) => {
  chip.onclick = () => {
    const pr = PRESETS[chip.dataset.preset];
    if (!pr) return;
    document.getElementById('fName').value = pr.name;
    document.getElementById('fType').value = pr.type;
    document.getElementById('fBaseUrl').value = pr.baseUrl || '';
    document.getElementById('fModelFast').value = pr.models?.fast || '';
    document.getElementById('fModelBalanced').value = pr.models?.balanced || '';
    document.getElementById('fModelHeavy').value = pr.models?.heavy || '';
    document.getElementById('fCliCommand').value = pr.cliCommand || '';
    document.getElementById('fIsMainFallback').checked = Boolean(pr.isMainFallback);
    updateModalVisibility();
  };
});

document.getElementById('btnFetchModels').onclick = async () => {
  const id = document.getElementById('fId').value;
  if (!id) return;
  const btn = document.getElementById('btnFetchModels');
  btn.textContent = 'Đang tải...';
  try {
    const res = await api('/api/providers/models', 'POST', { providerId: id });
    fillModelDatalist(res.models);
    toast(`Đã tải ${res.models.length} model — bấm vào ô Nhẹ/Vừa/Nặng để chọn!`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.textContent = '↻ Tải DS Model từ API';
  }
};

document.getElementById('providerForm').onsubmit = async (e) => {
  e.preventDefault();
  syncKeyRows();

  const bulkLines = document.getElementById('fBulkKeys').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const apiKeys = editingKeyRows
    .filter((k) => k.newKey || k.hasKey)
    .map((k) => ({
      id: k.id || undefined,
      label: k.label,
      key: k.newKey || '',
      keepExisting: !k.newKey && k.hasKey,
      enabled: k.enabled !== false,
    }));
  for (const rawKey of bulkLines) {
    apiKeys.push({ label: `Key #${apiKeys.length + 1}`, key: rawKey, keepExisting: false, enabled: true });
  }

  const mFast = document.getElementById('fModelFast').value.trim();
  const mBalanced = document.getElementById('fModelBalanced').value.trim();
  const mHeavy = document.getElementById('fModelHeavy').value.trim();
  const cliArgsRaw = document.getElementById('fCliArgs').value.trim();

  const payload = {
    id: document.getElementById('fId').value || undefined,
    name: document.getElementById('fName').value.trim(),
    type: document.getElementById('fType').value,
    baseUrl: document.getElementById('fBaseUrl').value.trim(),
    model: mBalanced || mFast || mHeavy,
    models: { fast: mFast, balanced: mBalanced, heavy: mHeavy },
    cliCommand: document.getElementById('fCliCommand').value.trim(),
    cliArgs: cliArgsRaw ? cliArgsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    keyStrategy: document.getElementById('fKeyStrategy').value,
    enabled: document.getElementById('fEnabled').checked,
    isMainFallback: document.getElementById('fIsMainFallback').checked,
    apiKeys,
  };

  try {
    await api('/api/providers', 'POST', payload);
    closeProviderModal();
    toast(`Đã lưu "${payload.name}"`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
};

document.getElementById('btnDeleteProvider').onclick = async () => {
  const id = document.getElementById('fId').value;
  if (!id || !confirm('Xoá nguồn này?')) return;
  await api(`/api/providers/${encodeURIComponent(id)}`, 'DELETE');
  closeProviderModal();
  toast('Đã xoá nguồn', 'ok');
};

document.getElementById('providerList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  const providers = state.config?.providers || [];
  const idx = providers.findIndex((p) => p.id === id);
  if (idx < 0) return;

  try {
    if (act === 'edit') openProviderModal(providers[idx]);
    else if (act === 'toggle') {
      await api('/api/providers', 'POST', { id, enabled: !providers[idx].enabled });
    } else if (act === 'up' || act === 'down') {
      const ids = providers.map((p) => p.id);
      const swap = act === 'up' ? idx - 1 : idx + 1;
      if (swap < 0 || swap >= ids.length) return;
      [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
      await api('/api/providers/reorder', 'PUT', { orderedIds: ids });
    } else if (act === 'test') {
      btn.disabled = true;
      btn.textContent = '…';
      try {
        const res = await api('/api/test', 'POST', { providerId: id });
        toast(`✓ ${res.providerName} (${res.model}) OK trong ${(res.latencyMs / 1000).toFixed(1)}s`, 'ok');
      } finally {
        btn.disabled = false;
        btn.textContent = '⚡';
      }
    }
  } catch (err) {
    toast(err.message, 'err');
  }
});

// Playground & Copy
document.getElementById('btnPgSingle').onclick = async () => {
  const prompt = document.getElementById('pgPrompt').value.trim() || 'Giới thiệu ngắn gọn về bạn bằng tiếng Việt.';
  const out = document.getElementById('pgResult');
  out.classList.remove('hidden');
  out.textContent = 'Đang chạy...';
  try {
    const d = await api('/api/playground', 'POST', { prompt });
    const r = d.result;
    out.textContent = r.useClaudeMain
      ? `[Claude chính] ${r.reason}`
      : `[${r.provider.name} · ${r.model} · ${(r.latencyMs / 1000).toFixed(1)}s]\n\n${r.text}`;
  } catch (err) {
    out.textContent = `Lỗi: ${err.message}`;
  }
};

document.getElementById('btnPgParallel').onclick = async () => {
  const topic = document.getElementById('pgPrompt').value.trim() || 'làm kênh TikTok bán hàng';
  const out = document.getElementById('pgResult');
  out.classList.remove('hidden');
  out.textContent = 'Đang chạy song song 2 Agent...';
  try {
    const d = await api('/api/playground', 'POST', {
      tasks: [
        { label: 'Agent 1 (Cơ hội)', prompt: `Nêu 3 cơ hội ngắn gọn: ${topic}` },
        { label: 'Agent 2 (Rủi ro)', prompt: `Nêu 3 rủi ro ngắn gọn: ${topic}` },
      ],
    });
    out.textContent = d.results
      .map((r) => (r.ok ? `=== ${r.label} [${r.model}] ===\n${r.text}` : `=== ${r.label} [LỖI] ===\n${r.error}`))
      .join('\n\n');
  } catch (err) {
    out.textContent = `Lỗi: ${err.message}`;
  }
};

document.getElementById('btnCopyPrompt').onclick = async () => {
  await navigator.clipboard.writeText(document.getElementById('claudePromptSnippet').textContent);
  toast('Đã copy lệnh Claude Desktop!', 'ok');
};

document.getElementById('btnCopyClaudeCode').onclick = async () => {
  await navigator.clipboard.writeText(document.getElementById('claudeCodeSnippet').textContent);
  toast('Đã copy lệnh PowerShell!', 'ok');
};

// Full Output Modal
let fullOutputCache = '';
document.getElementById('savedOutputsList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-view-output]');
  if (!btn) return;
  const out = await api(`/api/outputs/${encodeURIComponent(btn.dataset.viewOutput)}`);
  fullOutputCache = out.text || '';
  document.getElementById('outputModalTitle').textContent = out.title || out.id;
  document.getElementById('outputModalText').textContent = fullOutputCache;
  document.getElementById('outputModal').classList.remove('hidden');
});
document.getElementById('btnCloseOutputModal').onclick = () => document.getElementById('outputModal').classList.add('hidden');
document.getElementById('btnCopyFullOutput').onclick = async () => {
  await navigator.clipboard.writeText(fullOutputCache);
  toast('Đã copy toàn bộ bài viết!', 'ok');
};

initTheme();
connectSse();

document.getElementById('resetLast').onclick = () => {
  if (state.history.length) localStorage.setItem('qr_reset', state.history[0].id);
  renderHero();
};
window.addEventListener('storage', e => { if (e.key === 'qr_reset') renderHero(); });
const quickForm = document.getElementById('quickSend');
const question = document.getElementById('question');
const sendQuick = document.getElementById('submitQuick');
question.onkeydown = e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  if (!e.repeat && !sendQuick.disabled) quickForm.requestSubmit();
};
quickForm.onsubmit = async e => {
  e.preventDefault();
  const prompt = question.value.trim();
  if (!prompt || sendQuick.disabled) return;
  const out = document.getElementById('quickReply');
  out.hidden = false;
  sendQuick.disabled = true;
  out.textContent = 'Đang gửi…';
  try {
    const {result} = await api('/api/playground', 'POST', {prompt});
    out.textContent = result.useClaudeMain ? result.reason : result.text;
    if (!result.useClaudeMain && question.value.trim() === prompt) question.value = '';
  } catch (err) { out.textContent = err.message; }
  finally { sendQuick.disabled = false; }
};
