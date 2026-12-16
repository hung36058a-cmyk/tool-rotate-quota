import { scanClaude } from './setup-claude.mjs';
import { listCodexModels } from './adapters/codex-cli.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, ROOT_DIR } from './config.mjs';
import { RouterState } from './state.mjs';
import { QuotaRouter } from './router.mjs';
import { ChatMemory } from './chat-memory.mjs';
import { MCP_TOOLS, executeMcpTool } from './mcp-tools.mjs';
import {
  handleAnthropicMessages,
  handleOpenAiChatCompletions,
} from './translators/anthropic-bridge.mjs';
import {
  openMiniDashboardWindow,
  focusMiniDashboardWindow,
  minimizeMiniDashboardWindow,
  setMiniWindowAlwaysOnTop,
} from './window-launcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function readBodyJson(req, limitBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body quá lớn'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`JSON không hợp lệ: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function publicResult({ provider, keyEntry, ...rest }) {
  return { ...rest, provider: provider && { id: provider.id, name: provider.name }, keyLabel: keyEntry?.label };
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const safePath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(fullPath).pipe(res);
}

export function createRouterServer({ configPath } = {}) {
  const configStore = new ConfigStore(configPath);
  const state = new RouterState(configStore);
  const router = new QuotaRouter(configStore, state);
  const memory = new ChatMemory(path.join(path.dirname(configStore.configPath), 'chat-memory'), router, state);
  let lastAutoPopupAt = 0;
  let lastHeartbeat = 0;
  let codexModels = [];
  let refreshModelsAt = 0;

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    // Dashboard actions are for local clients only. Other websites must not edit Desktop settings.
    const messagesApi = ['/v1/messages', '/messages', '/v1/messages/count_tokens'].includes(pathname);
    if (pathname.startsWith('/api/') || messagesApi) {
      const host = req.headers.host;
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      if (!local || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
          || (req.headers.origin && req.headers.origin !== 'http://' + host)
          || req.headers['sec-fetch-site'] === 'cross-site') {
        return sendJson(res, 403, { error: 'Chỉ cho phép dashboard trên máy này.' });
      }
    } else res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, anthropic-version, anthropic-beta');
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      // --- Health ping ---
      if (method === 'GET' && pathname === '/api/ping') {
        return sendJson(res, 200, { ok: true, time: Date.now(), shortcutVersion: 1, gatewayExternalOnly: true, autoOpenDashboard: configStore.get().routing.autoOpenDashboard });
      }

      if (method === 'POST' && pathname === '/api/shortcut/status') {
        const { registered, phase } = await readBodyJson(req, 256);
        const next = ['reading', 'review', 'sending', 'copy'].includes(phase) ? phase : '';
        const changed = memory.registered !== (registered === true) || memory.shortcutPhase !== next
          || Date.now() - memory.lastShortcut >= 10000;
        memory.lastShortcut = Date.now();
        memory.registered = registered === true;
        memory.shortcutPhase = next;
        if (changed) state.broadcast('shortcut_status', {
          shortcut: memory.registered ? 'ready' : 'inactive', shortcutPhase: next,
        });
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'GET' && pathname === '/api/memory') {
        const id = urlObj.searchParams.get('id');
        if (id) return sendJson(res, 200, memory.read(id));
        const routing = configStore.get().routing;
        return sendJson(res, 200, {
          threads: memory.list(),
          sources: [...new Set(router.buildCandidates({ preview: true, externalOnly: true }).map(c => c.provider.name))],
          locked: routing.mode === 'manual' && !routing.fallbackOnPinnedError,
          model: routing.mode === 'manual' ? routing.pinnedModel : '',
        });
      }
      if (method === 'POST' && pathname === '/api/memory') {
        const body = await readBodyJson(req, 32768);
        return sendJson(res, 200, memory.change(body.id, body));
      }
      if (method === 'POST' && pathname === '/api/shortcut') {
        const body = await readBodyJson(req, 320000);
        const source = req.headers['x-router-action'] === 'shortcut' ? 'shortcut' : 'dashboard-memory';
        return sendJson(res, 200, await memory.send(body, abortController.signal, source));
      }

      if (method === 'POST' && pathname === '/api/claude/heartbeat') {
        lastHeartbeat = Date.now();
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/claude' && (method === 'GET' || method === 'POST')) {
        const repair = method === 'POST';
        if (repair && req.headers['x-router-action'] !== 'repair') {
          return sendJson(res, 400, { error: 'Thiếu xác nhận kết nối.' });
        }
        if (repair || Date.now() >= refreshModelsAt) {
          codexModels = listCodexModels();
          refreshModelsAt = Date.now() + 60000;
        }
        return sendJson(res, 200, {
          profiles: scanClaude({ repair }),
          live: Date.now() - lastHeartbeat < 16000,
          shortcut: Date.now() - memory.lastShortcut < 10000 ? (memory.registered ? 'ready' : 'inactive') : 'offline',
          shortcutPhase: Date.now() - memory.lastShortcut < 10000 ? memory.shortcutPhase || '' : '',
          next: router.previewRoute(),
          codexModels,
        });
      }
      if (method === 'POST' && pathname === '/api/direct') {
        const { prompt } = await readBodyJson(req);
        if (typeof prompt !== 'string' || !prompt.trim()) return sendJson(res, 400, { error: 'Nhập yêu cầu.' });
        const result = await router.execute({
          messages: [{ role: 'user', content: prompt.trim() }], maxTokens: 8192, signal: abortController.signal,
        }, { source: 'dashboard-direct', label: 'Gửi qua router', externalOnly: true });
        return sendJson(res, 200, { text: result.text, model: result.model, provider: result.provider.name });
      }

      // --- Full Dashboard Snapshot ---
      if (method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, state.getSnapshot());
      }

      // --- Real-time Dashboard SSE ---
      if (method === 'GET' && pathname === '/api/events') {
        const isMini = urlObj.searchParams.get('mini') === '1';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(state.getSnapshot())}\n\n`);
        state.addSseClient(res, isMini);
        const keepalive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(keepalive);
          }
        }, 20000);
        res.on('close', () => clearInterval(keepalive));
        return;
      }

      // --- Routing Mode & Output Mode Live Switch ---
      if ((method === 'PATCH' || method === 'POST') && pathname === '/api/routing') {
        const body = await readBodyJson(req);
        configStore.updateRouting(body);
        const sanitized = configStore.getSanitized();
        state.broadcast('config_updated', { config: sanitized });
        return sendJson(res, 200, { ok: true, config: sanitized });
      }

      // --- Providers CRUD ---
      if (method === 'POST' && pathname === '/api/providers') {
        const body = await readBodyJson(req);
        configStore.upsertProvider(body);
        const sanitized = configStore.getSanitized();
        state.broadcast('config_updated', { config: sanitized });
        return sendJson(res, 200, { ok: true, config: sanitized });
      }

      if (method === 'PUT' && pathname === '/api/providers/reorder') {
        const body = await readBodyJson(req);
        configStore.reorderProviders(Array.isArray(body.orderedIds) ? body.orderedIds : []);
        const sanitized = configStore.getSanitized();
        state.broadcast('config_updated', { config: sanitized });
        return sendJson(res, 200, { ok: true, config: sanitized });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/providers/')) {
        const providerId = decodeURIComponent(pathname.slice('/api/providers/'.length));
        configStore.deleteProvider(providerId);
        const sanitized = configStore.getSanitized();
        state.broadcast('config_updated', { config: sanitized });
        return sendJson(res, 200, { ok: true, config: sanitized });
      }

      // --- Auto-open Mini Dashboard window (supports checkOnly for MCP interactive launch) ---
      if (method === 'POST' && pathname === '/api/open-dashboard') {
        const cfg = configStore.get();
        const body = await readBodyJson(req).catch(() => ({}));
        const force = Boolean(body.force);
        const checkOnly = Boolean(body.checkOnly);
        const now = Date.now();
        const alreadyOpen = state.hasMiniWindowOpen();

        if (checkOnly) {
          const shouldOpen = Boolean(cfg.routing.autoOpenDashboard && !alreadyOpen && now - lastAutoPopupAt >= 15000);
          if (shouldOpen) lastAutoPopupAt = now;
          return sendJson(res, 200, { ok: true, shouldOpen, alreadyOpen });
        }

        if (alreadyOpen) {
          focusMiniDashboardWindow();
          return sendJson(res, 200, { ok: true, opened: false, focused: true, alreadyOpen: true });
        }
        if (!force && (!cfg.routing.autoOpenDashboard || now - lastAutoPopupAt < 15000)) {
          return sendJson(res, 200, { ok: true, opened: false, alreadyOpen: false });
        }
        lastAutoPopupAt = now;
        const url = `http://${cfg.server.host}:${cfg.server.port}`;
        const opened = openMiniDashboardWindow(url);
        return sendJson(res, 200, { ok: true, opened, url });
      }

      if (method === 'POST' && pathname === '/api/minimize') {
        return sendJson(res, 200, { ok: minimizeMiniDashboardWindow() });
      }

      // --- Toggle Always-On-Top for Mini Widget ---
      if (method === 'POST' && pathname === '/api/pin-window') {
        const body = await readBodyJson(req).catch(() => ({}));
        const topMost = Boolean(body.topMost);
        const ok = setMiniWindowAlwaysOnTop(topMost);
        return sendJson(res, 200, { ok, topMost });
      }

      // --- Fetch available models from provider API ---
      if (method === 'POST' && pathname === '/api/providers/models') {
        const body = await readBodyJson(req);
        const models = await router.fetchProviderModels(body.providerId);
        return sendJson(res, 200, { ok: true, models });
      }

      // --- Clear Cooldown ---
      if (method === 'POST' && pathname === '/api/cooldown/clear') {
        const body = await readBodyJson(req);
        state.clearCooldown(body.providerId || '', body.keyId || '');
        return sendJson(res, 200, { ok: true, health: state.getAllHealth() });
      }

      // --- Test a specific provider/key ---
      if (method === 'POST' && pathname === '/api/test') {
        const body = await readBodyJson(req);
        const result = await router.testProvider(body.providerId, body.keyId || '');
        return sendJson(res, 200, result);
      }

      // --- Playground quick chat / parallel test directly from Dashboard ---
      if (method === 'POST' && pathname === '/api/playground') {
        const body = await readBodyJson(req);
        if (Array.isArray(body.tasks) && body.tasks.length > 0) {
          const results = await router.executeParallel(body.tasks, {
            source: 'dashboard-parallel',
            allowClaudeMainSignal: false,
          });
          return sendJson(res, 200, { ok: true, results: results.map(publicResult) });
        }
        const result = await router.execute(
          {
            system: body.system || '',
            messages: [{ role: 'user', content: String(body.prompt || 'Xin chào') }],
            maxTokens: Number(body.maxTokens) || 2048,
          },
          {
            source: 'dashboard',
            label: 'Dashboard Test',
            promptPreview: String(body.prompt || ''),
            preferredProviderId: body.providerId || '',
            allowClaudeMainSignal: true,
          }
        );
        return sendJson(res, 200, { ok: true, result: publicResult(result) });
      }

      // --- Read saved full output (Economy mode) ---
      if (method === 'GET' && pathname.startsWith('/api/outputs/')) {
        const outId = decodeURIComponent(pathname.slice('/api/outputs/'.length));
        const out = state.getSavedOutput(outId);
        if (!out) return sendJson(res, 404, { error: 'Output not found' });
        return sendJson(res, 200, out);
      }

      // --- Internal MCP Bridge Endpoints (used by mcp-stdio.mjs) ---
      if (method === 'GET' && pathname === '/api/mcp/tools') {
        return sendJson(res, 200, { tools: MCP_TOOLS });
      }

      if (method === 'POST' && pathname === '/api/mcp/call') {
        const body = await readBodyJson(req);
        const result = await executeMcpTool(body.name, body.arguments || {}, {
          router,
          configStore,
          state,
          memory,
        });
        return sendJson(res, 200, result);
      }

      // --- Anthropic Messages API Proxy (for Claude Code!) ---
      if (method === 'POST' && (pathname === '/v1/messages' || pathname === '/messages')) {
        const body = await readBodyJson(req);
        await handleAnthropicMessages(body, res, router, abortController.signal);
        return;
      }

      // Anthropic token count endpoint stub (Claude Code occasionally calls this)
      if (method === 'POST' && pathname === '/v1/messages/count_tokens') {
        const body = await readBodyJson(req);
        const approx = Math.ceil(JSON.stringify(body.messages || []).length / 4);
        return sendJson(res, 200, { input_tokens: approx });
      }

      // --- OpenAI Chat Completions API Proxy (bonus!) ---
      if (method === 'POST' && pathname === '/v1/chat/completions') {
        const body = await readBodyJson(req);
        await handleOpenAiChatCompletions(body, res, router, abortController.signal);
        return;
      }

      if (method === 'GET' && pathname === '/v1/models') {
        const cfg = configStore.get();
        return sendJson(res, 200, {
          object: 'list',
          data: cfg.providers.map((p) => ({
            id: p.model || p.id,
            object: 'model',
            owned_by: p.name,
          })),
        });
      }

      // --- Static Dashboard UI ---
      if (method === 'GET') {
        return serveStatic(pathname, res);
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!res.headersSent && messagesApi) {
        sendJson(res, err.status && err.status >= 400 ? err.status : 500, {
          type: 'error', error: { type: 'api_error', message: err.message || 'Gateway error' },
        });
      } else if (!res.headersSent) {
        sendJson(res, err.status && err.status >= 400 ? err.status : 500, {
          error: err.message || 'Internal Server Error',
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return { server, configStore, state, router, memory };
}

// Run standalone if executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { server, configStore } = createRouterServer();
  const cfg = configStore.get();
  const host = process.env.ROUTER_HOST || cfg.server.host || '127.0.0.1';
  const port = Number(process.env.ROUTER_PORT) || cfg.server.port || 8787;

  server.listen(port, host, () => {
    console.log(`\n====================================================`);
    console.log(`  AI Quota Router đang chạy!`);
    console.log(`  Web Dashboard : http://${host}:${port}`);
    console.log(`  Claude Code   : ANTHROPIC_BASE_URL=http://${host}:${port}`);
    console.log(`  OpenAI Proxy  : http://${host}:${port}/v1`);
    console.log(`====================================================\n`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Cổng ${port} đã có AI Quota Router chạy sẵn tại http://${host}:${port}`);
      process.exit(0);
    }
    console.error('Lỗi khởi động server:', err.message);
    process.exit(1);
  });
}
