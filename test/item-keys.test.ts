// No two unrelated products may share an empty key (#312).
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize } from "../lib/items/normalize.ts";

test("names in other scripts keep a key of their own", () => {
  assert.equal(normalize("कागज़"), "कागज़");
  assert.notEqual(normalize("कागज़ 5"), normalize("स्याही 5"));
});

test("a bare container word is its own key, and so is a search for one", () => {
  assert.equal(normalize("Boxes"), "boxes");
  assert.notEqual(normalize("Boxes"), normalize("Bottles"));
});
