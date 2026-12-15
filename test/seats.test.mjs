import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig, ConfigStore } from '../src/config.mjs';
import { RouterState } from '../src/state.mjs';
import { QuotaRouter } from '../src/router.mjs';

test('normalizeConfig keeps cliHome + enabled seats only', () => {
  const cfg = normalizeConfig({
    providers: [
      {
        id: 'p',
        type: 'codex-cli',
        seats: [
          { id: 's1', label: 'S1', cliHome: 'H1' },
          { id: 's2', label: 'S2', cliHome: 'H2', enabled: false },
          { id: 's3', label: 'S3', cliHome: '' },
        ],
      },
    ],
  });
  const p = cfg.providers[0];
  // s3 has empty cliHome -> dropped; s2 kept with enabled=false (router filters it).
  assert.equal(p.seats.length, 2);
  assert.equal(p.seats[0].id, 's1');
  assert.equal(p.seats[0].cliHome, 'H1');
  assert.equal(p.seats[1].id, 's2');
  assert.equal(p.seats[1].enabled, false);
});

test('buildCandidates rotates round-robin across 3 ChatGPT Business seats', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seats-'));
  const store = new ConfigStore(path.join(tmp, 'config.json'));
  store.save({
    providers: [
      {
        id: 'cb',
        name: 'ChatGPT Business',
        type: 'codex-cli',
        enabled: true,
        priority: 1,
        seats: [
          { id: 'seat-1', label: 'Seat 1', cliHome: 'H1' },
          { id: 'seat-2', label: 'Seat 2', cliHome: 'H2' },
          { id: 'seat-3', label: 'Seat 3', cliHome: 'H3' },
        ],
      },
    ],
  });

  const state = new RouterState(store);
  const router = new QuotaRouter(store, state);

  const first = router.buildCandidates().map((c) => c.keyEntry.id);
  const second = router.buildCandidates().map((c) => c.keyEntry.id);
  const third = router.buildCandidates().map((c) => c.keyEntry.id);

  assert.deepEqual(first, ['seat-1', 'seat-2', 'seat-3']);
  assert.deepEqual(second, ['seat-2', 'seat-3', 'seat-1']);
  assert.deepEqual(third, ['seat-3', 'seat-1', 'seat-2']);

  // Each candidate carries its own CODEX_HOME for the adapter.
  const fourth = router.buildCandidates();
  assert.equal(fourth[0].keyEntry.cliHome, 'H1');
  assert.equal(fourth[1].keyEntry.cliHome, 'H2');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('codex-cli without seats keeps single CLI Account entry', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seats-'));
  const store = new ConfigStore(path.join(tmp, 'config.json'));
  store.save({
    providers: [{ id: 'cb', name: 'Codex', type: 'codex-cli', enabled: true, priority: 1 }],
  });
  const state = new RouterState(store);
  const router = new QuotaRouter(store, state);
  const cands = router.buildCandidates();
  assert.equal(cands.length, 1);
  assert.equal(cands[0].keyEntry.id, 'cli');
  assert.equal(cands[0].keyEntry.cliHome, '');
  fs.rmSync(tmp, { recursive: true, force: true });
});
