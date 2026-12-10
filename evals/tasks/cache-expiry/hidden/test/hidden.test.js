import assert from "node:assert/strict";
import { test } from "node:test";
import { ExpiringCache } from "../src/cache.js";
import { createConverter } from "../src/converter.js";

function cacheAt(maxEntries, maxAgeMs) {
  const clock = { time: 1000 };
  return { clock, cache: new ExpiringCache({ maxEntries, maxAgeMs, now: () => clock.time }) };
}

test("expires at exactly the maximum age, and set restarts it", () => {
  const { clock, cache } = cacheAt(5, 100);
  cache.set("a", 1);
  clock.time += 99;
  assert.equal(cache.get("a"), 1);
  clock.time += 1;
  assert.equal(cache.get("a"), undefined, "reading does not extend the life of an entry");
  assert.equal(cache.size, 0);
  cache.set("b", 1);
  clock.time += 60;
  cache.set("b", 2);
  clock.time += 60;
  assert.equal(cache.get("b"), 2);
});
test("drops the least recently used, but expired entries first", () => {
  const { clock, cache } = cacheAt(2, 100);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.get("a");
  cache.set("c", 3);
  assert.deepEqual([cache.get("a"), cache.get("b"), cache.get("c")], [1, undefined, 3]);

  const other = cacheAt(2, 100);
  other.cache.set("old", 1);
  other.clock.time += 50;
  other.cache.set("young", 2);
  other.cache.get("old");
  other.clock.time += 50;
  other.cache.set("new", 3);
  assert.equal(other.cache.get("young"), 2);
  assert.equal(clock.time, 1000);
});
test("replacing a key at the limit drops nothing, and falsy values count", () => {
  const { cache } = cacheAt(2, 100);
  cache.set("a", 0);
  cache.set("b", null);
  cache.set("a", false);
  assert.equal(cache.size, 2);
  assert.equal(cache.get("a"), false);
  assert.equal(cache.get("b"), null);
});
test("the converter remembers rates, per direction", async () => {
  const requests = [];
  const convert = createConverter(async (from, to) => (requests.push(from + to), from === "EUR" ? 2 : 0.5));
  assert.equal(await convert(1, "EUR", "USD"), 2);
  assert.equal(await convert(3, "EUR", "USD"), 6);
  assert.equal(await convert(4, "USD", "EUR"), 2);
  assert.deepEqual(requests, ["EURUSD", "USDEUR"]);
});
test("simultaneous conversions share a request, and failures are retried", async () => {
  let requests = 0;
  const convert = createConverter(async () => {
    if (++requests === 1) throw new Error("offline");
    return 2;
  });
  const results = await Promise.allSettled([convert(1, "EUR", "USD"), convert(2, "EUR", "USD")]);
  assert.deepEqual(results.map(({ status }) => status), ["rejected", "rejected"]);
  assert.equal(requests, 1);
  assert.equal(await convert(1, "EUR", "USD"), 2);
});
