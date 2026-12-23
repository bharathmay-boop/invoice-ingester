import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the home page headline says what the product takes in (#305)", () => {
  const h1 = readFileSync("app/page.tsx", "utf8").match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  assert.equal(h1?.trim(), "All your invoices, turned into answers");
});
