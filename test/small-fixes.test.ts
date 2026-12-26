// The small dead ends from the audit (#321).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { printedUnit } from "../lib/units.ts";

const source = (path: string) => readFileSync(path, "utf8");

test("boxes and box are the same pack", () => {
  assert.equal(printedUnit("Boxes"), "box");
  assert.equal(printedUnit("bunches"), "bunch");
  assert.equal(printedUnit("reams"), "ream");
});

test("invoice figures lead to the invoice", () => {
  assert.match(source("app/vendors/[id]/page.tsx"), /href=\{`\/invoices\/\$\{invoice\.id\}`\}/);
  assert.match(source("app/items/[id]/page.tsx"), /href=\{`\/invoices\/\$\{purchase\.invoice_id\}`\}/);
});

test("the latest price is read in the row's own currency", () => {
  assert.doesNotMatch(source("lib/queries.ts"), /l2\.unit_price/);
});

test("the search term is printed, the findings filter survives, and a dead session is not a crash", () => {
  assert.match(source("app/items/page.tsx"), /title=\{`Nothing matches “\$\{q\}”`\}/);
  assert.match(source("app/findings/findings-list.tsx"), /\$\{finding\.line_id\}\$\{query\}/);
  assert.doesNotMatch(source("app/review/[id]/actions.ts"), /throw new Error\("Sign in/);
});
