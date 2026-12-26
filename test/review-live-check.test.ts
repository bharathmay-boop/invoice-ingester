import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { liveCheck, withTaxId } from "../lib/extract/live-check.ts";
import { parseExtraction, type ExtractedInvoice } from "../lib/extract/schema.ts";

const invoice: ExtractedInvoice = {
  vendor_name: "Acme",
  vendor_address: null,
  tax_id: "29ABCDE1234F1Z5",
  tax_id_kind: "gstin",
  invoice_number: "A-1",
  invoice_date: "2026-04-01",
  currency: "INR",
  line_items: [{ description: "Paper", item_code: null, quantity: 1, unit: null, unit_price: 100, amount: 100 }],
  subtotal: 100,
  taxes: [],
  taxes_read: true,
  adjustments: [{ label: "Discount", amount: -10 }],
  total: 90,
};

test("a discount is part of the sum, as it is when saved", () => {
  assert.equal(liveCheck(invoice, 1).confirmed, true);
});

test("the tolerance from settings is the one used", () => {
  const out = { ...invoice, total: 95 };
  assert.equal(liveCheck(out, 1).confirmed, false);
  assert.equal(liveCheck(out, 5).confirmed, true);
});

test("a total of zero is not offered as confirmed", () => {
  const zero = {
    ...invoice,
    adjustments: [],
    subtotal: 0,
    total: 0,
    line_items: [{ ...invoice.line_items[0], unit_price: 0, amount: 0 }],
  };
  const check = liveCheck(zero, 1);
  assert.equal(check.confirmed, false);
  assert.deepEqual(check.problems, []);
  assert.equal(check.warnings.length, 1);
});

test("a difference is written in the invoice's own currency", () => {
  const out = liveCheck({ ...invoice, currency: "USD", total: 200 }, 1);
  assert.match(out.problems[0], /USD 110\.00/);
  assert.doesNotMatch(out.problems[0], /Rs/);
});

test("clearing the tax number clears its kind, so the invoice still saves", () => {
  const cleared = withTaxId(invoice, "");
  assert.equal(cleared.tax_id_kind, null);
  assert.equal(parseExtraction(cleared).ok, true);
  assert.equal(withTaxId(cleared, "de123456789").tax_id_kind, "gstin");
});

test("a discount can be typed, minus sign first", async () => {
  const { typedNumber } = await import("../lib/extract/typed-number.ts");
  assert.equal(typedNumber("-"), undefined);
  assert.equal(typedNumber(""), undefined);
  assert.equal(typedNumber("-10.5"), -10.5);
  assert.equal(typedNumber("-1,000"), -1000);
  assert.equal(typedNumber("-1,00,000.50"), -100000.5);
  assert.equal(typedNumber("-1,50"), undefined);
  const form = await readFile(new URL("../app/review/[id]/review-form.tsx", import.meta.url), "utf8");
  // The box keeps what was typed while it is not yet a number.
  assert.match(form, /label="Charge amount"\s+signed/);
  assert.match(form, /value=\{text \?\? value \?\? ""\}/);
});
