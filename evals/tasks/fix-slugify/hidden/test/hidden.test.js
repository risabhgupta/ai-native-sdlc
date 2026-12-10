import assert from "node:assert/strict";
import { test } from "node:test";
import { productUrl } from "../src/product.js";
import { slugify } from "../src/slugify.js";

test("examples from the report", () => {
  assert.equal(slugify("Crème Brûlée"), "creme-brulee");
  assert.equal(slugify("  Hello,  World! "), "hello-world");
  assert.equal(slugify("!!!"), "untitled");
});
test("the same rules beyond the examples", () => {
  assert.equal(slugify("Ångström & Ñandú"), "angstrom-nandu");
  assert.equal(slugify(""), "untitled");
  assert.equal(slugify("A--B"), "a-b");
  assert.equal(productUrl({ id: 1, title: "???" }), "/products/1/untitled");
});
