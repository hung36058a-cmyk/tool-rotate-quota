import {
  ProviderError,
  classifyHttpError,
  readSseStream,
  buildAbortSignal,
  extractTextFromContent,
} from './common.mjs';

function cleanJsonSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT', properties: {} };
  const copy = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['$schema', 'additionalProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'default', 'title'].includes(k)) {
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object') {
      copy.properties = {};
      for (const [pk, pv] of Object.entries(v)) {
        copy.properties[pk] = cleanJsonSchemaForGemini(pv);
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      copy.items = cleanJsonSchemaForGemini(v);
    } else {
      copy[k] = v;
    }
  }
  return copy;
}

function toGeminiContents(request) {
  const contents = [];
  const toolNameById = new Map();

  for (const msg of request.messages || []) {
    const role = msg.role === 'assistant' ? 'model' : 'user';
    if (typeof msg.content === 'string') {
      contents.push({ role, parts: [{ text: msg.content }] });
      continue;
    }
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const parts = [];

    for (const b of blocks) {
      if (b.type === 'text' && b.text) {
        parts.push({ text: b.text });
      } else if (b.type === 'image' && b.data) {
        parts.push({
          inlineData: {
            mimeType: b.mediaType || 'image/png',
            data: b.data,
          },
        });
      } else if (b.type === 'tool_use') {
        toolNameById.set(b.id, b.name);
        parts.push({
          functionCall: {
            name: b.name,
            args: b.input || {},
          },
        });
      } else if (b.type === 'tool_result') {
        const fnName = toolNameById.get(b.toolUseId) || 'tool';
        parts.push({
          functionResponse: {
            name: fnName,
            response: {
              result: typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? ''),
            },
          },
        });
      }
    }

    if (parts.length === 0) {
      const fallbackText = extractTextFromContent(blocks);
      if (fallbackText) parts.push({ text: fallbackText });
    }
    if (parts.length > 0) {
      contents.push({ role, parts });
    }
  }
  return contents;
}

export async function callGeminiApi({ provider, apiKey, request, onDelta }) {
  if (!apiKey) {
    throw new ProviderError('Thiếu Gemini API key', { category: 'auth_error', retryable: true });
  }
  const baseUrl = (provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = provider.model || 'gemini-2.5-flash';
  const useStream = Boolean(onDelta);
  const action = useStream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:${action}`;

  const body = {
    contents: toGeminiContents(request),
    generationConfig: {},
  };
  if (request.system) {
    body.systemInstruction = { parts: [{ text: request.system }] };
  }
  if (request.maxTokens) body.generationConfig.maxOutputTokens = request.maxTokens;
  if (typeof request.temperature === 'number') body.generationConfig.temperature = request.temperature;

  if (Array.isArray(request.tools) && request.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((t) => ({
          name: t.name,
          description: t.description || '',
          parameters: cleanJsonSchemaForGemini(t.inputSchema),
        })),
      },
    ];
  }

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        ...(provider.extraHeaders || {}),
      },
      body: JSON.stringify(body),
      signal: buildAbortSignal(provider.timeoutMs, request.signal),
    });
  } catch (err) {
    throw new ProviderError(`Lỗi mạng/timeout Gemini API: ${err.message}`, {
      category: 'transient',
      retryable: true,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw classifyHttpError(res.status, errText, res.headers);
  }

  let fullText = '';
  const toolCalls = [];
  let finishReason = '';
  const usage = { inputTokens: 0, outputTokens: 0 };

  let resolvedModel = model;
  const consumeChunk = (json) => {
    if (json.modelVersion) resolvedModel = json.modelVersion;
    if (json.usageMetadata) {
      usage.inputTokens = json.usageMetadata.promptTokenCount || usage.inputTokens;
      usage.outputTokens = json.usageMetadata.candidatesTokenCount || usage.outputTokens;
    }
    const cand = json.candidates?.[0];
    if (!cand) return;
    if (cand.finishReason) finishReason = cand.finishReason;
    for (const part of cand.content?.parts || []) {
      if (typeof part.text === 'string' && !part.thought) {
        fullText += part.text;
        if (onDelta) onDelta({ type: 'text', text: part.text });
      }
      if (part.functionCall) {
        toolCalls.push({
          id: `call_gem_${toolCalls.length + 1}`,
          name: part.functionCall.name,
          input: part.functionCall.args || {},
        });
      }
    }
  };

  if (!useStream || !res.body) {
    const json = await res.json();
    consumeChunk(json);
  } else {
    await readSseStream(res, (_ev, data) => {
      if (!data || data === '[DONE]') return;
      try {
        consumeChunk(JSON.parse(data));
      } catch {
        // ignore partial non-json
      }
    });
  }

  return {
    text: fullText,
    toolCalls,
    stopReason: toolCalls.length > 0 ? 'tool_use' : finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
    model: resolvedModel,
    usage,
  };
}
