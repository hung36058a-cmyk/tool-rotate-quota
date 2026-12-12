import {
  ProviderError,
  classifyHttpError,
  readSseStream,
  buildAbortSignal,
  extractTextFromContent,
} from './common.mjs';

function toOpenAiMessages(request) {
  const out = [];
  if (request.system) {
    out.push({ role: 'system', content: request.system });
  }

  for (const msg of request.messages || []) {
    if (typeof msg.content === 'string') {
      out.push({ role: msg.role === 'tool' ? 'user' : msg.role, content: msg.content });
      continue;
    }
    const blocks = Array.isArray(msg.content) ? msg.content : [];

    // Tool results must be separate role:'tool' messages in OpenAI Chat Completions
    const toolResults = blocks.filter((b) => b.type === 'tool_result');
    const toolUses = blocks.filter((b) => b.type === 'tool_use');
    const mediaAndText = blocks.filter((b) => b.type === 'text' || b.type === 'image');

    if (msg.role === 'assistant' && toolUses.length > 0) {
      const text = mediaAndText
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      out.push({
        role: 'assistant',
        content: text || null,
        tool_calls: toolUses.map((tu) => ({
          id: tu.id,
          type: 'function',
          function: {
            name: tu.name,
            arguments: typeof tu.input === 'string' ? tu.input : JSON.stringify(tu.input || {}),
          },
        })),
      });
      continue;
    }

    if (toolResults.length > 0) {
      for (const tr of toolResults) {
        out.push({
          role: 'tool',
          tool_call_id: tr.toolUseId,
          content: typeof tr.content === 'string' ? tr.content : JSON.stringify(tr.content ?? ''),
        });
      }
      if (mediaAndText.length > 0) {
        out.push({
          role: 'user',
          content: mediaAndText.map((b) =>
            b.type === 'image'
              ? { type: 'image_url', image_url: { url: `data:${b.mediaType || 'image/png'};base64,${b.data}` } }
              : { type: 'text', text: b.text || '' }
          ),
        });
      }
      continue;
    }

    if (mediaAndText.some((b) => b.type === 'image')) {
      out.push({
        role: msg.role,
        content: mediaAndText.map((b) =>
          b.type === 'image'
            ? { type: 'image_url', image_url: { url: `data:${b.mediaType || 'image/png'};base64,${b.data}` } }
            : { type: 'text', text: b.text || '' }
        ),
      });
    } else {
      out.push({
        role: msg.role,
        content: extractTextFromContent(blocks),
      });
    }
  }
  return out;
}

function toOpenAiTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.inputSchema || { type: 'object', properties: {} },
    },
  }));
}

export async function callOpenAiCompat({ provider, apiKey, request, onDelta }) {
  if (!apiKey) {
    throw new ProviderError('Thiếu API key', { category: 'auth_error', retryable: true });
  }
  const baseUrl = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const model = provider.model || request.model || 'gpt-4o-mini';

  const useStream = Boolean(onDelta);
  const body = {
    model,
    messages: toOpenAiMessages(request),
    stream: useStream,
  };
  if (request.maxTokens) body.max_tokens = request.maxTokens;
  if (typeof request.temperature === 'number') body.temperature = request.temperature;
  const oaiTools = toOpenAiTools(request.tools);
  if (oaiTools) body.tools = oaiTools;
  if (useStream) body.stream_options = { include_usage: true };

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    ...(provider.extraHeaders || {}),
  };

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: buildAbortSignal(provider.timeoutMs, request.signal),
    });
  } catch (err) {
    throw new ProviderError(`Lỗi mạng/timeout (${baseUrl}): ${err.message}`, {
      category: 'transient',
      retryable: true,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errText, res.headers);
  }

  if (!useStream || !res.body) {
    const json = await res.json();
    const choice = json.choices?.[0];
    const msg = choice?.message || {};
    const toolCalls = (msg.tool_calls || []).map((tc, idx) => {
      let parsedInput = {};
      try {
        parsedInput = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedInput = { raw: tc.function?.arguments || '' };
      }
      return {
        id: tc.id || `call_${idx}`,
        name: tc.function?.name || 'unknown',
        input: parsedInput,
      };
    });
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (text && onDelta) onDelta({ type: 'text', text });
    return {
      text,
      toolCalls,
      stopReason: toolCalls.length > 0 ? 'tool_use' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
      model: json.model || model,
      usage: {
        inputTokens: json.usage?.prompt_tokens || 0,
        outputTokens: json.usage?.completion_tokens || 0,
      },
    };
  }

  // Streaming SSE
  let fullText = '';
  let finishReason = '';
  let resolvedModel = model;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const toolCallAcc = new Map(); // index -> { id, name, args }

  await readSseStream(res, (_event, data) => {
    if (!data || data === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (parsed.model) resolvedModel = parsed.model;
    if (parsed.usage) {
      usage.inputTokens = parsed.usage.prompt_tokens || usage.inputTokens;
      usage.outputTokens = parsed.usage.completion_tokens || usage.outputTokens;
    }
    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      fullText += delta.content;
      onDelta({ type: 'text', text: delta.content });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallAcc.has(idx)) {
          toolCallAcc.set(idx, { id: tc.id || `call_${idx}`, name: '', args: '' });
        }
        const entry = toolCallAcc.get(idx);
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
      }
    }
  });

  const toolCalls = Array.from(toolCallAcc.values()).map((tc) => {
    let parsedInput = {};
    try {
      parsedInput = tc.args ? JSON.parse(tc.args) : {};
    } catch {
      parsedInput = { raw: tc.args };
    }
    return { id: tc.id, name: tc.name || 'unknown', input: parsedInput };
  });

  return {
    text: fullText,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : finishReason === 'length' ? 'max_tokens' : 'end_turn',
    model: resolvedModel,
    usage,
  };
}
