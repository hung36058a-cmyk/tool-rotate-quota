#!/usr/bin/env node
/**
 * Stdio MCP Server for Claude Desktop.
 * Talks to the local AI Quota Router HTTP server so Claude Desktop shares the exact same
 * live pool, cooldown state, and real-time Web Dashboard.
 * If the router server isn't running yet, auto-spawns it silently in the background!
 */
import readline from 'node:readline';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, DATA_DIR } from './config.mjs';
import { openMiniDashboardWindow } from './window-launcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'server.mjs');
const DEBUG_LOG = path.join(DATA_DIR, 'mcp-debug.log');

const configStore = new ConfigStore();

function getServerBaseUrl() {
  const cfg = configStore.load();
  const host = process.env.ROUTER_HOST || cfg.server.host || '127.0.0.1';
  const port = process.env.ROUTER_PORT || cfg.server.port || 8787;
  return `http://${host}:${port}`;
}

function logErr(msg) {
  const line = `[${new Date().toISOString()}] [pid:${process.pid}] ${msg}\n`;
  process.stderr.write(`[ai-quota-router-mcp] ${msg}\n`);
  try {
    fs.appendFileSync(DEBUG_LOG, line, 'utf8');
  } catch {}
}

logErr('mcp-stdio started');

async function pingServer(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/api/ping`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureRouterRunning() {
  const baseUrl = getServerBaseUrl();
  if (await pingServer(baseUrl)) return baseUrl;

  logErr(`Router chưa chạy tại ${baseUrl}, đang tự động khởi động chạy ngầm...`);
  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await pingServer(baseUrl)) {
      logErr(`Router đã sẵn sàng tại ${baseUrl}`);
      return baseUrl;
    }
  }
  throw new Error(`Không thể kết nối tới AI Quota Router tại ${baseUrl}. Hãy thử chạy start.bat.`);
}

async function callServerJson(pathname, method = 'GET', body = null) {
  const baseUrl = await ensureRouterRunning();
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(300000),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Phản hồi không hợp lệ từ Router (${res.status}): ${text.slice(0, 200)}`);
  }
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  sendJsonRpc({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendJsonRpc({ jsonrpc: '2.0', id, error: { code, message } });
}

let heartbeat;
function startHeartbeat() {
  if (heartbeat) return;
  const base = getServerBaseUrl();
  let reconnecting = false;
  const beat = async () => {
    if (reconnecting) return;
    try {
      const r = await fetch(base + '/api/claude/heartbeat', {
        method: 'POST', signal: AbortSignal.timeout(2500),
      });
      await r.body?.cancel();
    } catch {
      reconnecting = true;
      try { await ensureRouterRunning(); } catch (err) { logErr(err.message); }
      finally { reconnecting = false; }
    }
  };
  beat();
  heartbeat = setInterval(beat, 5000);
  heartbeat.unref();
}

async function handleRpc(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  logErr(`RPC recv: ${method} (id=${id ?? 'notif'})`);

  // Notifications have no id and expect no response
  if (method === 'notifications/initialized') return startHeartbeat();
  if (method === 'notifications/cancelled') return;

  try {
    if (method === 'initialize') {
      // Warm up router daemon and launch right-docked Mini Widget directly from Claude Desktop's interactive session
      ensureRouterRunning()
        .then(async (baseUrl) => {
          // The tray can reserve an auto-open slot even when no window appears.
          // The widget script serializes launches and restores an existing popup.
          const { autoOpenDashboard } = await callServerJson('/api/ping');
          if (autoOpenDashboard ?? configStore.load().routing.autoOpenDashboard) {
            logErr(`Launching right-docked Mini Widget at ${baseUrl}`);
            openMiniDashboardWindow(baseUrl);
          }
        })
        .catch((e) => logErr(e.message));
      const clientVersion = params?.protocolVersion || '2024-11-05';
      sendResult(id, {
        protocolVersion: clientVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'ai-quota-router',
          version: '1.0.0',
        },
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      const data = await callServerJson('/api/mcp/tools', 'GET');
      sendResult(id, { tools: data.tools || [] });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      if (toolName === 'router_open_dashboard') {
        const baseUrl = await ensureRouterRunning();
        logErr(`Opening/focusing right-docked Mini Widget from Claude session: ${baseUrl}`);
        openMiniDashboardWindow(baseUrl);
        sendResult(id, {
          content: [
            {
              type: 'text',
              text: `Đã mở và ghim cửa sổ Mini Widget Quota Router sát mép PHẢI màn hình (${baseUrl}).`,
            },
          ],
        });
        return;
      }
      const data = await callServerJson('/api/mcp/call', 'POST', {
        name: toolName,
        arguments: toolArgs,
      });
      sendResult(id, data);
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, { resources: [] });
      return;
    }

    if (method === 'prompts/list') {
      sendResult(id, { prompts: [] });
      return;
    }

    if (id !== undefined) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    logErr(`Error handling ${method}: ${err.message}`);
    if (id !== undefined) {
      if (method === 'tools/call') {
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text: `Lỗi kết nối Router: ${err.message}` }],
        });
      } else {
        sendError(id, -32603, err.message);
      }
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    logErr(`Invalid JSON on stdin: ${err.message}`);
    return;
  }
  handleRpc(parsed);
});

process.on('uncaughtException', (err) => {
  logErr(`Uncaught: ${err.message}`);
});
