import {
  ProviderError,
  classifyHttpError,
  readSseStream,
  buildAbortSignal,
} from './common.mjs';

function toAnthropicMessages(request) {
  const out = [];
  for (const msg of request.messages || []) {
    const role = msg.role === 'assistant' ? 'assistant' : 'user';
    if (typeof msg.content === 'string') {
      out.push({ role, content: msg.content });
      continue;
    }
    const blocks = (Array.isArray(msg.content) ? msg.content : []).map((b) => {
      if (b.type === 'text') return { type: 'text', text: b.text || '' };
      if (b.type === 'image') {
        return {
          type: 'image',
          source: { type: 'base64', media_type: b.mediaType || 'image/png', data: b.data },
        };
      }
      if (b.type === 'tool_use') {
        return { type: 'tool_use', id: b.id, name: b.name, input: b.input || {} };
      }
      if (b.type === 'tool_result') {
        return {
          type: 'tool_result',
          tool_use_id: b.toolUseId,
          content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? ''),
          is_error: Boolean(b.isError),
        };
      }
      return null;
    }).filter(Boolean);

    if (blocks.length > 0) out.push({ role, content: blocks });
  }
  return out;
}

export async function callAnthropicApi({ provider, apiKey, request, onDelta }) {
  if (!apiKey) {
    throw new ProviderError('Thiếu Anthropic API key', { category: 'auth_error', retryable: true });
  }
  const baseUrl = (provider.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/v1/messages') ? baseUrl : `${baseUrl}/v1/messages`;
  const model = provider.model || 'claude-sonnet-4-20250514';
  const useStream = Boolean(onDelta);

  const body = {
    model,
    max_tokens: request.maxTokens || 4096,
    messages: toAnthropicMessages(request),
    stream: useStream,
  };
  if (request.system) body.system = request.system;
  if (typeof request.temperature === 'number') body.temperature = request.temperature;
  if (Array.isArray(request.tools) && request.tools.length > 0) {
    body.tools = request.tools.map((t) => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.inputSchema || { type: 'object', properties: {} },
    }));
  }

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        ...(provider.extraHeaders || {}),
      },
      body: JSON.stringify(body),
      signal: buildAbortSignal(provider.timeoutMs, request.signal),
    });
  } catch (err) {
    throw new ProviderError(`Lỗi mạng/timeout Anthropic API: ${err.message}`, {
      category: 'transient',
      retryable: true,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errText, res.headers);
  }

  if (!useStream || !res.body || /application\/json/i.test(res.headers.get('content-type') || '')) {
    const json = await res.json();
    let text = '';
    const toolCalls = [];
    for (const block of json.content || []) {
      if (block.type === 'text') text += block.text || '';
      if (block.type === 'tool_use') {
        toolCalls.push({ id: block.id, name: block.name, input: block.input || {} });
      }
    }
    if (text && onDelta) onDelta({ type: 'text', text });
    return {
      text,
      toolCalls,
      stopReason: json.stop_reason || (toolCalls.length > 0 ? 'tool_use' : 'end_turn'),
      model: json.model || model,
      usage: {
        inputTokens: json.usage?.input_tokens || 0,
        outputTokens: json.usage?.output_tokens || 0,
      },
    };
  }

  let fullText = '';
  let stopReason = 'end_turn';
  let resolvedModel = model;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const toolBlocks = new Map();

  await readSseStream(res, (eventName, data) => {
    if (!data || data === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const type = parsed.type || eventName;
    if (type === 'error') {
      throw new ProviderError('Gateway upstream stream error: ' + (parsed.error?.type || 'api_error'), {
        category: parsed.error?.type === 'rate_limit_error' ? 'rate_limit' : 'transient',
        retryable: true,
      });
    }
    if (type === 'message_start' && parsed.message) {
      resolvedModel = parsed.message.model || resolvedModel;
      usage.inputTokens = parsed.message.usage?.input_tokens || usage.inputTokens;
    } else if (type === 'content_block_start' && parsed.content_block?.type === 'tool_use') {
      toolBlocks.set(parsed.index, {
        id: parsed.content_block.id,
        name: parsed.content_block.name,
        rawJson: '',
      });
    } else if (type === 'content_block_delta') {
      if (parsed.delta?.type === 'text_delta' && parsed.delta.text) {
        fullText += parsed.delta.text;
        onDelta({ type: 'text', text: parsed.delta.text });
      } else if (parsed.delta?.type === 'input_json_delta' && toolBlocks.has(parsed.index)) {
        toolBlocks.get(parsed.index).rawJson += parsed.delta.partial_json || '';
      }
    } else if (type === 'message_delta') {
      if (parsed.delta?.stop_reason) stopReason = parsed.delta.stop_reason;
      if (parsed.usage?.input_tokens) usage.inputTokens = parsed.usage.input_tokens;
      if (parsed.usage?.output_tokens) usage.outputTokens = parsed.usage.output_tokens;
    }
  });

  const toolCalls = Array.from(toolBlocks.values()).map((tb) => {
    let input = {};
    try {
      input = tb.rawJson ? JSON.parse(tb.rawJson) : {};
    } catch {
      input = { raw: tb.rawJson };
    }
    return { id: tb.id, name: tb.name, input };
  });

  return {
    text: fullText,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : stopReason,
    model: resolvedModel,
    usage,
  };
}
