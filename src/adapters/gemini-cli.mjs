import { ProviderError, flattenMessagesForCli, spawnCli } from './common.mjs';

function classifyCliError(code, stderr, stdout) {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (combined.includes('429') || combined.includes('rate limit') || combined.includes('too many requests')) {
    return new ProviderError(`Gemini CLI rate limit: ${stderr.slice(0, 240)}`, {
      category: 'rate_limit',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('quota') || combined.includes('resource_exhausted') || combined.includes('limit reached')) {
    return new ProviderError(`Gemini CLI hết hạn mức: ${stderr.slice(0, 240)}`, {
      category: 'quota_exhausted',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('login') || combined.includes('authenticate') || combined.includes('unauthorized')) {
    return new ProviderError(`Gemini CLI chưa đăng nhập: ${stderr.slice(0, 240)}`, {
      category: 'auth_error',
      status: code,
      retryable: true,
    });
  }
  return new ProviderError(`Gemini CLI lỗi (exit ${code}): ${(stderr || stdout).slice(0, 240)}`, {
    category: 'transient',
    status: code,
    retryable: true,
  });
}

/**
 * Official Gemini CLI worker adapter (uses the user's authenticated Google / Gemini AI Pro account).
 * Passes the UTF-8 prompt over stdin to avoid Windows shell escaping & length limits.
 */
export function callGeminiCli({ provider, request, onDelta }) {
  return new Promise((resolve, reject) => {
    const cmd = provider.cliCommand || 'gemini';
    const args = Array.isArray(provider.cliArgs) && provider.cliArgs.length > 0
      ? [...provider.cliArgs]
      : ['-p', 'Answer the prompt provided on standard input. Respond directly in the same language.'];

    if (provider.model && !args.includes('-m') && !args.includes('--model')) {
      args.unshift('-m', provider.model);
    }

    const promptText = flattenMessagesForCli(request);
    const timeoutMs = Math.max(10000, Number(provider.timeoutMs) || 180000);

    let child;
    try {
      child = spawnCli(cmd, args);
    } catch (err) {
      return reject(
        new ProviderError(`Không khởi chạy được Gemini CLI (${cmd}): ${err.message}`, {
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
      reject(new ProviderError(`Gemini CLI quá thời gian (${Math.round(timeoutMs / 1000)}s)`, {
        category: 'transient',
        retryable: true,
      }));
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
        new ProviderError(`Không tìm thấy lệnh "${cmd}" (hãy cài @google/gemini-cli và đăng nhập): ${err.message}`, {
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
        return reject(classifyCliError(code, stderr, stdout));
      }
      const cleanText = stdout.trim();
      if (!cleanText) {
        return reject(new ProviderError(`Gemini CLI trả về rỗng. Stderr: ${stderr.slice(0, 200)}`, {
          category: 'transient',
          retryable: true,
        }));
      }
      resolve({
        text: cleanText,
        toolCalls: [],
        stopReason: 'end_turn',
        model: provider.model || 'gemini-cli',
        usage: {
          estimated: true,
          inputTokens: Math.ceil(promptText.length / 4),
          outputTokens: Math.ceil(cleanText.length / 4),
        },
      });
    });

    child.stdin.write(promptText, 'utf8');
    child.stdin.end();
  });
}
