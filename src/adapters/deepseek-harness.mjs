import { ProviderError, flattenMessagesForCli, spawnCli } from './common.mjs';

function classifyDshError(code, stderr, stdout) {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (combined.includes('429') || combined.includes('rate limit') || combined.includes('too many requests')) {
    return new ProviderError(`DeepSeek Harness rate limit: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'rate_limit',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('quota') || combined.includes('insufficient') || combined.includes('balance')) {
    return new ProviderError(`DeepSeek Harness hết hạn mức: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'quota_exhausted',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('api key') || combined.includes('unauthorized') || combined.includes('401') || combined.includes('not configured')) {
    return new ProviderError(`DeepSeek Harness chưa cấu hình key/auth: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'auth_error',
      status: code,
      retryable: true,
    });
  }
  return new ProviderError(`DeepSeek Harness lỗi (exit ${code}): ${(stderr || stdout).slice(0, 240)}`, {
    category: 'transient',
    status: code,
    retryable: true,
  });
}

/**
 * DeepSeek Harness (`dsh`) headless CLI adapter.
 * Runs `dsh --profile headless -` reading UTF-8 prompt from stdin.
 * Final clean answer is emitted to stdout.
 */
export function callDeepSeekHarness({ provider, request, onDelta }) {
  return new Promise((resolve, reject) => {
    const cmd = provider.cliCommand || 'dsh';
    const args =
      Array.isArray(provider.cliArgs) && provider.cliArgs.length > 0
        ? [...provider.cliArgs]
        : ['--profile', 'headless', '-'];

    const promptText = flattenMessagesForCli(request);
    const timeoutMs = Math.max(15000, Number(provider.timeoutMs) || 180000);

    let child;
    try {
      child = spawnCli(cmd, args);
    } catch (err) {
      return reject(
        new ProviderError(`Không khởi chạy được DeepSeek Harness (${cmd}): ${err.message}`, {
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
        new ProviderError(`DeepSeek Harness quá thời gian (${Math.round(timeoutMs / 1000)}s)`, {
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
        new ProviderError(`Không tìm thấy lệnh "${cmd}" (hãy cài @deepseek-ai/dsh): ${err.message}`, {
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
        return reject(classifyDshError(code, stderr, stdout));
      }
      const cleanText = stdout.trim();
      if (!cleanText) {
        return reject(
          new ProviderError(`DeepSeek Harness trả về rỗng. Stderr: ${stderr.slice(0, 220)}`, {
            category: 'transient',
            retryable: true,
          })
        );
      }
      resolve({
        text: cleanText,
        toolCalls: [],
        stopReason: 'end_turn',
        model: provider.model || 'deepseek-harness',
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
