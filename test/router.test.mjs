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

  // And for Anthropic Proxy (/v1/messages), claude_main routes to the isMainFallback provider!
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
  assert.match(proxyMain.content[0].text, /Fallback từ Claude Main API/);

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
  mcpChild.kill();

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

import { QuotaRouter } from '../src/router.mjs';
test('rotation balances providers, skips cooling keys, previews do not advance', () => {
  const providers = ['a','b','c','main'].map((id, priority) => ({
    id, priority, enabled:true, type:'openai-compat', isMainFallback:id==='main',
    apiKeys:[{id:'1',key:'mock',enabled:true}]
  }));
  providers[0].apiKeys.push({id:'2',key:'mock',enabled:true});
  const routing = {mode:'round_robin'};
  let cooling = '';
  const router = new QuotaRouter({get:()=>({providers,routing})},{isInCooldown:id=>id===cooling});
  const pick = (opts={}) => router.buildCandidates(opts)[0]?.provider.id;
  assert.deepEqual([pick(),pick({preview:true}),pick(),pick(),pick()],['a','b','b','c','a']);
  cooling='b';
  assert.equal(pick(),'c');
  assert.equal(pick({preferredProviderId:'c'}),'c');
  assert.equal(pick(),'a');
  routing.mode='auto';
  assert.equal(pick(),'a');
  routing.mode='manual';
  routing.pinnedProviderId='c';
  assert.equal(pick(),'c');
});
