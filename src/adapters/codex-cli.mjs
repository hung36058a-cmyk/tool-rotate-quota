import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ProviderError, flattenMessagesForCli, spawnCli } from './common.mjs';

export function listCodexModels(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    return cache.models.filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => m.slug);
  } catch { return []; }
}

export function codexMetrics(stdout, stderr) {
  let model = stderr.match(/^model:\s*(\S+)/mi)?.[1];
  let usage;
  for (const line of stdout.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (typeof event?.model === 'string') model = event.model;
    if (event?.type === 'turn.completed' && Number.isFinite(event.usage?.input_tokens)
        && Number.isFinite(event.usage.output_tokens)) {
      usage = { inputTokens: event.usage.input_tokens, outputTokens: event.usage.output_tokens };
    }
  }
  return { model, usage };
}

function classifyCodexError(code, stderr, stdout) {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (combined.includes('429') || combined.includes('rate limit') || combined.includes('too many requests')) {
    return new ProviderError(`Codex CLI rate limit: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'rate_limit',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('usage limit') || combined.includes('quota') || combined.includes('limit reached')) {
    return new ProviderError(`Codex CLI hết hạn mức: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'quota_exhausted',
      status: code,
      retryable: true,
    });
  }
  if (combined.includes('login') || combined.includes('auth') || combined.includes('not logged in')) {
    return new ProviderError(`Codex CLI chưa đăng nhập: ${(stderr || stdout).slice(0, 240)}`, {
      category: 'auth_error',
      status: code,
      retryable: true,
    });
  }
  return new ProviderError(`Codex CLI lỗi (exit ${code}): ${(stderr || stdout).slice(0, 240)}`, {
    category: 'transient',
    status: code,
    retryable: true,
  });
}

/**
 * Official OpenAI Codex CLI worker adapter (uses the user's authenticated ChatGPT Plus / Pro account).
 * Uses `codex exec --skip-git-repo-check --ephemeral --color never -o <tmpFile> -`
 * reading UTF-8 prompt from stdin and capturing the clean final assistant message from `-o`.
 */
export function callCodexCli({ provider, request, onDelta }) {
  return new Promise((resolve, reject) => {
    const cmd = provider.cliCommand || 'codex';
    const tmpOutFile = path.join(os.tmpdir(), `codex-out-${crypto.randomBytes(6).toString('hex')}.txt`);
    const customArgs = Array.isArray(provider.cliArgs) && provider.cliArgs.length > 0;
    const args = customArgs
      ? [...provider.cliArgs]
      : ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-o', tmpOutFile, '-'];

    if (provider.model && !args.includes('-m') && !args.includes('--model')) {
      const execIdx = args.indexOf('exec');
      if (execIdx >= 0) {
        args.splice(execIdx + 1, 0, '-m', provider.model);
      } else {
        args.unshift('-m', provider.model);
      }
    }

    const promptText = flattenMessagesForCli(request);
    const timeoutMs = Math.max(15000, Number(provider.timeoutMs) || 180000);

    // Each ChatGPT Business seat lives in its own CODEX_HOME (separate auth.json).
    // Fall back to the default ~/.codex when the provider has no seat home configured.
    const cliHome = provider.cliHome || '';
    const spawnEnv = { ...process.env, NO_COLOR: '1' };
    if (cliHome) spawnEnv.CODEX_HOME = cliHome;

    const cleanupTmp = () => {
      try {
        if (fs.existsSync(tmpOutFile)) fs.unlinkSync(tmpOutFile);
      } catch {}
    };

    let child;
    try {
      child = spawnCli(cmd, args, { env: spawnEnv });
    } catch (err) {
      cleanupTmp();
      return reject(
        new ProviderError(`Không khởi chạy được Codex CLI (${cmd}): ${err.message}`, {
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
      cleanupTmp();
      reject(
        new ProviderError(`Codex CLI quá thời gian (${Math.round(timeoutMs / 1000)}s)`, {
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
      cleanupTmp();
      reject(new ProviderError('Request đã bị huỷ', { category: 'transient', retryable: false }));
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (customArgs && onDelta && text) onDelta({ type: 'text', text });
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupTmp();
      reject(
        new ProviderError(`Không tìm thấy lệnh "${cmd}" (hãy cài @openai/codex và chạy codex login): ${err.message}`, {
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

      let cleanText = '';
      if (!customArgs && fs.existsSync(tmpOutFile)) {
        try {
          cleanText = fs.readFileSync(tmpOutFile, 'utf8').trim();
        } catch {}
      }
      cleanupTmp();

      if (customArgs) {
        cleanText = stdout.trim();
      }

      if (code !== 0) {
        return reject(classifyCodexError(code, stderr, stdout));
      }
      if (!cleanText) {
        return reject(
          new ProviderError(`Codex CLI trả về rỗng. Stderr: ${stderr.slice(0, 220)}`, {
            category: 'transient',
            retryable: true,
          })
        );
      }

      if (!customArgs && onDelta) {
        onDelta({ type: 'text', text: cleanText });
      }

      const metrics = customArgs ? {} : codexMetrics(stdout, stderr);
      resolve({
        text: cleanText,
        toolCalls: [],
        stopReason: 'end_turn',
        model: metrics.model || provider.model || 'codex-cli',
        usage: metrics.usage || {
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
