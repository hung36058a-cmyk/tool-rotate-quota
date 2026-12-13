import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, ROOT_DIR } from './config.mjs';
import { RouterState } from './state.mjs';
import { QuotaRouter } from './router.mjs';
import { MCP_TOOLS, executeMcpTool } from './mcp-tools.mjs';
import {
  handleAnthropicMessages,
  handleOpenAiChatCompletions,
} from './translators/anthropic-bridge.mjs';
import {
  openMiniDashboardWindow,
  focusMiniDashboardWindow,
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
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

export function createRouterServer({ configPath } = {}) {
  const configStore = new ConfigStore(configPath);
  const state = new RouterState(configStore);
  const router = new QuotaRouter(configStore, state);
  let lastAutoPopupAt = 0;

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    // Basic local CORS support for dashboard tools
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
      return sendJson(res, 403, { error: 'Local dashboard only' });
    }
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
        return sendJson(res, 200, { ok: true, time: Date.now() });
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
          return sendJson(res, 200, { ok: true, results });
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
        const safe = result.useClaudeMain ? { useClaudeMain: true, reason: result.reason } : {
          provider: { name: result.provider.name }, model: result.model || result.provider.model,
          latencyMs: result.latencyMs, text: result.text
        };
        return sendJson(res, 200, { ok: true, result: safe });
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
      if (!res.headersSent) {
        sendJson(res, err.status && err.status >= 400 ? err.status : 500, {
          error: err.message || 'Internal Server Error',
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return { server, configStore, state, router };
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
