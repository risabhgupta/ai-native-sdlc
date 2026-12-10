import assert from "node:assert/strict";
import { test } from "node:test";
import { createConverter } from "../src/converter.js";

test("converts with the provider's rate", async () => {
  const convert = createConverter(async () => 2);
  assert.equal(await convert(10, "EUR", "USD"), 20);
  assert.equal(await convert(10, "EUR", "EUR"), 10);
});
