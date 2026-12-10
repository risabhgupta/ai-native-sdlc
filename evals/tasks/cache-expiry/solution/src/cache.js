/** Keeps values for a limited time, and only the most recently used ones. */
export class ExpiringCache {
  // A Map iterates in insertion order, which is kept equal to the order of use.
  #entries = new Map();
  #maxEntries;
  #maxAgeMs;
  #now;

  constructor({ maxEntries, maxAgeMs, now = Date.now }) {
    this.#maxEntries = maxEntries;
    this.#maxAgeMs = maxAgeMs;
    this.#now = now;
  }

  get size() {
    this.#dropExpired();
    return this.#entries.size;
  }

  get(key) {
    this.#dropExpired();
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    this.#dropExpired();
    this.#entries.delete(key);
    this.#entries.set(key, { value, storedAt: this.#now() });
    if (this.#entries.size > this.#maxEntries) this.#entries.delete(this.#entries.keys().next().value);
  }

  #dropExpired() {
    const now = this.#now();
    for (const [key, { storedAt }] of this.#entries) {
      if (now - storedAt >= this.#maxAgeMs) this.#entries.delete(key);
    }
  }
}
