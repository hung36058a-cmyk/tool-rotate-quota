import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampInt,
  normalizeAntiBan,
  normalizeRotation,
  jitterDelay,
  nextRotationIndex,
  RateLimiter,
} from '../src/anti-ban.mjs';
import { normalizeConfig } from '../src/config.mjs';

test('clampInt: parses, clamps and falls back', () => {
  assert.equal(clampInt('5', 0, 100, 0), 5);
  assert.equal(clampInt('999', 0, 100, 0), 100);
  assert.equal(clampInt('-5', 0, 100, 0), 0);
  assert.equal(clampInt('abc', 0, 100, 7), 7);
  assert.equal(clampInt(undefined, 0, 100, 7), 7);
});

test('normalizeAntiBan: defaults and clamps', () => {
  assert.deepEqual(normalizeAntiBan(undefined), { enabled: false, minIntervalMs: 0, maxIntervalMs: 0, maxRpm: 0 });
  assert.deepEqual(normalizeAntiBan({ enabled: true, minIntervalMs: 999999, maxIntervalMs: -1, maxRpm: 500000 }), {
    enabled: true,
    minIntervalMs: 600000,
    maxIntervalMs: 0,
    maxRpm: 10000,
  });
});

test('normalizeRotation: defaults and rejects unknown mode', () => {
  assert.deepEqual(normalizeRotation(undefined), { mode: 'round-robin', intervalSec: 300, perRequests: 5 });
  assert.equal(normalizeRotation({ mode: 'bogus' }).mode, 'round-robin');
  assert.deepEqual(normalizeRotation({ mode: 'time', intervalSec: 12 }), { mode: 'time', intervalSec: 12, perRequests: 5 });
});

test('jitterDelay: deterministic edges, bounded range', () => {
  assert.equal(jitterDelay(0, 0), 0);
  assert.equal(jitterDelay(5, 5), 5);
  for (let i = 0; i < 200; i++) {
    const d = jitterDelay(2, 9);
    assert.ok(d >= 2 && d <= 9, `jitter out of range: ${d}`);
  }
});

test('nextRotationIndex: round-robin advances every call', () => {
  assert.equal(nextRotationIndex({ mode: 'round-robin', totalKeys: 3, currentIndex: 0 }), 1);
  assert.equal(nextRotationIndex({ mode: 'round-robin', totalKeys: 3, currentIndex: 2 }), 0);
  assert.equal(nextRotationIndex({ mode: 'round-robin', totalKeys: 1, currentIndex: 0 }), 0);
});

test('nextRotationIndex: time mode holds until interval elapses', () => {
  const base = { mode: 'time', totalKeys: 3, intervalSec: 300, perRequests: 5, uses: 0 };
  assert.equal(nextRotationIndex({ ...base, currentIndex: 0, sinceAt: 0, now: 1000 }), 0);
  assert.equal(nextRotationIndex({ ...base, currentIndex: 0, sinceAt: 0, now: 300 * 1000 }), 1);
});

test('nextRotationIndex: requests mode holds until uses reached', () => {
  const base = { mode: 'requests', totalKeys: 3, intervalSec: 300, perRequests: 5, sinceAt: 0 };
  assert.equal(nextRotationIndex({ ...base, currentIndex: 0, uses: 4 }), 0);
  assert.equal(nextRotationIndex({ ...base, currentIndex: 0, uses: 5 }), 1);
});

test('RateLimiter: disabled antiBan never waits', () => {
  const rl = new RateLimiter();
  assert.equal(rl.nextDelayMs('k', { enabled: false }, 0), 0);
});

test('RateLimiter: enforces minimum gap', () => {
  const rl = new RateLimiter();
  const antiBan = { enabled: true, minIntervalMs: 500, maxIntervalMs: 500, maxRpm: 0 };
  rl.record('k', 0);
  assert.equal(rl.nextDelayMs('k', antiBan, 100), 400);
  assert.equal(rl.nextDelayMs('k', antiBan, 500), 0);
});

test('RateLimiter: caps requests per minute', () => {
  const rl = new RateLimiter();
  const antiBan = { enabled: true, minIntervalMs: 0, maxIntervalMs: 0, maxRpm: 2 };
  rl.record('k', 0);
  rl.record('k', 0);
  assert.equal(rl.nextDelayMs('k', antiBan, 0), 60000);
  assert.equal(rl.nextDelayMs('k', antiBan, 60000), 0);
});

test('normalizeConfig: adds rotation + antiBan to providers', () => {
  const cfg = normalizeConfig({
    routing: {},
    providers: [
      { id: 'p1', type: 'openai-compat', rotation: { mode: 'requests', perRequests: 7 }, antiBan: { enabled: true, minIntervalMs: 100 } },
      { id: 'p2', type: 'openai-compat' },
    ],
  });
  assert.deepEqual(cfg.providers[0].rotation, { mode: 'requests', intervalSec: 300, perRequests: 7 });
  assert.deepEqual(cfg.providers[0].antiBan, { enabled: true, minIntervalMs: 100, maxIntervalMs: 0, maxRpm: 0 });
  assert.deepEqual(cfg.providers[1].rotation, { mode: 'round-robin', intervalSec: 300, perRequests: 5 });
  assert.deepEqual(cfg.providers[1].antiBan, { enabled: false, minIntervalMs: 0, maxIntervalMs: 0, maxRpm: 0 });
});
