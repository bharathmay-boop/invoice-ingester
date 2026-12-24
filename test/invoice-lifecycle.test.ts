// What can happen to a saved invoice (#313). The guards are WHERE clauses, so
// they are tested against real Postgres with the real migrations.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIONS, STATE, stateOf } from "../lib/invoices/next-step.ts";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

const db = configured ? await import("../lib/db.ts") : null;
const life = configured ? await import("../lib/invoices/lifecycle.ts") : null;
const lists = configured ? await import("../lib/queries.ts") : null;

before(async () => {
  if (!db) return;
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  const dir = fileURLToPath(new URL("../db/migrations/", import.meta.url));
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    await db.query(await readFile(dir + file, "utf8"));
  }
});

after(async () => {
  if (!db) return;
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.pool.end();
});

let n = 0;
async function invoice(status = "confirmed", tag: string | null = null) {
  n += 1;
  const [v] = await db!.query<{ id: string }>(
    "INSERT INTO vendor (name, normalized_name) VALUES ($1, $1) RETURNING id",
    [`vendor ${n}`],
  );
  const [i] = await db!.query<{ id: string }>(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1, 'A-1', '2026-04-01', 100, 100, $2) RETURNING id`,
    [v.id, status],
  );
  await db!.query(
    `INSERT INTO line_item (invoice_id, raw_description, quantity, unit_price, amount, variance_tag)
     VALUES ($1, 'x', 1, 100, 100, $2)`,
    [i.id, tag],
  );
  return i.id;
}

const row = async (id: string) =>
  (await db!.query<{ status: string; paid_on: string | null; hold_reason: string | null }>(
    "SELECT status, paid_on, hold_reason FROM invoice WHERE id = $1",
    [id],
  ))[0];

test("each state has a main action and never more than three buttons", () => {
  for (const state of Object.keys(STATE) as (keyof typeof STATE)[]) {
    assert.ok(ACTIONS[state].length >= 1 && ACTIONS[state].length <= 3, state);
  }
  const base = { status: "confirmed", paid_on: null, hold_reason: null, blocking: 0 };
  assert.equal(stateOf(base), "ready");
  assert.equal(stateOf({ ...base, blocking: 2 }), "finding");
  assert.equal(stateOf({ ...base, blocking: 2, paid_on: "2026-04-02" }), "paid");
  assert.equal(stateOf({ ...base, status: "needs_review" }), "disagrees");
  assert.equal(stateOf({ ...base, status: "void", paid_on: "2026-04-02" }), "void");
});

test("a ready invoice is paid once, and the payment can be undone", { skip }, async () => {
  const id = await invoice();
  assert.equal(await life!.changeInvoice(id, "pay", "2026-04-05"), true);
  assert.equal(await life!.changeInvoice(id, "pay", "2026-04-06"), false);
  assert.equal(await life!.changeInvoice(id, "hold", "late"), false);
  assert.equal(await life!.changeInvoice(id, "unpay"), true);
  assert.equal((await row(id)).paid_on, null);
});

test("nothing held, disagreeing or void can be paid", { skip }, async () => {
  const finding = await invoice("confirmed", "billed_above_contract");
  const disagreeing = await invoice("needs_review");
  const voided = await invoice();
  await life!.changeInvoice(voided, "void");
  const held = await invoice();
  await life!.changeInvoice(held, "hold", "goods not received");
  for (const id of [finding, disagreeing, voided, held]) {
    assert.equal(await life!.changeInvoice(id, "pay", "2026-04-05"), false);
  }
  assert.equal((await row(held)).hold_reason, "goods not received");
  assert.equal(await life!.changeInvoice(held, "release"), true);
  assert.equal(await life!.changeInvoice(held, "pay", "2026-04-05"), true);
});

test("being billed below the contract does not hold an invoice", { skip }, async () => {
  const id = await invoice("confirmed", "billed_below_contract");
  assert.equal(await life!.changeInvoice(id, "pay", "2026-04-05"), true);
});

test("figures that disagree on the paper can be accepted", { skip }, async () => {
  const id = await invoice("needs_review");
  assert.equal(await life!.changeInvoice(id, "accept"), true);
  assert.equal((await row(id)).status, "confirmed");
});

test("a void invoice leaves spend and findings, and restore brings it back as it was", { skip }, async () => {
  const id = await invoice("needs_review", "billed_above_contract");
  const before = (await lists!.countFindings())[0].n;
  assert.equal(await life!.changeInvoice(id, "void"), true);
  assert.equal((await lists!.countFindings())[0].n, before - 1);
  assert.equal((await lists!.listFindings()).some((f) => f.invoice_id === id), false);
  assert.equal(await life!.changeInvoice(id, "restore"), true);
  assert.equal((await row(id)).status, "needs_review");
  assert.equal(await life!.changeInvoice(id, "restore"), false);
});

test("voiding takes an invoice out of spend and restoring puts it back", { skip }, async () => {
  const id = await invoice();
  const spend = async () => {
    const [{ vendor_id }] = await db!.query<{ vendor_id: string }>("SELECT vendor_id FROM invoice WHERE id = $1", [id]);
    return (await lists!.getVendor(vendor_id))!.spends.reduce((sum, s) => sum + s.spend, 0);
  };
  assert.equal(await spend(), 100);
  await life!.changeInvoice(id, "void");
  assert.equal(await spend(), 0);
  await life!.changeInvoice(id, "restore");
  assert.equal(await spend(), 100);
});

test("accepting a finding releases the invoice, until the answer changes", { skip }, async () => {
  const { setAccepted } = await import("../lib/contracts/accept.ts");
  const id = await invoice("confirmed", "billed_above_contract");
  const [line] = await db!.query<{ id: string }>("SELECT id FROM line_item WHERE invoice_id = $1", [id]);
  await db!.query("UPDATE line_item SET variance_impact = 20 WHERE id = $1", [line.id]);
  const open = (await lists!.countFindings())[0].n;

  // An amount that was never on the screen is not accepted.
  assert.equal(await setAccepted(line.id, { tag: "billed_above_contract", impact: 5 }), false);
  assert.equal(await setAccepted(line.id, { tag: "billed_above_contract", impact: 20 }), true);
  assert.equal(await setAccepted(line.id, { tag: "billed_above_contract", impact: 20 }), false);
  assert.equal((await lists!.countFindings())[0].n, open - 1);
  assert.equal(await life!.changeInvoice(id, "pay", "2026-04-05"), true);

  // A re-check that finds more than what was accepted asks again.
  await db!.query("UPDATE line_item SET variance_impact = 45 WHERE id = $1", [line.id]);
  assert.equal((await lists!.countFindings())[0].n, open);
});
