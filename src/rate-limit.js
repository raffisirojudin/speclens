/** Simple in-memory sliding-window rate limiter. */
export class RateLimiter {
  /**
   * @param {{windowMs: number, max: number, now?: () => number}} options
   */
  constructor({ windowMs, max, now = Date.now }) {
    this.windowMs = windowMs;
    this.max = max;
    this.now = now;
    /** @type {Map<string, number[]>} */
    this.hits = new Map();
    this.cleanupTimer = setInterval(() => this.cleanup(), Math.max(windowMs, 60_000));
    this.cleanupTimer.unref?.();
  }

  /**
   * Register a hit for a key.
   * @param {string} key
   * @returns {{allowed: boolean, remaining: number, retryAfterSeconds: number}}
   */
  hit(key) {
    const now = this.now();
    const cutoff = now - this.windowMs;
    let timestamps = this.hits.get(key);
    if (!timestamps) {
      timestamps = [];
      this.hits.set(key, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift();

    if (timestamps.length >= this.max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((timestamps[0] + this.windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    timestamps.push(now);
    return { allowed: true, remaining: this.max - timestamps.length, retryAfterSeconds: 0 };
  }

  cleanup() {
    const cutoff = this.now() - this.windowMs;
    for (const [key, timestamps] of this.hits) {
      while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift();
      if (timestamps.length === 0) this.hits.delete(key);
    }
  }

  dispose() {
    clearInterval(this.cleanupTimer);
    this.hits.clear();
  }
}
