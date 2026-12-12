import { spawn } from 'node:child_process';

export class ProviderError extends Error {
  constructor(message, { category = 'transient', status = 0, retryAfterSec = 0, retryable = true } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.category = category;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
    this.retryable = retryable;
  }
}

export function parseRetryAfter(headers) {
  if (!headers || typeof headers.get !== 'function') return 0;
  const val = headers.get('retry-after');
  if (!val) return 0;
  const num = Number(val);
  if (Number.isFinite(num) && num > 0) return Math.ceil(num);
  const dateMs = Date.parse(val);
  if (Number.isFinite(dateMs)) {
    const diff = Math.ceil((dateMs - Date.now()) / 1000);
    return diff > 0 ? diff : 0;
  }
  return 0;
}

export function classifyHttpError(status, bodyText = '', headers = null) {
  const lower = String(bodyText || '').toLowerCase();
  const retryAfterSec = parseRetryAfter(headers);

  if (status === 429) {
    const isQuota =
      lower.includes('insufficient_quota') ||
      lower.includes('exceeded your current quota') ||
      lower.includes('daily limit') ||
      lower.includes('billing') ||
      lower.includes('resource_exhausted') && lower.includes('day');
    return new ProviderError(`HTTP 429: ${bodyText.slice(0, 260)}`, {
      category: isQuota ? 'quota_exhausted' : 'rate_limit',
      status,
      retryAfterSec,
      retryable: true,
    });
  }

  if (status === 402 || lower.includes('insufficient_quota') || lower.includes('insufficient balance') || lower.includes('credit balance is too low')) {
    return new ProviderError(`Quota/Billing (${status}): ${bodyText.slice(0, 260)}`, {
      category: 'quota_exhausted',
      status,
      retryable: true,
    });
  }

  if (status === 401 || status === 403 || lower.includes('invalid api key') || lower.includes('api_key_invalid') || lower.includes('authentication_error')) {
    return new ProviderError(`Auth error (${status}): ${bodyText.slice(0, 260)}`, {
      category: 'auth_error',
      status,
      retryable: true,
    });
  }

  if (status === 404 || status === 400 || status === 422) {
    return new ProviderError(`Request error (${status}): ${bodyText.slice(0, 260)}`, {
      category: 'transient',
      status,
      retryable: true,
    });
  }

  if (status >= 500 || status === 408) {
    return new ProviderError(`Server error (${status}): ${bodyText.slice(0, 260)}`, {
      category: 'transient',
      status,
      retryAfterSec,
      retryable: true,
    });
  }

  return new ProviderError(`HTTP ${status}: ${bodyText.slice(0, 260)}`, {
    category: 'transient',
    status,
    retryable: true,
  });
}

/**
 * Parse a Fetch Response SSE body line-by-line without external deps.
 */
export async function readSseStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = 'message';
  let dataLines = [];

  const flush = () => {
    if (dataLines.length === 0) return;
    const data = dataLines.join('\n');
    const ev = eventName;
    eventName = 'message';
    dataLines = [];
    onEvent(ev, data);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      let line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);

      if (line === '') {
        flush();
      } else if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  if (buffer.trim()) {
    if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trimStart());
    flush();
  }
}

export function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (typeof block === 'string') return block;
      if (block.type === 'text') return block.text || '';
      if (block.type === 'tool_result') return `[Tool Result]: ${typeof block.content === 'string' ? block.content : JSON.stringify(block.content)}`;
      if (block.type === 'tool_use') return `[Tool Call ${block.name}]: ${JSON.stringify(block.input || {})}`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Flatten structured messages into a clean UTF-8 prompt for CLI workers (Gemini CLI / Codex CLI).
 */
export function flattenMessagesForCli(request) {
  const parts = [];
  if (request.system) {
    parts.push(`System Instructions:\n${request.system}`);
  }
  const msgs = request.messages || [];
  if (msgs.length === 1 && msgs[0].role === 'user' && !request.system) {
    return extractTextFromContent(msgs[0].content);
  }
  for (const m of msgs) {
    const roleLabel = m.role === 'assistant' ? 'Assistant' : m.role === 'tool' ? 'Tool' : 'User';
    const text = extractTextFromContent(m.content);
    if (text) parts.push(`${roleLabel}:\n${text}`);
  }
  return parts.join('\n\n---\n\n');
}

export function buildAbortSignal(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 120000));
  if (externalSignal) {
    return AbortSignal.any([timeout, externalSignal]);
  }
  return timeout;
}

function quoteForCmd(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^()%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * Cross-platform safe CLI spawner (avoids Node 24 DEP0190 and handles Windows .cmd shims + paths with spaces).
 */
export function spawnCli(cmd, args, options = {}) {
  const baseOpts = {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1' },
    ...options,
    shell: false,
  };

  if (process.platform !== 'win32') {
    return spawn(cmd, args, baseOpts);
  }

  // Direct .exe binary (e.g. node.exe or absolute path) -> spawn directly without cmd.exe
  if (/\.exe$/i.test(cmd)) {
    return spawn(cmd, args, baseOpts);
  }

  // Global npm CLIs on Windows (gemini, codex) are .cmd shims -> invoke via cmd.exe cleanly
  const comspec = process.env.ComSpec || 'cmd.exe';
  const cmdLine = [quoteForCmd(cmd), ...args.map(quoteForCmd)].join(' ');
  return spawn(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
    ...baseOpts,
    windowsVerbatimArguments: true,
  });
}
