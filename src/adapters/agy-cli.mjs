import { ProviderError, flattenMessagesForCli, spawnCli } from './common.mjs';

function classifyAgyError(code, stderr, stdout) {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (combined.includes('429') || combined.includes('rate limit') || combined.includes('too many requests')) {
    return new ProviderError(`Antigravity CLI rate limit: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'rate_limit',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('quota') || combined.includes('resource_exhausted') || combined.includes('limit reached')) {
    return new ProviderError(`Antigravity CLI hết hạn mức: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'quota_exhausted',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('login') || combined.includes('sign in') || combined.includes('unauthenticated') || combined.includes('unauthorized')) {
    return new ProviderError(`Antigravity CLI chưa đăng nhập: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'auth_error',
      status: code,
      retryable: true,
    });
  }
  return new ProviderError(`Antigravity CLI lỗi (exit ${code}): ${(stderr || stdout).slice(0, 240)}`, {
    category: 'transient',
    status: code,
    retryable: true,
  });
}

/**
 * Official Antigravity CLI (`agy`) adapter.
 * Runs non-interactively via `agy --print --output-format text --disable-slash-commands`
 * reading UTF-8 prompt from stdin.
 */
export function callAgyCli({ provider, request, onDelta }) {
  return new Promise((resolve, reject) => {
    let cmd = provider.cliCommand || (process.platform === 'win32' ? 'agy.exe' : 'agy');
    if (process.platform === 'win32' && cmd.toLowerCase() === 'agy') {
      cmd = 'agy.exe';
    }
    const promptText = flattenMessagesForCli(request);
    const customArgs = Array.isArray(provider.cliArgs) && provider.cliArgs.length > 0;
    const args = customArgs
      ? [...provider.cliArgs]
      : ['--output-format', 'text', '--disable-slash-commands', '--print', promptText];

    if (provider.model && !args.includes('--model')) {
      args.unshift('--model', provider.model);
    }

    const timeoutMs = Math.max(15000, Number(provider.timeoutMs) || 180000);

    let child;
    try {
      child = spawnCli(cmd, args);
    } catch (err) {
      return reject(
        new ProviderError(`Không khởi chạy được Antigravity CLI (${cmd}): ${err.message}`, {
          category: 'auth_error',
          retryable: true,
        })
      );
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch {}
      reject(
        new ProviderError(`Antigravity CLI quá thời gian (${Math.round(timeoutMs / 1000)}s)`, {
          category: 'transient',
          retryable: true,
        })
      );
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      reject(new ProviderError('Request đã bị huỷ', { category: 'transient', retryable: false }));
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (onDelta && text) onDelta({ type: 'text', text });
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ProviderError(`Không tìm thấy lệnh "${cmd}" (hãy cài Google Antigravity CLI): ${err.message}`, {
          category: 'auth_error',
          retryable: true,
        })
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);

      if (code !== 0) {
        return reject(classifyAgyError(code, stderr, stdout));
      }
      const cleanText = stdout.trim();
      if (!cleanText) {
        return reject(
          new ProviderError(`Antigravity CLI trả về rỗng. Stderr: ${stderr.slice(0, 220)}`, {
            category: 'transient',
            retryable: true,
          })
        );
      }
      resolve({
        text: cleanText,
        toolCalls: [],
        stopReason: 'end_turn',
        model: provider.model || 'agy-cli',
        usage: {
          estimated: true,
          inputTokens: Math.ceil(promptText.length / 4),
          outputTokens: Math.ceil(cleanText.length / 4),
        },
      });
    });

    if (customArgs) {
      child.stdin.write(promptText, 'utf8');
    }
    child.stdin.end();
  });
}
