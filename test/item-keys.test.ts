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

test("punctuation does not change the key of a bare container word", () => {
  assert.equal(normalize("Boxes!"), normalize("Boxes"));
});

test("stored keys that the change moves are rewritten, and only those", async () => {
  const { rekeyItems } = await import("../lib/items/rekey.ts");
  const writes: unknown[][] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.startsWith("UPDATE")) writes.push(params!);
      const rows = sql.includes("AS name") && sql.includes("FROM item ")
        ? []
        : sql.includes("FROM item_alias") && sql.includes("AS name")
          ? [{ id: "b", name: "Paper", key: "paper" }]
          : [];
      return { rows: sql.includes("canonical_name AS name") ? [{ id: "a", name: "कागज़", key: "" }] : rows };
    },
  };
  const result = await rekeyItems(client as never);
  assert.deepEqual(writes, [["a", "कागज़".normalize("NFKC")]]);
  assert.equal(result.updated, 1);
});
