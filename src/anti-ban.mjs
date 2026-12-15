// Auto-rotate + anti-ban helpers for API providers (ChatGPT Business / OpenAI-compatible).
// Pure logic, no I/O — unit-testable without the router running.
//
// Two concerns, kept separate on purpose:
//   * rotation  — WHICH key is tried first (still keeps the rest as failover).
//   * anti-ban  — WHEN a request may fire (jitter, min gap, requests-per-minute cap).

const ROTATION_MODES = new Set(['round-robin', 'time', 'requests']);

export function clampInt(value, min, max, fallback = 0) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeAntiBan(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(r.enabled),
    minIntervalMs: clampInt(r.minIntervalMs, 0, 600000, 0),
    maxIntervalMs: clampInt(r.maxIntervalMs, 0, 600000, 0),
    maxRpm: clampInt(r.maxRpm, 0, 10000, 0),
  };
}

export function normalizeRotation(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const mode = ROTATION_MODES.has(r.mode) ? r.mode : 'round-robin';
  return {
    mode,
    intervalSec: clampInt(r.intervalSec, 1, 86400, 300),
    perRequests: clampInt(r.perRequests, 1, 100000, 5),
  };
}

// Random delay inside [minMs, maxMs]. Deterministic at the edges: hi===lo returns hi, both 0 returns 0.
export function jitterDelay(minMs, maxMs) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  if (hi === 0) return 0;
  if (hi === lo) return hi;
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

// Pick the next key index for a provider. Pure: callers pass in the current state.
// Returns the new index (may equal currentIndex when the rotation window has not elapsed).
export function nextRotationIndex({
  mode,
  totalKeys,
  currentIndex,
  sinceAt,
  uses,
  intervalSec,
  perRequests,
  now = Date.now(),
}) {
  if (totalKeys <= 1) return 0;
  let idx = Number.isFinite(currentIndex) ? currentIndex : 0;

  if (mode === 'time') {
    if (now - sinceAt >= intervalSec * 1000) {
      idx = (idx + 1) % totalKeys;
    }
  } else if (mode === 'requests') {
    if (uses >= perRequests) {
      idx = (idx + 1) % totalKeys;
    }
  } else {
    // round-robin: advance every call
    idx = (currentIndex + 1) % totalKeys;
  }
  return idx;
}

// Sliding-window rate limiter. Tracks the last fired timestamp and a 60s request window per key.
export class RateLimiter {
  constructor() {
    this.lastAt = new Map(); // key -> last fired timestamp
    this.windows = new Map(); // key -> { windowStart, count }
  }

  // How long to wait before the next request for `key` is allowed, in ms. 0 = fire now.
  nextDelayMs(key, antiBan, now = Date.now()) {
    if (!antiBan?.enabled) return 0;
    let delay = 0;

    const minGap = antiBan.minIntervalMs || 0;
    const maxGap = Math.max(minGap, antiBan.maxIntervalMs || minGap);
    const gap = jitterDelay(minGap, maxGap);
    if (gap > 0) {
      const lastAt = this.lastAt.get(key) || 0;
      const since = now - lastAt;
      if (since < gap) delay = Math.max(delay, gap - since);
    }

    const maxRpm = antiBan.maxRpm || 0;
    if (maxRpm > 0) {
      let w = this.windows.get(key);
      if (!w || now - w.windowStart >= 60000) w = { windowStart: now, count: 0 };
      if (w.count >= maxRpm) {
        delay = Math.max(delay, Math.max(0, 60000 - (now - w.windowStart)));
      }
    }

    return delay;
  }

  record(key, now = Date.now()) {
    this.lastAt.set(key, now);
    let w = this.windows.get(key);
    if (!w || now - w.windowStart >= 60000) {
      w = { windowStart: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count += 1;
  }
}
