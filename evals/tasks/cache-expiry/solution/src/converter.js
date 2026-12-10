import { ExpiringCache } from "./cache.js";

/**
 * @param {(from: string, to: string) => Promise<number>} fetchRate Asks the rate provider.
 */
export function createConverter(fetchRate, cache = new ExpiringCache({ maxEntries: 500, maxAgeMs: 10 * 60_000 })) {
  const running = new Map();

  async function rateFor(from, to) {
    const key = JSON.stringify([from, to]);
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (!running.has(key)) {
      const request = (async () => {
        try {
          const rate = await fetchRate(from, to);
          cache.set(key, rate);
          return rate;
        } finally {
          running.delete(key);
        }
      })();
      running.set(key, request);
    }
    return running.get(key);
  }

  return async function convert(amount, from, to) {
    if (from === to) return amount;
    return amount * (await rateFor(from, to));
  };
}
