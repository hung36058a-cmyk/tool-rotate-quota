import { callOpenAiCompat } from './openai-compat.mjs';
import { callGeminiApi } from './gemini-api.mjs';
import { callAnthropicApi } from './anthropic-api.mjs';
import { callGeminiCli } from './gemini-cli.mjs';
import { callCodexCli } from './codex-cli.mjs';
import { callAgyCli } from './agy-cli.mjs';
import { callDeepSeekHarness } from './deepseek-harness.mjs';
import { ProviderError } from './common.mjs';

export const ADAPTERS = {
  'openai-compat': callOpenAiCompat,
  'gemini-api': callGeminiApi,
  'anthropic-api': callAnthropicApi,
  'gemini-cli': callGeminiCli,
  'codex-cli': callCodexCli,
  'agy-cli': callAgyCli,
  'deepseek-harness': callDeepSeekHarness,
};

export const CLI_PROVIDER_TYPES = new Set(['gemini-cli', 'codex-cli', 'agy-cli', 'deepseek-harness']);

export function isCliProvider(type) {
  return CLI_PROVIDER_TYPES.has(type);
}

export async function invokeAdapter({ provider, apiKey, request, onDelta }) {
  const fn = ADAPTERS[provider.type];
  if (!fn) {
    throw new ProviderError(`Adapter không hỗ trợ: ${provider.type}`, {
      category: 'auth_error',
      retryable: true,
    });
  }
  const result = await fn({ provider, apiKey, request, onDelta });
  if (!result.text?.trim() && !result.toolCalls?.length) {
    throw new ProviderError('Provider không trả về nội dung.', { category: 'transient', retryable: true });
  }
  return result;
}
