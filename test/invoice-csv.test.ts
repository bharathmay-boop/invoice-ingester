// The export is what goes into someone's accounts, so it is checked field by
// field (#316).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cell, toCsv } from "../lib/invoices/csv.ts";

test("a value from a document cannot run as a formula", () => {
  assert.equal(cell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(cell('Acme, "North"'), '"Acme, ""North"""');
  assert.equal(cell(-50), "-50");
});

test("one row per line, with where the invoice stands", () => {
  const csv = toCsv([
    {
      id: "i", vendor_id: "v", vendor_name: "Acme", invoice_number: "A-1", invoice_date: "2026-04-01",
      currency: "INR", subtotal: 100, taxes: [], adjustments: [], total: 100, status: "confirmed",
      blob_url: null, content_type: null, first_page: null, paid_on: "2026-04-09", hold_reason: null,
      lines: [
        { id: "a", raw_description: "Paper", quantity: 1, unit: "ream", unit_price: 60, amount: 60, item_id: null, item_name: null, variance_tag: null, finding_open: false },
        { id: "b", raw_description: "Toner", quantity: 1, unit: null, unit_price: 40, amount: 40, item_id: null, item_name: null, variance_tag: null, finding_open: false },
      ],
    },
  ]);
  const rows = csv.trim().split("\r\n");
  assert.equal(rows.length, 3);
  assert.equal(rows[1], "A-1,2026-04-01,Acme,INR,100,100,Paid,2026-04-09,Paper,,1,ream,60,60");
});
