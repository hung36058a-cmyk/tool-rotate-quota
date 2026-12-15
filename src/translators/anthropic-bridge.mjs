import { generateId } from '../config.mjs';

/**
 * Convert an Anthropic /v1/messages request body into our unified internal format.
 * Safely strips foreign thinking/redacted_thinking blocks so mid-conversation model
 * switches never fail schema validation on other providers.
 */
export function anthropicToUnified(body) {
  let system = '';
  if (typeof body.system === 'string') {
    system = body.system;
  } else if (Array.isArray(body.system)) {
    system = body.system
      .map((b) => (typeof b === 'string' ? b : b.type === 'text' ? b.text || '' : ''))
      .filter(Boolean)
      .join('\n\n');
  }

  const messages = (body.messages || []).map((m) => {
    if (typeof m.content === 'string') {
      return { role: m.role, content: m.content };
    }
    const blocks = (Array.isArray(m.content) ? m.content : [])
      .map((b) => {
        if (typeof b === 'string') return { type: 'text', text: b };
        if (b.type === 'text') return { type: 'text', text: b.text || '' };
        if (b.type === 'image' && b.source?.type === 'base64') {
          return {
            type: 'image',
            mediaType: b.source.media_type || 'image/png',
            data: b.source.data || '',
          };
        }
        if (b.type === 'tool_use') {
          return { type: 'tool_use', id: b.id, name: b.name, input: b.input || {} };
        }
        if (b.type === 'tool_result') {
          let contentStr = '';
          if (typeof b.content === 'string') {
            contentStr = b.content;
          } else if (Array.isArray(b.content)) {
            contentStr = b.content
              .map((c) => (typeof c === 'string' ? c : c.text || JSON.stringify(c)))
              .join('\n');
          } else if (b.content != null) {
            contentStr = JSON.stringify(b.content);
          }
          return {
            type: 'tool_result',
            toolUseId: b.tool_use_id,
            content: contentStr,
            isError: Boolean(b.is_error),
          };
        }
        // Intentionally ignore thinking / redacted_thinking / server_tool_use blocks for clean cross-model handoff
        return null;
      })
      .filter(Boolean);

    return { role: m.role, content: blocks.length > 0 ? blocks : '' };
  });

  const tools = Array.isArray(body.tools)
    ? body.tools
        .filter((t) => t && t.name)
        .map((t) => ({
          name: t.name,
          description: t.description || '',
          inputSchema: t.input_schema || { type: 'object', properties: {} },
        }))
    : [];

  return {
    system,
    messages,
    tools,
    maxTokens: Number(body.max_tokens) || 4096,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
    model: body.model || '',
    stream: Boolean(body.stream),
  };
}

export function unifiedToAnthropicJson(result) {
  const content = [];
  if (result.text) {
    content.push({ type: 'text', text: result.text });
  }
  for (const tc of result.toolCalls || []) {
    content.push({
      type: 'tool_use',
      id: tc.id || generateId('toolu'),
      name: tc.name,
      input: tc.input || {},
    });
  }
  if (content.length === 0) {
    content.push({ type: 'text', text: '' });
  }

  return {
    id: generateId('msg'),
    type: 'message',
    role: 'assistant',
    model: result.model || 'router-model',
    content,
    stop_reason: result.stopReason || (result.toolCalls?.length ? 'tool_use' : 'end_turn'),
    stop_sequence: null,
    usage: {
      input_tokens: result.usage?.inputTokens || 0,
      output_tokens: result.usage?.outputTokens || 0,
    },
  };
}

function writeSse(res, eventName, data) {
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Handle an Anthropic /v1/messages request (both streaming SSE and JSON) through QuotaRouter.
 */
export async function handleAnthropicMessages(reqBody, res, router, abortSignal) {
  const unified = anthropicToUnified(reqBody);
  unified.signal = abortSignal;

  const lastUserMsg = [...unified.messages].reverse().find((m) => m.role === 'user');
  const preview =
    typeof lastUserMsg?.content === 'string'
      ? lastUserMsg.content
      : Array.isArray(lastUserMsg?.content)
        ? lastUserMsg.content.find((b) => b.type === 'text')?.text || 'Claude Code request'
        : 'Claude Code request';

  if (!unified.stream) {
    const result = await router.execute(unified, {
      source: 'proxy-anthropic',
      externalOnly: true,
      label: `Proxy (${reqBody.model || 'claude-code'})`,
      promptPreview: preview,
    });
    const payload = unifiedToAnthropicJson(result);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Router-Provider': encodeURIComponent(result.provider?.name || ''),
      'X-Router-Model': encodeURIComponent(result.model || ''),
    });
    res.end(JSON.stringify(payload));
    return;
  }

  // Streaming Anthropic SSE response
  let headersSent = false;
  let textBlockStarted = false;
  let nextBlockIndex = 0;
  const msgId = generateId('msg');

  const ensureStreamStarted = (modelName) => {
    if (headersSent) return;
    headersSent = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    writeSse(res, 'message_start', {
      type: 'message_start',
      message: {
        id: msgId,
        type: 'message',
        role: 'assistant',
        model: modelName || reqBody.model || 'router-model',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  };

  try {
    const result = await router.execute(unified, {
      source: 'proxy-anthropic',
      externalOnly: true,
      label: `Proxy Stream (${reqBody.model || 'claude-code'})`,
      promptPreview: preview,
      onDelta: (chunk) => {
        if (chunk?.type === 'text' && chunk.text) {
          ensureStreamStarted(reqBody.model);
          if (!textBlockStarted) {
            textBlockStarted = true;
            writeSse(res, 'content_block_start', {
              type: 'content_block_start',
              index: nextBlockIndex,
              content_block: { type: 'text', text: '' },
            });
          }
          writeSse(res, 'content_block_delta', {
            type: 'content_block_delta',
            index: nextBlockIndex,
            delta: { type: 'text_delta', text: chunk.text },
          });
        }
      },
    });

    ensureStreamStarted(result.model);
    if (textBlockStarted) {
      writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: nextBlockIndex });
      nextBlockIndex += 1;
    } else if (result.text) {
      writeSse(res, 'content_block_start', {
        type: 'content_block_start',
        index: nextBlockIndex,
        content_block: { type: 'text', text: '' },
      });
      writeSse(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: nextBlockIndex,
        delta: { type: 'text_delta', text: result.text },
      });
      writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: nextBlockIndex });
      nextBlockIndex += 1;
    }

    for (const tc of result.toolCalls || []) {
      writeSse(res, 'content_block_start', {
        type: 'content_block_start',
        index: nextBlockIndex,
        content_block: {
          type: 'tool_use',
          id: tc.id || generateId('toolu'),
          name: tc.name,
          input: {},
        },
      });
      writeSse(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: nextBlockIndex,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(tc.input || {}),
        },
      });
      writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: nextBlockIndex });
      nextBlockIndex += 1;
    }

    writeSse(res, 'message_delta', {
      type: 'message_delta',
      delta: {
        stop_reason: result.stopReason || (result.toolCalls?.length ? 'tool_use' : 'end_turn'),
        stop_sequence: null,
      },
      usage: { input_tokens: result.usage?.inputTokens || 0, output_tokens: result.usage?.outputTokens || 0 },
    });
    writeSse(res, 'message_stop', { type: 'message_stop' });
    res.end();
  } catch (err) {
    if (!headersSent) {
      res.writeHead(err.status && err.status >= 400 ? err.status : 503, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(
        JSON.stringify({
          type: 'error',
          error: { type: 'api_error', message: err.message || 'Router error' },
        })
      );
    } else {
      writeSse(res, 'error', {
        type: 'error',
        error: { type: 'api_error', message: err.message || 'Stream error' },
      });
      res.end();
    }
  }
}

/**
 * Bonus OpenAI-compatible /v1/chat/completions proxy handler.
 */
export async function handleOpenAiChatCompletions(reqBody, res, router, abortSignal) {
  const sysMsgs = (reqBody.messages || []).filter((m) => m.role === 'system');
  const otherMsgs = (reqBody.messages || []).filter((m) => m.role !== 'system');
  const system = sysMsgs.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n');

  const unified = {
    system,
    messages: otherMsgs.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
    })),
    maxTokens: Number(reqBody.max_tokens) || 4096,
    temperature: typeof reqBody.temperature === 'number' ? reqBody.temperature : undefined,
    model: reqBody.model || '',
    stream: Boolean(reqBody.stream),
    signal: abortSignal,
  };

  const preview = otherMsgs[otherMsgs.length - 1]?.content || 'OpenAI proxy request';

  if (!unified.stream) {
    const result = await router.execute(unified, {
      source: 'proxy-openai',
      label: `OpenAI Proxy (${reqBody.model || 'auto'})`,
      promptPreview: typeof preview === 'string' ? preview : 'Chat completion',
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        id: generateId('chatcmpl'),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: result.model || 'router-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: result.text },
            finish_reason: result.stopReason === 'max_tokens' ? 'length' : 'stop',
          },
        ],
        usage: {
          prompt_tokens: result.usage?.inputTokens || 0,
          completion_tokens: result.usage?.outputTokens || 0,
          total_tokens: (result.usage?.inputTokens || 0) + (result.usage?.outputTokens || 0),
        },
      })
    );
    return;
  }

  let headersSent = false;
  const cmplId = generateId('chatcmpl');
  const created = Math.floor(Date.now() / 1000);
  const ensureStarted = () => {
    if (headersSent) return;
    headersSent = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
  };

  try {
    const result = await router.execute(unified, {
      source: 'proxy-openai',
      label: `OpenAI Stream (${reqBody.model || 'auto'})`,
      promptPreview: typeof preview === 'string' ? preview : 'Chat completion',
      onDelta: (chunk) => {
        if (chunk?.type === 'text' && chunk.text) {
          ensureStarted();
          res.write(
            `data: ${JSON.stringify({
              id: cmplId,
              object: 'chat.completion.chunk',
              created,
              model: reqBody.model || 'router-model',
              choices: [{ index: 0, delta: { content: chunk.text }, finish_reason: null }],
            })}\n\n`
          );
        }
      },
    });
    ensureStarted();
    res.write(
      `data: ${JSON.stringify({
        id: cmplId,
        object: 'chat.completion.chunk',
        created,
        model: result.model || 'router-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n`
    );
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    if (!headersSent) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: err.message } }));
    } else {
      res.end();
    }
  }
}
