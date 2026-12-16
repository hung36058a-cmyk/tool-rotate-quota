const CLI_TYPES = new Set(['gemini-cli', 'codex-cli', 'agy-cli', 'deepseek-harness']);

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
  'chatgpt-business': {
    name: 'ChatGPT Business (3 seats)',
    type: 'codex-cli',
    baseUrl: '',
    cliCommand: 'codex',
    models: { fast: '', balanced: '', heavy: '' },
    keyStrategy: 'round-robin',
    rotation: { mode: 'round-robin', intervalSec: 300, perRequests: 5 },
    antiBan: { enabled: true, minIntervalMs: 4000, maxIntervalMs: 9000, maxRpm: 15 },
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
  connected: false,
  stats: {},
  activeRequests: new Map(),
  latest: null,
  output: null,
};

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
    headers: body ? { 'Content-Type': 'application/json', ...(url === '/api/claude' ? { 'X-Router-Action': 'repair' } : {}) } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404 && url === '/api/claude') {
    // Static assets update immediately, while an older Node process may still own the port.
    return { legacy: true, profiles: [], codexModels: [] };
  }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function renderProviders() {
  if (!state.config) return;
  const wrap = document.getElementById('providerList');
  const providers = state.config.providers || [];
  const routing = state.config.routing;

  if (providers.length === 0) {
    wrap.innerHTML = `<div class="empty">Chưa có nguồn nào. Bấm "+ Thêm provider".</div>`;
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
        const txt = h?.cooldownRemainingSec > 0 ? `Chờ ${h.cooldownRemainingSec}s` : h?.successCount ? 'Đã chạy' : 'Chưa thử';
        keysHtml = `<span class="key-pill ${cls}">🖥 ${esc(p.cliCommand || p.type)} · ${txt}</span>`;
      } else if (!p.apiKeys.length) {
        keysHtml = `<span class="key-pill k-empty">Chưa có key — bấm Sửa để dán</span>`;
      } else {
        keysHtml = p.apiKeys
          .map((k) => {
            if (!k.hasKey) return `<span class="key-pill k-empty">${esc(k.label)}: trống</span>`;
            const h = state.health[`${p.id}::${k.id}`];
            let cls = 'k-ok';
            let st = h?.successCount ? `✓${h.successCount}` : 'Chưa thử';
            if (!k.enabled) { cls = 'k-empty'; st = 'Tắt'; }
            else if (h?.cooldownRemainingSec > 0) {
              cls = h.errorCategory === 'auth_error' ? 'k-err' : 'k-cool';
              st = `${h.cooldownRemainingSec}s`;
            }
            return `<span class="key-pill ${cls}" title="${esc(h?.lastError || k.maskedKey)}">${esc(k.label)} · ${st}</span>`;
          })
          .join('');
      }

      if (allKeysOff(p)) keysHtml += '<span class="key-pill k-err">Tất cả key đang tắt. Chọn Sửa → Bật key.</span>';
      const tiersHtml = !isCli || Object.values(m).some(Boolean)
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
              <button class="mini-icon" title="Thử provider" data-act="test" data-id="${esc(p.id)}">⚡</button>
              <button class="mini-icon" title="Bật hoặc tắt" data-act="toggle" data-id="${esc(p.id)}">${p.enabled ? '🟢' : '⚪'}</button>
              <button class="chip" title="Sửa provider" data-act="edit" data-id="${esc(p.id)}">Sửa</button>
              <button class="chip" title="Xóa provider" data-act="delete" data-id="${esc(p.id)}">Xóa</button>
            </div>
          </div>
          <div class="hint">${esc(p.type)}${!isCli && p.baseUrl ? ' · ' + esc(p.baseUrl) : ''}</div>
          ${tiersHtml}
          <div class="key-pills">${keysHtml}</div>
        </div>
      `;
    })
    .join('');
}

// ---------- Provider Modal CRUD ----------

let editingKeyRows = [];

function allKeysOff(provider) {
  return !CLI_TYPES.has(provider.type) && provider.apiKeys.some(k => k.hasKey)
    && !provider.apiKeys.some(k => k.hasKey && k.enabled);
}

function renderKeyRows() {
  document.getElementById('fKeyRows').innerHTML = editingKeyRows
    .map(
      (k, idx) => `
      <div class="key-row" data-kidx="${idx}">
        <input type="text" class="k-label" value="${esc(k.label)}" placeholder="Key #${idx + 1}" />
        <input type="password" class="k-secret" value="${esc(k.newKey || '')}" placeholder="${k.hasKey ? `${esc(k.maskedKey)} (giữ nguyên)` : 'Dán API key...'}" />
        <label class="check-item"><input type="checkbox" class="k-enabled" ${k.enabled !== false ? 'checked' : ''} />Bật key</label>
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

const apiDefaults = {
  'openai-compat': [PRESETS.openai.baseUrl, '/chat/completions'],
  'anthropic-api': [PRESETS['anthropic-multi'].baseUrl, '/v1/messages'],
  'gemini-api': [PRESETS['gemini-api'].baseUrl, '/models/{model}:generateContent'],
};

function normalizeApiBase(type, value) {
  const base = value.trim().replace(/\/+$/, '');
  if (type === 'anthropic-api') return base.replace(/\/v1(?:\/messages)?$/, '');
  if (type === 'openai-compat') return base.replace(/\/chat\/completions$/, '');
  return base;
}

function previewUrl() {
  const type = $('fType').value;
  const input = $('fBaseUrl');
  const preview = $('urlPreview');
  input.disabled = preview.hidden = CLI_TYPES.has(type);
  input.setCustomValidity('');
  if (input.disabled) return;
  const [fallback, suffix] = apiDefaults[type];
  input.placeholder = fallback;
  const base = normalizeApiBase(type, input.value.trim() || fallback);
  try {
    const url = new URL(base);
    if (!/^https?:\/\//i.test(base) || url.username || url.password || /[?#]/.test(base)) throw new Error();
    preview.textContent = 'Gửi tới ' + base + suffix;
  } catch {
    preview.textContent = 'Nhập URL http hoặc https, không kèm mật khẩu, tham số hay API key.';
    input.setCustomValidity(preview.textContent);
  }
}

function updateModalVisibility() {
  previewUrl();
  const type = document.getElementById('fType').value;
  const isCli = CLI_TYPES.has(type);
  const hasId = Boolean(document.getElementById('fId').value);
  document.getElementById('fBaseUrlWrap').classList.toggle('hidden', isCli);
  document.getElementById('fCliWrap').classList.toggle('hidden', !isCli);
  document.getElementById('fKeysSection').classList.toggle('hidden', isCli);
  document.getElementById('btnFetchModels').classList.toggle('hidden', isCli || !hasId);
  document.getElementById('fRotateWrap').classList.toggle('hidden', isCli);
  document.getElementById('fAntiBanWrap').classList.toggle('hidden', isCli);
}

function fillModelDatalist(models) {
  document.getElementById('modelSuggestionsList').innerHTML = (models || [])
    .map((m) => `<option value="${esc(m)}"></option>`)
    .join('');
}

function openProviderModal(p = null) {
  document.getElementById('modalTitle').textContent = p ? `Sửa: ${p.name}` : 'Thêm provider';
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
  document.getElementById('fRotateMode').value = p?.rotation?.mode || 'round-robin';
  document.getElementById('fRotateEvery').value =
    p?.rotation?.mode === 'time' ? (p?.rotation?.intervalSec ?? '')
    : p?.rotation?.mode === 'requests' ? (p?.rotation?.perRequests ?? '')
    : '';
  document.getElementById('fAntiBan').checked = Boolean(p?.antiBan?.enabled);
  document.getElementById('fAntiBanMinMs').value = p?.antiBan?.minIntervalMs ?? '';
  document.getElementById('fAntiBanMaxMs').value = p?.antiBan?.maxIntervalMs ?? '';
  document.getElementById('fAntiBanRpm').value = p?.antiBan?.maxRpm ?? '';
  document.getElementById('fEnabled').checked = p ? p.enabled !== false : true;
  document.getElementById('fIsMainFallback').checked = Boolean(p?.isMainFallback);
  document.getElementById('fBulkKeys').value = '';
  document.getElementById('btnDeleteProvider').classList.toggle('hidden', !p);
  fillModelDatalist(p ? modelsFor(p) : []);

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
  document.querySelector('#providerModal .modal').scrollTop = 0;
}

function closeProviderModal() {
  document.getElementById('providerModal').classList.add('hidden');
}

document.getElementById('btnAddProvider').onclick = () => openProviderModal(null);
document.getElementById('btnCloseModal').onclick = closeProviderModal;
document.getElementById('btnCancelModal').onclick = closeProviderModal;
document.getElementById('fBaseUrl').oninput = previewUrl;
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
    document.getElementById('fKeyStrategy').value = pr.keyStrategy || 'round-robin';
    document.getElementById('fRotateMode').value = pr.rotation?.mode || 'round-robin';
    document.getElementById('fRotateEvery').value =
      pr.rotation?.mode === 'time' ? (pr.rotation?.intervalSec ?? '')
      : pr.rotation?.mode === 'requests' ? (pr.rotation?.perRequests ?? '')
      : '';
    document.getElementById('fAntiBan').checked = Boolean(pr.antiBan?.enabled);
    document.getElementById('fAntiBanMinMs').value = pr.antiBan?.minIntervalMs ?? '';
    document.getElementById('fAntiBanMaxMs').value = pr.antiBan?.maxIntervalMs ?? '';
    document.getElementById('fAntiBanRpm').value = pr.antiBan?.maxRpm ?? '';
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
    rotation: {
      mode: document.getElementById('fRotateMode').value,
      intervalSec: Number(document.getElementById('fRotateEvery').value) || 300,
      perRequests: Number(document.getElementById('fRotateEvery').value) || 5,
    },
    antiBan: {
      enabled: document.getElementById('fAntiBan').checked,
      minIntervalMs: Number(document.getElementById('fAntiBanMinMs').value) || 0,
      maxIntervalMs: Number(document.getElementById('fAntiBanMaxMs').value) || 0,
      maxRpm: Number(document.getElementById('fAntiBanRpm').value) || 0,
    },
    enabled: document.getElementById('fEnabled').checked,
    isMainFallback: document.getElementById('fIsMainFallback').checked,
    apiKeys,
  };

  const previous = state.config.providers.find(p => p.id === payload.id);
  if (!CLI_TYPES.has(payload.type)) {
    payload.baseUrl = normalizeApiBase(payload.type, payload.baseUrl);
    const target = payload.baseUrl || apiDefaults[payload.type][0];
    const oldTarget = previous?.baseUrl || apiDefaults[previous?.type]?.[0];
    if (previous && (previous.type !== payload.type || oldTarget !== target)) {
      payload.availableModels = [];
      if (apiKeys.some(k => k.keepExisting) && !confirm('Tiếp tục dùng key đã lưu với ' + target + '?')) return;
    }
  }
  try {
    await api('/api/providers', 'POST', payload);
    closeProviderModal();
    toast(`Đã lưu "${payload.name}"`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
};

async function deleteProvider(id) {
  const provider = state.config.providers.find(p => p.id === id);
  if (!provider || !confirm(`Xóa “${provider.name}” và các key đã lưu khỏi Quota Router?`)) return;
  try {
    await api(`/api/providers/${encodeURIComponent(id)}`, 'DELETE');
    if ($('fId').value === id) closeProviderModal();
    toast('Đã xóa ' + provider.name, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}
document.getElementById('btnDeleteProvider').onclick = () => deleteProvider($('fId').value);

document.getElementById('providerList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  const providers = state.config?.providers || [];
  const idx = providers.findIndex((p) => p.id === id);
  if (idx < 0) return;

  try {
    if (act === 'edit') openProviderModal(providers[idx]);
    else if (act === 'delete') await deleteProvider(id);
    else if (act === 'toggle') {
      await api('/api/providers', 'POST', { id, enabled: !providers[idx].enabled });
    } else if (act === 'up' || act === 'down') {
      const ids = providers.map((p) => p.id);
      const swap = act === 'up' ? idx - 1 : idx + 1;
      if (swap < 0 || swap >= ids.length) return;
      [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
      await api('/api/providers/reorder', 'PUT', { orderedIds: ids });
    } else if (act === 'test') {
      if (allKeysOff(providers[idx])) {
        openProviderModal(providers[idx]);
        $('fKeyRows').querySelector('.k-enabled')?.focus();
        toast('Hãy chọn Bật key rồi lưu lại để thử.', 'err');
        return;
      }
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


const $ = id => document.getElementById(id);
const mini = new URLSearchParams(location.search).get('mini') === '1';
const number = n => Number(n || 0).toLocaleString('vi-VN');
const error = err => toast(err.message, 'err');
const isConfigured = p => CLI_TYPES.has(p.type) || p.apiKeys.some(k => k.enabled && k.hasKey);
let scanResult, scanId = 0;

function setView(name) {
  for (const tab of document.querySelectorAll('[data-view]')) {
    const selected = tab.dataset.view === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-pressed', selected);
    $(tab.dataset.view).hidden = !selected;
  }
}

document.querySelectorAll('[data-view]').forEach(tab => tab.onclick = () => setView(tab.dataset.view));
if (location.hash === '#providers') setView('providers');
if (mini) {
  document.title = 'Quota Router Mini';
  $('window').textContent = '−';
  $('window').title = 'Thu nhỏ popup';
  $('window').setAttribute('aria-label', 'Thu nhỏ popup');
}
$('window').onclick = () => api(mini ? '/api/minimize' : '/api/open-dashboard', 'POST', { force: true })
  .then(r => { if (!r.ok) toast('Không điều khiển được cửa sổ.', 'err'); }).catch(error);
$('btnResetAllCooldown').onclick = () => api('/api/cooldown/clear', 'POST', {}).catch(error);

function sourceOf(req) {
  if (req.source === 'shortcut') return 'Ctrl + Enter';
  if (req.source === 'dashboard-memory') return 'Popup · Trí nhớ';
  if (req.source.startsWith('mcp')) return 'MCP';
  if (req.source === 'dashboard-direct') return 'Gửi thẳng';
  if (req.source.startsWith('dashboard')) return 'Dashboard';
  return req.source === 'proxy-anthropic' ? 'Proxy Anthropic' : 'Proxy OpenAI';
}

function usageByProvider() {
  const rows = new Map();
  for (const h of Object.values(state.health)) {
    if (!h.successCount && !h.failCount) continue;
    const p = state.config.providers.find(item => item.id === h.providerId);
    const row = rows.get(h.providerId) || { name: p?.name || h.providerId, tokens: 0, ok: 0, failed: 0 };
    row.tokens += h.totalTokens;
    row.ok += h.successCount;
    row.failed += h.failCount;
    rows.set(h.providerId, row);
  }
  $('sources').replaceChildren();
  for (const r of rows.values()) {
    const item = document.createElement('div');
    const usage = r.tokens ? number(r.tokens) + ' token' : 'Chưa có số token';
    item.textContent = r.name + ' · ' + usage + ' · ' + r.ok + ' thành công' + (r.failed ? ' · ' + r.failed + ' lỗi' : '');
    $('sources').append(item);
  }
  if (!rows.size) $('sources').textContent = 'Chưa có lượt nào.';
}

// Each copied instruction has its own reference. A dashboard send, a heartbeat
// or a previous tool invocation must never acknowledge the current instruction.
let pendingTag = sessionStorage.getItem('qrPending') || '';
let lastMcp;
let lastGateway;
function showGatewayReceipt() {
  const el = $('gatewayReceipt');
  if (!el) return;
  const r = lastGateway;
  const label = !state.connected ? 'Mất kết nối router'
    : !r ? 'Chưa thấy yêu cầu Gateway gần đây. Kết nối MCP không xác nhận dùng Gateway.'
    : r.status === 'completed' ? 'Gateway · Đã xử lý'
    : r.status === 'running' ? 'Gateway · Đang xử lý' : 'Gateway · Đã dừng';
  el.className = !state.connected || !r ? 'warn' : r.status === 'completed' ? 'ok'
    : r.status === 'running' ? 'running' : 'warn';
  el.textContent = [label, state.connected && r && fmtTime(r.finishedAt || r.startedAt),
    state.connected && r?.activeProviderName, state.connected && r?.activeModel,
    state.connected && r?.status === 'completed' && !r.usage?.inputTokens && 'Chưa xác nhận token đầu vào'].filter(Boolean).join(' · ');
}
function observeMcp(req) {
  if (req.source !== 'mcp' && req.source !== 'mcp-parallel') return;
  if (pendingTag && !req.promptPreview?.startsWith(pendingTag)) return;
  lastMcp = req;
  if (pendingTag && req.status !== 'running') {
    pendingTag = '';
    sessionStorage.removeItem('qrPending');
  }
}

function showMcpReceipt() {
  const el = $('mcpReceipt');
  const r = lastMcp;
  const ok = r?.status === 'completed';
  el.className = ok ? 'ok' : r?.status === 'running' ? 'running' : 'warn';
  if (!r) {
    el.textContent = pendingTag ? 'Chưa nhận lệnh ' + pendingTag : 'Chưa thấy lệnh xử lý qua MCP trong các lượt gần đây.';
    return;
  }
  const tag = r.promptPreview?.match(/^\[QR-[A-F0-9]{8}\]/)?.[0];
  const label = ok ? '✓ MCP' : r.status === 'running' ? 'MCP đang chạy' : 'MCP chưa hoàn tất';
  el.textContent = [label, tag, fmtTime(r.finishedAt || r.startedAt), r.activeProviderName, displayModel(r.activeModel)].filter(Boolean).join(' · ');
}

$('delegate').onclick = async () => {
  const tag = '[QR-' + crypto.randomUUID().slice(0, 8).toUpperCase() + ']';
  const instruction = 'Gọi router_think trước khi tự phân tích. Mở đầu trường prompt bằng ' + tag
    + ' rồi ghi yêu cầu bên dưới. Dùng nguồn đang ghim, không đổi cấu hình. Chỉ gửi thông tin cần thiết, không gửi bí mật. '
    + 'Nếu lỗi hay không có công cụ, chỉ báo lỗi rồi dừng. Nếu thành công, nêu mã, nguồn, model và tóm tắt tối đa 3 dòng. '
    + 'Không tự đọc lại toàn bài, không thực thi lệnh hay sửa tệp.\n\nYêu cầu của tôi:\n';
  try {
    await navigator.clipboard.writeText(instruction);
    pendingTag = tag;
    sessionStorage.setItem('qrPending', tag);
    lastMcp = null;
    showMcpReceipt();
    toast('Đã sao chép ' + tag + '. Dán vào Claude rồi thêm yêu cầu ở cuối.', 'ok');
  } catch (err) { error(err); }
};

function renderStatus() {
  showGatewayReceipt();
  quotaControls.render();
  const { connected, config, activeRequests, latest, stats } = state;
  const live = [...activeRequests.values()].at(-1);
  const next = scanResult?.next;
  const routing = config?.routing;
  const pin = config?.providers.find(p => p.id === routing.pinnedProviderId);
  $('online').textContent = connected ? 'Đang bật' : 'Mất kết nối';
  $('online').className = connected ? 'ok' : 'bad';
  $('routeLabel').textContent = live ? 'Đang dùng' : 'Lượt tiếp theo';
  $('activity').textContent = !connected ? 'Ngoại tuyến' : live ? 'Đang chạy · ' + activeRequests.size
    : !scanResult ? 'Đang quét…' : next ? 'Sẵn sàng' : 'Chưa có nguồn';
  $('activity').className = !connected || (!next && !live) ? 'warn' : live ? 'running' : 'ok';
  $('provider').textContent = !connected ? '—' : live ? live.activeProviderName || 'Đang chọn nguồn…'
    : next?.name || (scanResult ? 'Kiểm tra mục Chi tiết' : '—');
  $('model').textContent = !connected ? '—' : live ? displayModel(live.activeModel)
    : next ? displayModel(next.model) : '—';
  if (routing) {
    const manual = routing.mode === 'manual' && pin;
    $('lockRow').hidden = !manual;
    $('lock').checked = !routing.fallbackOnPinnedError;
    $('pickerLabel').textContent = manual ? 'Chọn model · ' + (routing.fallbackOnPinnedError ? 'Có dự phòng' : 'Đã khóa nguồn') : 'Chọn model';
    $('selection').textContent = routing.mode === 'manual' && pin
      ? pin.name + ' · ' + (routing.pinnedModel || 'Theo cài đặt')
      : routing.mode === 'claude_main' ? 'Claude chính' : 'Tự động theo thứ tự ưu tiên';
    $('tier').value = routing.tierMode;
  }
  showMcpReceipt();
  $('delegate').disabled = !connected || !scanResult?.live || !next || routing?.mode === 'claude_main';
  const a = latest?.usage?.inputTokens || 0;
  const b = latest?.usage?.outputTokens || 0;
  const total = stats.totalInputTokens + stats.totalOutputTokens;
  $('lastTokens').textContent = latest?.status === 'completed' && a+b ? (latest.usage.estimated ? '≈ ' : '') + number(a+b) : '—';
  $('lastTokens').title = a+b ? 'Vào ' + number(a) + ' · Ra ' + number(b) : '';
  $('totalTokens').textContent = (!total && stats.missingUsage) ? '—' : (stats.estimated ? '≈ ' : '') + number(total);
  $('usageNote').textContent = [a+b && ('Vào ' + number(a) + ' · Ra ' + number(b)), stats.estimated && '≈ Số ước tính', stats.missingUsage && 'Có lượt không báo token'].filter(Boolean).join(' · ');
  const receipt = $('receipt');
  receipt.className = '';
  if (!latest) {
    receipt.textContent = 'Chưa có lệnh nào qua router trong phiên này.';
  } else {
    const ok = latest.status === 'completed';
    const main = latest.status === 'claude_main';
    receipt.className = ok ? 'ok' : main ? 'warn' : 'bad';
    receipt.textContent = [ok ? '✓ Thành công' : main ? '⚠ Yêu cầu dùng Claude chính' : '✕ Thất bại',
      sourceOf(latest), fmtTime(latest.finishedAt), latest.activeProviderName,
      latest.activeModel && displayModel(latest.activeModel), latest.error].filter(Boolean).join(' · ');
  }
  $('readOutput').hidden = !state.output;
  $('send').disabled = state.sending || (!quotaControls.isPro() && (!connected || !scanResult || scanResult.legacy));
  $('scan').disabled = !connected || scanResult?.legacy;
  $('direct').hidden = !quotaControls.isPro() && Boolean(scanResult?.legacy);
  $('repair').disabled = !connected;
  if (!connected) $('bridge').textContent = 'Không kiểm tra được kết nối MCP.';
}

function displayModel(model) {
  return !model || CLI_TYPES.has(model) ? 'Mặc định của nguồn' : model;
}

function modelsFor(p) {
  if (p.type === 'deepseek-harness') return [];
  const cached = p.type === 'codex-cli' ? scanResult?.codexModels || [] : [];
  const { pinnedProviderId, pinnedModel } = state.config.routing;
  return [...new Set([pinnedProviderId === p.id && pinnedModel, p.model,
    ...Object.values(p.models), ...p.availableModels, ...cached].filter(Boolean))];
}

function renderModels() {
  if (!state.config) return;
  const query = $('search').value.trim().toLowerCase();
  const { routing } = state.config;
  const groups = [];
  for (const p of state.config.providers) {
    const blocked = p.isMainFallback && routing.blockMainFallback;
    const why = !p.enabled ? 'Đã tắt' : blocked ? 'Chặn dự phòng' : !isConfigured(p) ? 'Thiếu key' : '';
    const options = ['', ...modelsFor(p)].filter(m => (p.name + ' ' + m).toLowerCase().includes(query));
    if (!options.length) continue;
    const rows = options.map(m => {
      const chosen = routing.mode === 'manual' && routing.pinnedProviderId === p.id && routing.pinnedModel === m;
      return '<button class="option" data-provider="' + esc(p.id) + '" data-model="' + esc(m)
        + '" aria-pressed="' + chosen + '"' + (why ? ' disabled' : '') + '>'
        + esc(m || (CLI_TYPES.has(p.type) ? 'Mặc định CLI' : 'Theo độ khó')) + (chosen ? ' ✓' : '') + '</button>';
    });
    groups.push('<div class="group"><strong>' + esc(p.name) + (why ? ' · ' + why : '') + '</strong>' + rows.join('') + '</div>');
  }
  $('models').innerHTML = groups.join('') || 'Không tìm thấy model.';
}

async function selectRoute(patch) {
  try {
    state.config = (await api('/api/routing', 'PATCH', patch)).config;
    $('picker').open = false;
    $('search').value = '';
    renderModels();
    renderStatus();
    scan();
    toast('Đã áp dụng cho lượt tiếp theo.', 'ok');
  } catch (err) { error(err); }
}
$('models').onclick = e => {
  const btn = e.target.closest('[data-provider]');
  if (btn) selectRoute({ mode: 'manual', pinnedProviderId: btn.dataset.provider, pinnedModel: btn.dataset.model });
};
$('auto').onclick = () => selectRoute({ mode: 'auto', pinnedProviderId: '', pinnedModel: '', tierMode: 'auto' });
$('tier').onchange = e => selectRoute({ tierMode: e.target.value, pinnedModel: '' });
$('search').oninput = renderModels;
$('lock').onchange = async () => {
  const lock = $('lock').checked;
  try {
    const patch = { fallbackOnPinnedError: !lock, blockMainFallback: true };
    state.config = (await api('/api/routing', 'PATCH', patch)).config;
    toast(lock ? 'Đã khóa nguồn. Gặp lỗi sẽ dừng.' : 'Cho phép đổi sang nguồn ngoài khác.', 'ok');
  } catch (err) { error(err); }
  renderStatus();
};

const labels = {
  configured: 'đúng cấu hình', repaired: 'đã sửa', missing: 'chưa cài', mismatch: 'sai đường dẫn',
  invalid: 'file JSON lỗi', unreadable: 'không có quyền truy cập',
};
function showShortcutStatus(result) {
  $('shortcutStatus').textContent = ({
    reading: 'Đã nhận Ctrl + Enter · Đang đọc ô chat',
    review: 'Đang chờ duyệt yêu cầu trong QuotaWatch',
    sending: 'Đang gửi qua router',
    copy: 'Chờ sao chép tóm tắt vào đúng ô chat',
  })[result.shortcutPhase] || ({
    ready: 'Sẵn sàng trong Claude Desktop',
    inactive: 'Bấm vào ô chat Claude để bật phím tắt',
    offline: 'Chưa nhận tín hiệu QuotaWatch',
  })[result.shortcut] || 'Chạy Cap-nhat-Router.cmd để bật phím tắt';
}

async function scan(repair = false) {
  const id = ++scanId;
  try {
    const result = await api('/api/claude', repair ? 'POST' : 'GET', repair ? {} : null);
    if (id !== scanId || !state.connected) return;
    if (result.legacy) {
      const { routing, providers } = state.config;
      const enabled = providers.filter(p => p.enabled && isConfigured(p));
      const pinned = routing.mode === 'manual' && enabled.find(p => p.id === routing.pinnedProviderId);
      const p = pinned || enabled[0];
      if (p) result.next = { name: p.name, model: (pinned && routing.pinnedModel) || p.models[routing.tierMode] || p.model };
      scanResult = result;
      $('bridge').className = 'warn';
      $('bridge').textContent = 'Router cũ đang chạy. Mở Cap-nhat-Router.cmd để bật quét MCP và chặn tự chuyển về Claude chính.';
      $('repair').hidden = true;
      renderStatus();
      return;
    }
    const { live, profiles } = result;
    showShortcutStatus(result);
    $('useMemoryRow').hidden = !result.shortcut;
    const modelsChanged = JSON.stringify(scanResult?.codexModels) !== JSON.stringify(result.codexModels);
    const firstScan = !scanResult?.shortcut && result.shortcut;
    scanResult = result;
    if (firstScan && $('memoryPanel').open) refreshMemory().catch(error);
    const configured = profiles.some(p => ['configured', 'repaired'].includes(p.status));
    $('bridge').textContent = live ? 'MCP đang kết nối' : configured
      ? 'Đã cấu hình · Chưa thấy tín hiệu MCP' : 'Chưa kết nối MCP';
    $('bridge').className = live ? 'ok' : 'warn';
    $('profiles').textContent = profiles.map(p => p.label + ' · ' + labels[p.status]).join('\n') || 'Chưa tìm thấy Claude Desktop.';
    $('repair').hidden = live && !profiles.some(p => ['missing', 'mismatch'].includes(p.status)) && $('profiles').hidden;
    if (repair) {
      const fixed = profiles.some(p => p.status === 'repaired');
      toast(fixed || configured ? 'Hãy thoát hẳn rồi mở lại Claude Desktop để nạp MCP.' : 'Chưa kết nối được. Xem kết quả quét.', fixed ? 'ok' : 'info');
    }
    if (modelsChanged) renderModels();
    renderStatus();
  } catch (err) {
    if (id !== scanId) return;
    scanResult = null;
    $('bridge').textContent = 'Quét thất bại · ' + err.message;
    $('bridge').className = 'bad';
    renderStatus();
  }
}
$('scan').onclick = () => { $('profiles').hidden = false; scan(); };
$('repair').onclick = () => { $('profiles').hidden = false; scan(true); };
setInterval(() => { if (state.connected) scan(); }, 10000);

let memoryDraft = '';
let editVersion = 0;
let notesDirty = false;
async function showSaved(id) {
  $('outputModalText').textContent = (await api('/api/outputs/' + encodeURIComponent(id))).text;
  $('outputModal').classList.remove('hidden');
}

async function loadThread() {
  const id = $('thread').value;
  const version = ++editVersion;
  $('threadEditor').hidden = true;
  notesDirty = false;
  if (!id) return;
  const record = await api('/api/memory?id=' + encodeURIComponent(id));
  if (editVersion !== version) return;
  $('threadName').value = record.title;
  $('claudeContext').value = record.claudeContext || '';
  $('notes').value = record.notes;
  $('turns').replaceChildren();
  for (const turn of record.turns.slice().reverse()) {
    const row = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = turn.ask.slice(0, 90);
    const content = document.createElement('p');
    content.textContent = [turn.provider, turn.model, new Date(turn.at).toLocaleString('vi-VN'), turn.summary].join(' · ');
    const open = document.createElement('button');
    open.className = 'text-btn';
    open.textContent = 'Xem kết quả đầy đủ';
    open.onclick = () => showSaved(turn.outputId).catch(error);
    row.append(summary, content, open);
    $('turns').append(row);
  }
  $('threadEditor').hidden = false;
}

async function refreshMemory(selectId, orderOnly = false) {
  if (!scanResult?.shortcut) return;
  const data = await api('/api/memory');
  const id = selectId ?? $('thread').value;
  $('sourceOrder').textContent = data.sources.length
    ? (data.locked ? 'Đã khóa · ' : 'Ưu tiên · ') + data.sources.join(' → ')
    : 'Chưa có nguồn ngoài sẵn sàng.';
  if (orderOnly) return;
  $('thread').replaceChildren(new Option('Cuộc mới', ''));
  for (const t of data.threads) {
    $('thread').add(new Option(t.title + ' · ' + t.count + ' lượt · ' + t.id.slice(0, 6), t.id));
  }
  const exists = data.threads.some(t => t.id === id);
  $('thread').value = exists ? id : '';
  if (!notesDirty || !exists) await loadThread();
}

$('importClaude').onclick = () => navigator.clipboard.writeText(
  'Gọi router_sync_context để lưu mục tiêu, quyết định, sở thích liên quan và việc đang làm trong cuộc chat này. '
  + 'Không đưa thông tin bí mật vào. Dùng mã QR gần nhất của chính cuộc chat nếu có, nếu chưa có hãy tạo mới. '
  + 'Chỉ trả về mã [QR:...] do công cụ cung cấp. Báo lỗi nếu không gọi được.'
).then(() => toast('Dán yêu cầu vào đúng cuộc chat Claude để lấy ngữ cảnh.', 'ok')).catch(error);
$('notes').oninput = $('threadName').oninput = $('claudeContext').oninput = () => { notesDirty = true; };
$('thread').onchange = () => loadThread().catch(error);
$('memoryPanel').ontoggle = () => { if ($('memoryPanel').open) refreshMemory().catch(error); };
$('saveNotes').onclick = async () => {
  try {
    const id = $('thread').value;
    await api('/api/memory', 'POST', { id, title: $('threadName').value, notes: $('notes').value, claudeContext: $('claudeContext').value });
    notesDirty = false;
    await refreshMemory(id);
    toast('Đã lưu trí nhớ trên máy.', 'ok');
  } catch (err) { error(err); }
};
$('forget').onclick = async () => {
  if (!confirm('Xóa ghi chú và trí nhớ cuộc này? Các tệp kết quả đã lưu riêng vẫn còn.')) return;
  try {
    await api('/api/memory', 'POST', { id: $('thread').value, remove: true });
    notesDirty = false;
    await refreshMemory('');
    toast('Đã xóa trí nhớ.', 'ok');
  } catch (err) { error(err); }
};
$('copyDraft').onclick = () => navigator.clipboard.writeText(memoryDraft)
  .then(() => toast('Dán vào cuộc chat Claude tương ứng.', 'ok')).catch(error);

$('directForm').onsubmit = async e => {
  e.preventDefault();
  const prompt = $('prompt').value.trim();
  if (!prompt || state.sending) return;
  if (quotaControls.isPro()) return quotaControls.prepare(prompt);
  const useMemory = $('useMemory').checked && !$('useMemoryRow').hidden;
  if (useMemory && notesDirty) return toast('Lưu ghi chú trước khi gửi.', 'err');
  state.sending = true;
  $('copyDraft').hidden = true;
  renderStatus();
  $('reply').hidden = false;
  $('reply').textContent = 'Đang gửi…';
  try {
    if (useMemory) {
      const result = await api('/api/shortcut', 'POST', { prompt, id: $('thread').value });
      memoryDraft = result.draft;
      $('copyDraft').hidden = false;
      $('reply').textContent = (await api('/api/outputs/' + encodeURIComponent(result.outputId))).text;
      await refreshMemory(result.id);
    } else {
      const result = await api('/api/direct', 'POST', { prompt });
      $('reply').textContent = result.text;
    }
  } catch (err) { $('reply').textContent = err.message; }
  finally { state.sending = false; renderStatus(); }
};
$('readOutput').onclick = () => showSaved(state.output.id).catch(error);
$('btnCloseOutputModal').onclick = () => $('outputModal').classList.add('hidden');
$('btnCopyFullOutput').onclick = () => navigator.clipboard.writeText($('outputModalText').textContent).then(() => toast('Đã sao chép', 'ok')).catch(error);

const quotaControls = createQuotaControls({ $, state, api, toast, error, fmtTime, renderStatus,
  onMemorySaved: () => {
    if ($('memoryPanel').open && !notesDirty) refreshMemory().catch(error);
  },
});
const events = new EventSource('/api/events' + (mini ? '?mini=1' : ''));
events.addEventListener('shortcut_status', e => showShortcutStatus(JSON.parse(e.data)));
events.addEventListener('memory_updated', () => {
  if ($('memoryPanel').open && !state.sending && !notesDirty) {
    refreshMemory().catch(error);
  }
});
events.onerror = () => {
  state.connected = false;
  scanResult = null;
  renderStatus();
};
for (const type of ['snapshot', 'config_updated', 'health', 'request_start', 'request_update', 'request_finish', 'output_saved']) {
  events.addEventListener(type, e => {
    const d = JSON.parse(e.data);
    if (type === 'snapshot') {
      state.connected = true;
      state.activeRequests = new Map(d.activeRequests.map(r => [r.id, r]));
      state.latest = d.history[0];
      quotaControls.snapshot(d.history);
      lastGateway = [...d.activeRequests, ...d.history].find(r => r.source === 'proxy-anthropic');
      lastMcp = null;
      const recent = [...d.activeRequests, ...d.history].find(r =>
        r.source.startsWith('mcp') && (!pendingTag || r.promptPreview?.startsWith(pendingTag)));
      if (recent) observeMcp(recent);
      state.output = d.savedOutputs[0];
    }
    if (d.stats) state.stats = d.stats;
    if (d.health) state.health = d.health;
    if (d.config) {
      state.config = d.config;
      renderModels();
    }
    if (d.output) state.output = d.output;
    if (d.request) {
      observeMcp(d.request);
      if (d.request.source === 'proxy-anthropic') lastGateway = d.request;
      if (type === 'request_finish') {
        state.activeRequests.delete(d.request.id);
        state.latest = d.request;
        quotaControls.finished(d.request);
        if (d.request.status === 'completed') toast('✓ ' + sourceOf(d.request) + ' · ' + d.request.activeProviderName, 'ok');
      } else state.activeRequests.set(d.request.id, d.request);
    }
    if (d.config || d.health) {
      usageByProvider();
      renderProviders();
      if ($('memoryPanel').open) refreshMemory(undefined, true).catch(error);
      scan();
    }
    renderStatus();
  });
}
