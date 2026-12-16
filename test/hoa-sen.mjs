// Run in the Windows session signed into Antigravity. Never modify the live router's pin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, normalizeConfig } from '../src/config.mjs';
import { ChatMemory, splitAnswer } from '../src/chat-memory.mjs';
import { QuotaRouter } from '../src/router.mjs';
import { RouterState } from '../src/state.mjs';

const mode = process.argv[2];
const ask = 'Ghi nhớ dự án mẫu tên Hoa Sen. Trả lời một dòng.';
const question = 'Dự án tên gì?';
const summary = 'Đã ghi nhớ tên dự án mẫu là Hoa Sen.';
const get = async route => {
  const r = await fetch('http://127.0.0.1:8787/api/' + route, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Error('router');
  return r.json();
};

async function run() {
  if (!['--check', '--live'].includes(mode)) throw Error('mode');
  const { config, health, activeRequests } = await get('state');
  const choices = config.providers.filter(p => p.enabled && p.type === 'agy-cli' && !p.isMainFallback);
  if (choices.length !== 1 || activeRequests.length) throw Error('ready');
  const p = choices[0];
  if (Object.values(health).some(h => h.providerId === p.id && h.cooldownRemainingSec > 0)) throw Error('cooldown');
  const thread = (await get('memory')).threads.find(t => t.title === ask && t.count === 1);
  if (!thread || !/^[a-f0-9]{16}$/.test(thread.id)) throw Error('sample');
  const record = await get('memory?id=' + thread.id);
  const turn = record.turns[0];
  if (record.turns.length !== 1 || turn.ask !== ask || !turn.provider.startsWith('Codex CLI')
      || splitAnswer(turn.summary).summary !== summary) throw Error('sample');
  // Only the allowlisted sample question and summary enter this disposable copy.
  const cfg = normalizeConfig({ providers: [{ type: p.type, id: p.id, name: 'Antigravity CLI',
    model: p.model, models: p.models, timeoutMs: p.timeoutMs }] });
  const store = { get: () => cfg };
  const state = new RouterState(store);
  const router = new QuotaRouter(store, state);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-recall-'));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    const memory = new ChatMemory(dir, router, state);
    const id = thread.id;
    memory.save({ id, title: ask, notes: '', turns: [{ ask: turn.ask, summary: splitAnswer(turn.summary).summary }] });
    let answer = '';
    state.saveOutput = output => { answer = output.text; return { id: 'sample' }; };
    const execute = router.execute.bind(router);
    let expectRecall = true;
    router.execute = async (request, options) => {
      if (request.system.includes('Hoa Sen') !== expectRecall) throw Error('isolation');
      if (mode === '--live' && expectRecall) return execute(request, options);
      return { text: 'Dry run', provider: cfg.providers[0], keyEntry: {} };
    };
    await memory.send({ id, prompt: question }, undefined, 'recall-test');
    const recalled = /\bHoa Sen\b/i.test(answer);
    expectRecall = false;
    await memory.send({ prompt: question }, undefined, 'isolation-test');
    if (mode === '--live') {
      const result = { at: Date.now(), recalled, isolated: true, provider: state.history[0].activeProviderId };
      fs.writeFileSync(path.join(DATA_DIR, 'hoa-sen-test.json'), JSON.stringify(result));
      if (!recalled) throw Error('answer');
    }
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(err => {
  const code = ['mode','router','ready','cooldown','sample','isolation','answer'].includes(err.message)
    ? err.message : 'connection or CLI';
  if (mode === '--live') fs.appendFileSync(path.join(DATA_DIR, 'hoa-sen-update.log'), 'test: ' + code + '\n');
  console.error('Hoa Sen test failed (' + code + ')');
  process.exitCode = 1;
});
