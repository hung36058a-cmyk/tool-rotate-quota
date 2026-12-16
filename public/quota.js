'use strict';

// Controls the popup's destination. Desktop always uses its own Gateway profile.
// Pro is deliberately a browser handoff, never an upstream API credential.
function createQuotaControls({ $, state, api, toast, error, fmtTime, renderStatus, onMemorySaved }) {
  const buttons = Array.from(document.querySelectorAll('[data-quota]'));
  const storageKey = 'qr.quotaMode.v1';
  const valid = value => buttons.some(b => b.dataset.quota === value);
  const supportsMode = () => valid(state.config?.routing?.quotaMode);
  let localMode = 'hybrid';
  try {
    const saved = localStorage.getItem(storageKey);
    if (valid(saved)) localMode = saved;
  } catch {}
  const mode = () => supportsMode() ? state.config.routing.quotaMode : localMode;
  const isPro = () => mode() === 'pro';
  const isTransferable = r => ['proxy-anthropic','dashboard-direct','dashboard-memory','shortcut','mcp','mcp-parallel'].includes(r.source);
  const choices = $('transferSource');
  const draft = $('contextDraft');
  let recent = [], pending = false, loaded = false, listVersion = 0;
  const scrub = value => String(value || '')
    .replace(/(?:sk-[\w-]{12,}|AIza[\w-]{30,}|gh[pousr]_[\w-]{20,}|Bearer\s+[\w.+/=-]{8,})/gi, '[đã_ẩn]')
    .replace(/((?:password|api[_-]?key|access_token|secret|mật khẩu)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,'$1[đã_ẩn]');
  const store = value => {
    localMode = value;
    try { localStorage.setItem(storageKey, value); } catch {}
  };
  window.addEventListener('storage', e => {
    if (e.key === storageKey && !supportsMode() && valid(e.newValue)) {
      localMode = e.newValue;
      renderStatus();
    }
  });
  for (const button of buttons) button.onclick = async () => {
    if (pending || state.sending) return;
    const value = button.dataset.quota;
    if (value === 'pro') $('openPro').click();
    pending = true;
    try {
      if (supportsMode() && value !== mode()) {
        const result = await api('/api/routing', 'PATCH', {quotaMode:value});
        state.config = result.config;
      }
      store(value);
    } catch (err) { error(err); }
    finally { pending = false; renderStatus(); }
  };

  function render() {
    const current = mode(), pro = isPro(), hybrid = current === 'hybrid';
    for (const button of buttons) {
      button.setAttribute('aria-pressed', button.dataset.quota === current);
      button.disabled = pending || state.sending;
    }
    const local = loaded && !supportsMode() ? ' · Lưu riêng trong trình duyệt này' : '';
    $('quotaInfo').textContent = (pro
      ? 'Dùng gói Pro trên claude.ai. Desktop và tab Code vẫn qua Gateway.'
      : hybrid ? 'Ưu tiên Gateway. Nếu lỗi, ông chọn có chuyển sang Pro hay không.'
        : 'Chỉ dùng nguồn ngoài. Dừng khi không còn nguồn phù hợp.') + local;
    const r = recent[0];
    const failed = r?.status === 'failed';
    let message = '';
    if (hybrid && loaded) {
      if (!state.connected) message = 'Mất kết nối router.';
      else if (failed) {
        const cats = r.attempts?.filter(a=>a.status==='failed').map(a=>a.category) || [];
        const quota = cats.length && cats.every(c=>['quota_exhausted','rate_limit'].includes(c));
        message = fmtTime(r.finishedAt) + ' · ' + (quota ? 'Nguồn ngoài đã chạm giới hạn.' :
          !cats.length ? 'Không có nguồn phù hợp cho lượt vừa rồi.' : 'Lượt qua router gặp lỗi.');
      }
    }
    $('quotaAlert').hidden = !message;
    $('quotaAlert').textContent = message ? message + ' Có thể mở Pro và dán bản nháp. Chưa gửi gì sang Pro.' : '';
    $('openPro').hidden = current === 'gateway';
    $('openPro').textContent = message ? 'Tiếp tục trên Pro ↗' : 'Mở Pro ↗';
    $('directTitle').textContent = pro ? 'Soạn tin cho Claude Pro' : 'Gửi thẳng qua router';
    $('directHint').textContent = pro ? 'Duyệt trước khi sao chép' : 'Chỉ dùng nguồn ngoài';
    $('send').textContent = pro ? 'Xem bản nháp' : 'Gửi lệnh';
    $('prompt').placeholder = pro ? 'Nhập tin để chuyển sang Pro…' : 'Nhập yêu cầu để gửi tới nguồn ngoài…';
    $('useMemoryRow').hidden = pro || !state.connected || !scanResult?.shortcut;
    $('transferTip').textContent = 'Dán vào ' + (current === 'gateway' ? 'Desktop' : 'Pro trên web hoặc Desktop')
      + '. Có thể dán tóm tắt từ Pro vào đây rồi lưu thành bộ nhớ mới trên máy. Không tự đồng bộ lịch sử.';
  }

  function updateOptions() {
    const previous = choices.value;
    choices.replaceChildren(new Option('Tự nhập hoặc dán tóm tắt',''));
    if ($('prompt').value.trim()) choices.add(new Option('Tin đang soạn trong popup','draft'));
    for (const r of recent) {
      const title = [fmtTime(r.finishedAt),r.activeProviderName || r.source,
        r.status==='failed' ? 'Lỗi' : 'Xong',scrub(r.promptPreview).slice(0,44)].filter(Boolean).join(' · ');
      choices.add(new Option(title,'request/'+r.id));
    }
    const version = ++listVersion;
    if (previous && !previous.startsWith('memory/')) choices.value = previous;
    if (choices.selectedIndex < 0) choices.value='';
    if (!state.connected) return;
    api('/api/memory').then(data => {
      if (version !== listVersion) return;
      for (const t of data.threads) choices.add(new Option('Bộ nhớ · '+t.title+' · '+t.id.slice(0,6),'memory/'+t.id));
      if (!choices.value && previous.startsWith('memory/') && data.threads.some(t=>'memory/'+t.id===previous)) choices.value=previous;
    }).catch(error);
  }

  function toggle(open) {
    $('transfer').hidden = !open;
    $('reviewContext').setAttribute('aria-expanded',open);
    if (open) updateOptions();
  }
  function append(text) {
    const value = scrub(text).trim();
    if (!value) return toast('Không có nội dung. Hãy dán tóm tắt vào ô bên dưới.', 'info');
    draft.value = [draft.value.trim(),value].filter(Boolean).join('\n\n');
    draft.focus();
    draft.scrollIntoView({block:'nearest'});
  }
  $('reviewContext').onclick = () => toggle($('transfer').hidden);
  $('loadContext').onclick = async () => {
    const selection = choices.value;
    if (!selection) return draft.focus();
    if (selection === 'draft') return append($('prompt').value);
    const [kind,id] = selection.split('/');
    if (kind === 'request') {
      const r = recent.find(item=>item.id===id);
      if (!r) return toast('Lượt này không còn trong danh sách.', 'info');
      const parts = [];
      if (r.promptPreview) parts.push('Yêu cầu (trích đoạn)\n'+r.promptPreview);
      if (r.streamText) parts.push('Phản hồi (trích đoạn)\n'+r.streamText.slice(0,600));
      return append(parts.join('\n\n'));
    }
    if (kind !== 'memory') return;
    try {
      const t = await api('/api/memory?id='+encodeURIComponent(id));
      if (selection !== choices.value || $('transfer').hidden) return;
      append([t.title,t.notes,t.claudeContext,...t.turns.slice(-2).map(x=>x.ask+'\n'+x.summary)].filter(Boolean).join('\n'));
    } catch (err) { error(err); }
  };
  function reviewed() {
    const value = scrub(draft.value).trim();
    if (!value) { toast('Chưa có nội dung.', 'info'); return ''; }
    if (value !== draft.value.trim()) {
      draft.value=value;
      toast('Đã che chuỗi giống khóa. Kiểm tra rồi nhấn lại.', 'info');
      return '';
    }
    return value;
  }
  $('copyContext').onclick = async () => {
    const value = reviewed();
    if (!value) return;
    try { await navigator.clipboard.writeText(value); toast('Đã sao chép. Dán vào đúng cuộc chat.', 'ok'); }
    catch { draft.select(); toast('Nhấn Ctrl+C để sao chép phần đã chọn.', 'info'); }
  };
  $('saveContext').onclick = async () => {
    const value = reviewed();
    if (!value) return;
    if (value.length > 2000) return toast('Bộ nhớ tối đa 2.000 ký tự. Rút gọn hoặc sao chép trực tiếp.', 'err');
    $('saveContext').disabled = true;
    try {
      const result = await api('/api/mcp/call','POST',{ name:'router_sync_context',
        arguments:{title:'Bàn giao '+new Date().toLocaleString('vi-VN'),context_summary:value} });
      if (result.isError || !result.content?.[0]?.text?.includes('[QR:')) throw Error('Không lưu được bản tóm tắt.');
      toast('Đã tạo bộ nhớ mới trên máy.', 'ok');
      onMemorySaved();
      updateOptions();
    } catch (err) { error(err); }
    finally { $('saveContext').disabled = false; }
  };
  return {
    render, isPro, prepare(text) { toggle(true); append(text); },
    snapshot(history) { loaded=true; recent=history.filter(isTransferable).slice(0,15); },
    finished(r) {
      if (!isTransferable(r)) return;
      recent=[r,...recent.filter(x=>x.id!==r.id)].slice(0,15);
      if (!$('transfer').hidden) updateOptions();
      if (mode()==='hybrid' && r.status==='failed') toast('Gateway gặp lỗi. Có thể chuyển sang Pro trong Điều khiển.', 'info');
    }
  };
}