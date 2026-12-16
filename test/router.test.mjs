import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRouterServer } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function startMockUpstream() {
  return new Promise((resolve) => {
    const hits = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyRaw = Buffer.concat(chunks).toString('utf8');
        const body = bodyRaw ? JSON.parse(bodyRaw) : {};
        const auth = req.headers.authorization || '';
        const googKey = req.headers['x-goog-api-key'] || '';
        const anthKey = req.headers['x-api-key'] || '';
        hits.push({ url: req.url, auth, googKey, anthKey, body });

        // Simulate 429 rate limit on key-rate-limited
        if (auth.includes('key-429') || googKey === 'gem-429') {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '15' });
          res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
          return;
        }

        // Simulate 402 quota exhausted on key-402
        if (auth.includes('key-402')) {
          res.writeHead(402, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'insufficient_quota' } }));
          return;
        }

        // OpenAI-compatible endpoint (streaming + tool call + normal)
        if (req.url.startsWith('/openai/v1/chat/completions')) {
          const wantTool = Array.isArray(body.tools) && body.tools.length > 0;
          const replyText = `Xin chào từ OpenAI mock (${auth.slice(-6)})`;

          if (body.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            if (wantTool) {
              res.write(
                `data: ${JSON.stringify({
                  model: body.model,
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_mock_1', function: { name: body.tools[0].function.name, arguments: '{"x":42}' } },
                        ],
                      },
                    },
                  ],
                })}\n\n`
              );
              res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            } else {
              res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content: 'Xin chào ' } }] })}\n\n`);
              res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content: `từ OpenAI (${auth.slice(-6)})` }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 12 } })}\n\n`);
            }
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: body.model,
              choices: [
                {
                  index: 0,
                  message: wantTool
                    ? {
                        role: 'assistant',
                        content: null,
                        tool_calls: [
                          { id: 'call_mock_1', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"x":42}' } },
                        ],
                      }
                    : { role: 'assistant', content: replyText },
                  finish_reason: wantTool ? 'tool_calls' : 'stop',
                },
              ],
              usage: { prompt_tokens: 11, completion_tokens: 9 },
            })
          );
          return;
        }

        // Gemini REST API endpoint
        if (req.url.startsWith('/gemini/v1beta/models/')) {
          const isStream = req.url.includes('streamGenerateContent');
          const longReply = req.url.includes('long-model') ? 'A'.repeat(2200) : `Phản hồi từ Gemini mock (${googKey})`;
          if (isStream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(
              `data: ${JSON.stringify({
                candidates: [{ content: { parts: [{ text: longReply }] }, finishReason: 'STOP' }],
                usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 25 },
              })}\n\n`
            );
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: longReply }] }, finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 25 },
            })
          );
          return;
        }

        // Anthropic API endpoint (main fallback)
        if (req.url.startsWith('/anthropic/v1/messages')) {
          if (body.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { model: body.model, usage: { input_tokens: 8 } } })}\n\n`);
            res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Fallback từ Claude Main API' } })}\n\n`);
            res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 14 } })}\n\n`);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'msg_mock',
              type: 'message',
              role: 'assistant',
              model: body.model,
              content: [{ type: 'text', text: 'Fallback từ Claude Main API' }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 8, output_tokens: 14 },
            })
          );
          return;
        }

        res.writeHead(404);
        res.end('Unknown mock route');
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        hits,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

test('End-to-end AI Quota Router: failover, cooldown, live switch, parallel, economy, proxy & MCP stdio', async (t) => {
  const upstream = await startMockUpstream();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-quota-router-test-'));
  const tmpConfigPath = path.join(tmpDir, 'config.json');

  const initialConfig = {
    server: { host: '127.0.0.1', port: 0 },
    routing: {
      mode: 'auto',
      pinnedProviderId: '',
      fallbackOnPinnedError: true,
      outputMode: 'full',
      economyCharThreshold: 1000,
      showSourceBadge: true,
      autoOpenDashboard: false,
    },
    providers: [
      {
        id: 'prov-openai',
        name: 'OpenAI Tier 1',
        type: 'openai-compat',
        enabled: true,
        priority: 1,
        isMainFallback: false,
        baseUrl: `${upstream.baseUrl}/openai/v1`,
        model: 'gpt-mock',
        keyStrategy: 'sequential',
        apiKeys: [
          { id: 'k1', label: 'Key 429', key: 'sk-key-429', enabled: true },
          { id: 'k2', label: 'Key Good', key: 'sk-good-02', enabled: true },
        ],
      },
      {
        id: 'prov-gemini',
        name: 'Gemini Tier 2',
        type: 'gemini-api',
        enabled: true,
        priority: 2,
        isMainFallback: false,
        baseUrl: `${upstream.baseUrl}/gemini/v1beta`,
        model: 'gemini-mock',
        keyStrategy: 'round-robin',
        apiKeys: [
          { id: 'g1', label: 'Gem Good', key: 'gem-ok-1', enabled: true },
        ],
      },
      {
        id: 'prov-claude-main',
        name: 'Claude Main Last',
        type: 'anthropic-api',
        enabled: true,
        priority: 99,
        isMainFallback: true,
        baseUrl: `${upstream.baseUrl}/anthropic`,
        model: 'claude-mock',
        keyStrategy: 'sequential',
        apiKeys: [
          { id: 'c1', label: 'Main Key', key: 'anth-main-1', enabled: true },
        ],
      },
    ],
  };
  fs.writeFileSync(tmpConfigPath, JSON.stringify(initialConfig, null, 2));

  const { server, configStore, state } = createRouterServer({ configPath: tmpConfigPath });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const routerPort = server.address().port;
  const routerBase = `http://127.0.0.1:${routerPort}`;

  t.after(() => {
    server.close();
    upstream.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Silent 429 failover from Key #1 -> Key #2 with cooldown recorded
  const r1 = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Xin chào kiểm tra failover' },
    }),
  }).then((r) => r.json());

  assert.equal(r1.isError, undefined);
  assert.match(r1.content[0].text, /OpenAI Tier 1/);
  assert.match(r1.content[0].text, /Key Good/);
  assert.match(r1.content[0].text, /tự nhảy qua 1 nguồn lỗi/);
  assert.equal(state.isInCooldown('prov-openai', 'k1'), true);

  // 2. Live mid-conversation switch to Manual Pin -> Gemini Tier 2
  const sw = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_switch',
      arguments: { mode: 'manual', provider_id: 'prov-gemini' },
    }),
  }).then((r) => r.json());
  assert.match(sw.content[0].text, /prov-gemini/);

  const r2 = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Kiểm tra sau khi đổi nóng' },
    }),
  }).then((r) => r.json());
  assert.match(r2.content[0].text, /Gemini Tier 2/);
  assert.match(r2.content[0].text, /Phản hồi từ Gemini mock/);

  // 3. Economy Mode saves long output and returns compact preview + output_id readable via router_read_output
  configStore.upsertProvider({
    id: 'prov-gemini',
    model: 'long-model',
    models: { fast: 'long-model', balanced: 'long-model', heavy: 'long-model' },
  });
  configStore.updateRouting({ outputMode: 'economy', economyCharThreshold: 500 });

  const rEcon = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Viết bài dài' },
    }),
  }).then((r) => r.json());
  assert.match(rEcon.content[0].text, /CHẾ ĐỘ TIẾT KIỆM QUOTA CLAUDE/);
  const matchOutId = rEcon.content[0].text.match(/Mã đọc lại:\s*(out-[a-f0-9]+)/);
  assert.ok(matchOutId, 'Expected saved output ID in economy response');

  const rRead = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_read_output',
      arguments: { output_id: matchOutId[1] },
    }),
  }).then((r) => r.json());
  assert.equal(rRead.content[0].text.length, 2200);

  // 3b. Multi-model tiers (fast / heavy) on a single provider key + explicit model pin
  configStore.upsertProvider({
    id: 'prov-gemini',
    model: 'gemini-balanced',
    models: { fast: 'gemini-fast-tier', balanced: 'gemini-balanced', heavy: 'gemini-heavy-tier' },
  });
  configStore.updateRouting({ mode: 'manual', pinnedProviderId: 'prov-gemini', pinnedModel: '', tierMode: 'auto', outputMode: 'full' });

  const rFast = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Dịch nhanh', complexity: 'fast' },
    }),
  }).then((r) => r.json());
  assert.match(rFast.content[0].text, /Model: gemini-fast-tier/);

  const rHeavy = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Thiết kế kiến trúc hệ thống phức tạp', complexity: 'heavy' },
    }),
  }).then((r) => r.json());
  assert.match(rHeavy.content[0].text, /Model: gemini-heavy-tier/);

  // Restore normal model & Auto mode
  configStore.upsertProvider({
    id: 'prov-gemini',
    model: 'gemini-mock',
    models: { fast: 'gemini-mock', balanced: 'gemini-mock', heavy: 'gemini-mock' },
  });
  configStore.updateRouting({ mode: 'auto', pinnedProviderId: '', pinnedModel: '', outputMode: 'full' });

  // 4. Parallel 2-agent execution via MCP router_parallel
  const rPar = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_parallel',
      arguments: {
        tasks: [
          { label: 'Agent Phân tích', prompt: 'Phân tích A', provider_id: 'prov-openai' },
          { label: 'Agent Phản biện', prompt: 'Phản biện B', provider_id: 'prov-gemini' },
        ],
      },
    }),
  }).then((r) => r.json());
  assert.match(rPar.content[0].text, /Agent Phân tích/);
  assert.match(rPar.content[0].text, /Agent Phản biện/);
  assert.match(rPar.content[0].text, /OpenAI Tier 1/);
  assert.match(rPar.content[0].text, /Gemini Tier 2/);

  // 5. Mode claude_main returns USE_CLAUDE_MAIN signal for Claude Desktop MCP
  configStore.updateRouting({ mode: 'claude_main' });
  const rMain = await fetch(`${routerBase}/api/mcp/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'router_think',
      arguments: { prompt: 'Dùng acc chính' },
    }),
  }).then((r) => r.json());
  assert.match(rMain.content[0].text, /\[USE_CLAUDE_MAIN\]/);

  // The Anthropic gateway stays external-only even while MCP is set to claude_main.
  const proxyMain = await fetch(`${routerBase}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4',
      max_tokens: 128,
      messages: [{ role: 'user', content: 'Test proxy main fallback' }],
    }),
  }).then((r) => r.json());
  assert.equal(proxyMain.type, 'message');
  assert.doesNotMatch(proxyMain.content[0].text, /Fallback từ Claude Main API/);
  assert.match(proxyMain.content[0].text, /Xin chào từ OpenAI/);
  assert.equal(state.history[0].activeProviderId, 'prov-openai');

  // 6. Anthropic /v1/messages Proxy Streaming + Tool Use + Thinking Block Stripping (Auto mode -> OpenAI Tier 1!)
  configStore.updateRouting({ mode: 'auto' });
  const proxyStreamRes = await fetch(`${routerBase}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4',
      max_tokens: 256,
      stream: true,
      system: [{ type: 'text', text: 'Bạn là trợ lý code' }],
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'foreign thinking block that must be stripped cleanly' },
            { type: 'text', text: 'Trước đó tôi đã trả lời' },
          ],
        },
        { role: 'user', content: 'Gọi tool get_weather' },
      ],
      tools: [
        {
          name: 'get_weather',
          description: 'Lấy thời tiết',
          input_schema: { type: 'object', properties: { x: { type: 'number' } } },
        },
      ],
    }),
  });
  assert.equal(proxyStreamRes.status, 200);
  const sseText = await proxyStreamRes.text();
  assert.match(sseText, /event: message_start/);
  assert.match(sseText, /"type":"tool_use"/);
  assert.match(sseText, /get_weather/);
  assert.match(sseText, /event: message_stop/);

  // 7. MCP Stdio JSON-RPC end-to-end check
  const mcpScript = path.resolve(__dirname, '..', 'src', 'mcp-stdio.mjs');
  const mcpChild = spawn(process.execPath, [mcpScript], {
    env: { ...process.env, ROUTER_HOST: '127.0.0.1', ROUTER_PORT: String(routerPort) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rpcResponses = [];
  let buf = '';
  const waitForCount = (n) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${n} MCP responses`)), 5000);
      const check = () => {
        if (rpcResponses.length >= n) {
          clearTimeout(timer);
          resolve();
        }
      };
      mcpChild.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) rpcResponses.push(JSON.parse(line));
        }
        check();
      });
      check();
    });

  mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n');
  mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'router_status', arguments: {} } }) + '\n');

  await waitForCount(3);
  const bridge = await fetch(routerBase + '/api/claude').then(r => r.json());
  mcpChild.kill();
  assert.equal(bridge.live, true);

  assert.equal(rpcResponses[0].id, 1);
  assert.equal(rpcResponses[0].result.protocolVersion, '2025-03-26');
  assert.equal(rpcResponses[1].id, 2);
  assert.ok(rpcResponses[1].result.tools.some((tool) => tool.name === 'router_think'));
  assert.ok(rpcResponses[1].result.tools.some((tool) => tool.name === 'router_parallel'));
  assert.equal(rpcResponses[2].id, 3);
  assert.match(rpcResponses[2].result.content[0].text, /OpenAI Tier 1/);

  // 8. CLI Adapters test (gemini-cli, agy-cli, codex-cli, deepseek-harness UTF-8 over stdin on Windows)
  const mockCliArgs = ['-e', "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>process.stdout.write('CLI nhận: '+s.trim()));"];
  for (const [id, type] of [
    ['prov-mock-gemcli', 'gemini-cli'],
    ['prov-mock-agy', 'agy-cli'],
    ['prov-mock-codex', 'codex-cli'],
    ['prov-mock-dsh', 'deepseek-harness'],
  ]) {
    configStore.upsertProvider({
      id,
      name: `Mock ${type}`,
      type,
      enabled: true,
      priority: 10,
      cliCommand: process.execPath,
      cliArgs: mockCliArgs,
    });
    const cliTest = await fetch(`${routerBase}/api/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: id }),
    }).then((r) => r.json());
    assert.equal(cliTest.ok, true, `CLI test failed for ${type}`);
    assert.match(cliTest.reply, /CLI nhận:/);
  }

  // 9. Dashboard HTML & state API check
  const htmlRes = await fetch(`${routerBase}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /Quota Router/);

  const snap = await fetch(`${routerBase}/api/state`).then((r) => r.json());
  assert.ok(snap.stats.externalHandled >= 3);
  assert.ok(snap.stats.failoverCount >= 1);
  // Ensure raw secrets are NEVER leaked in sanitized state
  assert.ok(!JSON.stringify(snap).includes('sk-good-02'));
  assert.ok(!JSON.stringify(snap).includes('anth-main-1'));
});

test('Scan, repair and re-scan Desktop safely without touching other MCP servers', async t => {
  const { scanClaude } = await import('../src/setup-claude.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { APPDATA: root, LOCALAPPDATA: root };
  const file = path.join(root, 'Claude', 'claude_desktop_config.json');
  assert.equal(scanClaude({ env })[0].status, 'missing');
  assert.equal(fs.existsSync(file), false);
  fs.mkdirSync(path.dirname(file));
  const initial = { mcpServers: { other: { command: 'other' }, 'ai-quota-router': { command: 'wrong' } }, setting: 123 };
  fs.writeFileSync(file, JSON.stringify(initial));
  assert.equal(scanClaude({ env })[0].status, 'mismatch');
  assert.equal(scanClaude({ repair: true, env })[0].status, 'repaired');
  assert.equal(scanClaude({ repair: true, env })[0].status, 'configured');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(parsed.mcpServers.other, initial.mcpServers.other);
  assert.equal(parsed.setting, 123);
  assert.equal(fs.readdirSync(path.dirname(file)).length, 2);
  fs.writeFileSync(file, '{broken');
  assert.equal(scanClaude({ repair: true, env })[0].status, 'invalid');
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('External-only direct send and MCP fail closed, model preview does not rotate keys', async t => {
  const upstream = await startMockUpstream();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-direct-'));
  const configPath = path.join(dir, 'config.json');
  const base = 'http://127.0.0.1:' + upstream.server.address().port;
  fs.writeFileSync(configPath, JSON.stringify({
    routing: { mode: 'manual', pinnedProviderId: 'outside', pinnedModel: 'specific' },
    providers: [
      { id: 'outside', type: 'openai-compat', name: 'Outside', baseUrl: base + '/openai/v1', model: 'base',
        apiKeys: [{ key: 'secret-never-exposed' }, { key: 'second' }] },
      { id: 'main', type: 'anthropic-api', name: 'Main', isMainFallback: true, baseUrl: base + '/anthropic',
        apiKeys: [{ key: 'main-key' }] },
    ],
  }));
  const { server, configStore, state, router } = createRouterServer({ configPath });
  t.after(() => {
    server.close();
    upstream.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (route, body = {}) => fetch(url + route, { method: 'POST', body: JSON.stringify(body) });
  const scan = () => fetch(url + '/api/claude').then(res => res.json());
  assert.equal((await scan()).live, false);
  assert.equal((await post('/api/claude')).status, 400);
  assert.equal((await fetch(url + '/api/claude', { headers: { origin: 'https://elsewhere.example' } })).status, 403);
  await post('/api/claude/heartbeat');
  assert.equal((await scan()).live, true);
  assert.equal(router.previewRoute().model, 'specific');
  assert.equal(state.rrCursors.size, 0);
  const good = await post('/api/direct', { prompt: 'hello' }).then(res => res.json());
  assert.equal(good.provider, 'Outside', JSON.stringify(good));
  assert.ok(!JSON.stringify(good).includes('secret-never-exposed'));
  assert.equal(state.history[0].status, 'completed');
  assert.equal(state.history[0].activeModel, good.model);
  assert.equal(upstream.hits[0].body.model, 'specific');
  assert.equal(state.stats.totalInputTokens, state.history[0].usage.inputTokens);
  configStore.upsertProvider({ id: 'outside', apiKeys: [{ key: 'key-429' }] });
  const bad = await post('/api/mcp/call', { name: 'router_think', arguments: { prompt: 'fail' } }).then(res => res.json());
  assert.equal(bad.isError, true);
  assert.doesNotMatch(bad.content[0].text, /USE_CLAUDE_MAIN/);
  assert.equal(state.history[0].status, 'failed');
  assert.equal(router.previewRoute(), null);
  configStore.updateRouting({ blockMainFallback: false });
  assert.equal((await post('/api/direct', { prompt: 'no main' })).status, 503);
  assert.equal(upstream.hits.length, 2);
  assert.equal(state.stats.mainFallbackHandled, 0);
});

test('Codex uses reported usage, ignoring cached token duplicates and non-JSON output', async () => {
  const { codexMetrics } = await import('../src/adapters/codex-cli.mjs');
  const event = { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 30, output_tokens: 5 } };
  assert.deepEqual(codexMetrics('log\n' + JSON.stringify(event), 'model: test-model\n'), {
    model: 'test-model', usage: { inputTokens: 100, outputTokens: 5 },
  });
  assert.equal(codexMetrics('no metrics', '').usage, undefined);
});
test('Locked provider and model survive explicit MCP overrides and failed calls', async t => {
  const upstream = await startMockUpstream();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-lock-'));
  const configPath = path.join(dir, 'config.json');
  const baseUrl = 'http://127.0.0.1:' + upstream.server.address().port + '/openai/v1';
  fs.writeFileSync(configPath, JSON.stringify({
    routing: { mode: 'manual', pinnedProviderId: 'locked', pinnedModel: 'selected', fallbackOnPinnedError: false, blockMainFallback: false },
    providers: ['other', 'locked'].map(id => ({ id, name: id, type: 'openai-compat', baseUrl, apiKeys: [{ key: id }] })),
  }));
  const { server, router, configStore, state } = createRouterServer({ configPath });
  t.after(() => {
    server.close();
    upstream.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = async (name, args) => fetch('http://127.0.0.1:' + server.address().port + '/api/mcp/call', {
    method: 'POST', body: JSON.stringify({ name, arguments: args }),
  }).then(r => r.json());
  assert.equal((await call('router_switch', { mode: 'claude_main' })).isError, true);
  const args = { prompt: '[QR-1234ABCD] mock', model: 'wrong', provider_id: 'other' };
  await call('router_think', args);
  assert.equal(upstream.hits[0].body.model, 'selected');
  assert.equal(state.history[0].activeProviderId, 'locked');
  assert.equal(state.history[0].promptPreview, args.prompt);
  configStore.upsertProvider({ id: 'locked', enabled: false });
  assert.equal(router.previewRoute(), null);
  assert.equal((await call('router_think', args)).isError, true);
  assert.equal(state.history[0].status, 'failed');
  assert.equal(upstream.hits.length, 1);
});

test('Ctrl+Enter uses external priority, pinning and thread memory across restarts', async t => {
  const upstream = await startMockUpstream();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-handoff-'));
  const configPath = path.join(dir, 'config.json');
  const baseUrl = 'http://127.0.0.1:' + upstream.server.address().port + '/openai/v1';
  fs.writeFileSync(configPath, JSON.stringify({
    routing: { mode: 'auto', blockMainFallback: false },
    providers: ['main', 'down', 'one', 'two'].map(id => ({
      id, name: id, isMainFallback: id === 'main', type: 'openai-compat', baseUrl, model: id,
      apiKeys: [{ key: id === 'down' ? 'key-429' : id }],
    })),
  }));
  const { server, state, configStore, memory } = createRouterServer({ configPath });
  const files = [];
  t.after(() => {
    server.close();
    upstream.server.close();
    for (const f of files) fs.rmSync(f, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const save = state.saveOutput.bind(state);
  state.saveOutput = data => {
    const entry = save(data);
    files.push(entry.filePath);
    return entry;
  };
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const send = (route, body, method = 'POST') => fetch(url + route, {
    method, headers: { 'Content-Type': 'application/json', 'X-Router-Action': 'shortcut' },
    body: JSON.stringify(body),
  });
  assert.equal((await send('shortcut/status', { registered: true })).status, 200);
  assert.equal((await (await fetch(url + 'claude')).json()).shortcut, 'ready');
  for (const phase of ['reading', 'review', 'sending', 'copy', 'unexpected']) {
    await send('shortcut/status', { registered: false, phase });
    const status = await (await fetch(url + 'claude')).json();
    assert.equal(status.shortcut, 'inactive');
    assert.equal(status.shortcutPhase, phase === 'unexpected' ? '' : phase);
  }
  memory.lastShortcut = Date.now() - 11000;
  assert.equal((await (await fetch(url + 'claude')).json()).shortcut, 'offline');
  const plan = await (await fetch(url + 'memory')).json();
  assert.deepEqual(plan.sources, ['down', 'one', 'two']);
  const a = await (await send('shortcut', { prompt: 'Kênh A', context: 'Nội dung gần đây' })).json();
  assert.equal(a.provider, 'one');
  assert.ok(a.draft.includes('[QR:' + a.id + ']'));
  assert.equal(state.history[0].source, 'shortcut');
  assert.equal(state.history[0].attempts.filter(x => x.status === 'trying').length, 2);
  assert.match(JSON.stringify(upstream.hits.at(-1).body), /Nội dung gần đây/);
  assert.ok((await (await fetch(url + 'outputs/' + a.outputId)).json()).text.length);
  await send('memory', { id: a.id, title: 'Kênh A', notes: 'Dùng phồn thể. password: DEMO_ONLY' });
  await send('providers/reorder', { orderedIds: ['two', 'main', 'one', 'down'] }, 'PUT');
  const b = await (await send('shortcut', { prompt: 'Kênh B' })).json();
  assert.equal(b.provider, 'two');
  assert.notEqual(a.id, b.id);
  assert.doesNotMatch(JSON.stringify(upstream.hits.at(-1).body), /phồn thể|Kênh A/);
  const next = await (await send('shortcut', { id: a.id, prompt: 'Tiếp tục', context: a.draft })).json();
  assert.equal(next.provider, 'two');
  const trace = JSON.stringify(upstream.hits.at(-1).body);
  assert.match(trace, /phồn thể/);
  assert.match(trace, /Kênh A/);
  assert.doesNotMatch(trace, /DEMO_ONLY|Kênh B/);
  const reopened = createRouterServer({ configPath });
  assert.equal(reopened.memory.read(a.id).turns.length, 2);
  assert.equal(reopened.memory.list().length, 2);
  assert.equal((await send('shortcut', { id: a.id, prompt: 'wrong', context: b.draft })).status, 409);
  assert.equal((await send('shortcut', { id: '../bad', prompt: 'bad' })).status, 400);
  configStore.updateRouting({ mode: 'manual', pinnedProviderId: 'one', pinnedModel: 'chosen', fallbackOnPinnedError: false });
  const manual = await (await send('shortcut', { id: a.id, prompt: 'Test pin' })).json();
  assert.equal(manual.provider, 'one');
  assert.equal(manual.model, 'chosen');
  configStore.upsertProvider({ id: 'one', enabled: false });
  const count = upstream.hits.length;
  assert.equal((await send('shortcut', { id: a.id, prompt: 'must fail' })).status, 503);
  assert.equal(upstream.hits.length, count);
  assert.equal(memory.read(a.id).turns.length, 3);
  assert.equal(state.stats.mainFallbackHandled, 0);
  assert.equal((await send('memory', { id: a.id, remove: true })).status, 200);
  assert.equal((await fetch(url + 'memory?id=' + a.id)).status, 404);
  assert.equal(memory.list().length, 1);
});

test('Concise handoff and retrieval of related turns only', async () => {
  const { relevantTurns, splitAnswer } = await import('../src/chat-memory.mjs');
  const turns = ['học bổng', 'unrelated', 'bài gần nhất', 'tiếp'].map(ask => ({ ask, summary: 'xyz' }));
  assert.deepEqual(relevantTurns(turns, 'Học bổng'), [turns[0], turns[2], turns[3]]);
  assert.deepEqual(splitAnswer('全篇\n[[QR_MEMORY]]\nChốt A'), { answer: '全篇', summary: 'Chốt A' });
  assert.ok(splitAnswer('a'.repeat(9000)).summary.length <= 640);
  assert.deepEqual(splitAnswer('[[QR_MEMORY]]\nHoa Sen'), { answer: 'Hoa Sen', summary: 'Hoa Sen' });
  assert.equal(splitAnswer('[[QR_MEMORY]]').answer, '');
  assert.doesNotMatch(splitAnswer('API_KEY=hidden_key').summary, /hidden_key/);
});

test('Claude context import stays separate from editable notes and follows only its thread', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-import-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, '{"providers":[]}');
  const { server, memory, state } = createRouterServer({ configPath });
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const root = 'http://127.0.0.1:' + server.address().port + '/api/';
  const call = args => fetch(root + 'mcp/call', {
    method: 'POST', body: JSON.stringify({ name: 'router_sync_context', arguments: args }),
  }).then(r => r.json());
  const tools = await fetch(root + 'mcp/tools').then(r => r.json());
  assert.ok(tools.tools.some(t => t.name === 'router_sync_context'));
  const created = await call({ context_summary: 'Mục tiêu A', title: 'A' });
  const id = created.content[0].text.match(/\[QR:([a-f0-9]{16})\]/)[1];
  memory.change(id, { notes: 'Tiếng Việt' });
  await call({ thread_id: id, context_summary: 'Trạng thái B' });
  assert.equal(memory.list().length, 1);
  assert.equal(memory.read(id).notes, 'Tiếng Việt');
  assert.equal(memory.read(id).claudeContext, 'Trạng thái B');
  assert.equal((await call({ thread_id: 'not-an-id', context_summary: 'oops' })).isError, true);
  assert.equal(state.stats.totalRequests, 0);
  let request;
  memory.router.execute = async r => {
    request = r;
    return { provider: { name: 'mock' }, keyEntry: {}, model: 'm', text: 'answer\n[[QR_MEMORY]]\nnote' };
  };
  state.saveOutput = e => ({ ...e, id: 'out-test' });
  const result = await memory.send({ id, prompt: 'Hãy làm tiếp.' });
  assert.match(request.system, /Trạng thái B/);
  assert.match(request.system, /Tiếng Việt/);
  assert.ok(result.draft.includes('note'));
  assert.ok(!result.draft.includes('answer'));
  await memory.send({ prompt: 'Khác' });
  assert.doesNotMatch(request.system, /Trạng thái B|Tiếng Việt/);
});
