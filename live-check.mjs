import { callCodexCli } from './src/adapters/codex-cli.mjs';

const seat = process.argv[2] || 'seat-1';
const home = `E:/012_project/github/repo-ban-than/tool-rotate-quota/data/codex-seats/${seat}`;

try {
  const r = await callCodexCli({
    provider: { cliCommand: 'codex', cliHome: home, timeoutMs: 120000 },
    request: { messages: [{ role: 'user', content: 'Reply with exactly one word: OK' }] },
  });
  console.log(`SEAT=${seat} MODEL=${r.model}`);
  console.log(`TEXT=${JSON.stringify(String(r.text).slice(0, 120))}`);
} catch (e) {
  console.error(`ERR=${e.message}`);
  process.exit(1);
}
