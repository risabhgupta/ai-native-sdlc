import assert from "node:assert/strict";
import { test } from "node:test";
import { productUrl } from "../src/product.js";

test("builds the address of a product", () => {
  assert.equal(productUrl({ id: 7, title: "Blue Shoe" }), "/products/7/blue-shoe");
});
