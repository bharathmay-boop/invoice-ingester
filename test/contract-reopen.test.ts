// A confirmed contract says what it found and can be taken back (#317).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
process.env.SETTINGS_MASTER_KEY ??= Buffer.alloc(32, 5).toString("base64");

const db = configured ? await import("../lib/db.ts") : null;
const confirm = configured ? await import("../lib/contracts/confirm.ts") : null;
const reopen = configured ? await import("../lib/contracts/reopen.ts") : null;
const recompute = configured ? await import("../lib/contracts/recompute.ts") : null;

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

test("confirming says what it found, and reopening takes it back", { skip }, async () => {
  const one = async (sql: string, params: unknown[] = []) => (await db!.query<{ id: string }>(sql, params))[0].id;
  const v = await one("INSERT INTO vendor (name, normalized_name) VALUES ('v','v') RETURNING id");
  const item = await one("INSERT INTO item (canonical_name, normalized_name) VALUES ('Paper','paper') RETURNING id");
  const invoice = await one(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1,'1','2026-05-01',120,120,'confirmed') RETURNING id`,
    [v],
  );
  await db!.query(
    `INSERT INTO line_item (invoice_id, raw_description, item_id, quantity, unit_price, amount)
     VALUES ($1,'Paper',$2,1,120,120)`,
    [invoice, item],
  );
  const contract = await one(
    `INSERT INTO contract (title, blob_url, content_type, digest, status)
     VALUES ('c','blob://c','application/pdf','d','ready_for_review') RETURNING id`,
  );
  await db!.query(
    `INSERT INTO contract_rate (contract_id, item_id, printed_name, rate, currency)
     VALUES ($1,$2,'Paper',100,'INR')`,
    [contract, item],
  );

  const client = await db!.pool.connect();
  try {
    await confirm!.applyReview(client, { contractId: contract, vendorId: v, from: "2026-04-01", to: "2027-03-31" });
  } finally {
    client.release();
  }
  await recompute!.recomputeVariance(v);
  // Confirmed again from another tab, with a different start.
  const again = await db!.pool.connect();
  try {
    await confirm!.applyReview(again, { contractId: contract, vendorId: v, from: "2026-03-01", to: "2027-03-31" });
  } finally {
    again.release();
  }
  const [moved] = await db!.query(
    "SELECT to_char(effective_from, 'YYYY-MM-DD') AS from, from_period_start FROM contract_rate WHERE contract_id = $1",
    [contract],
  );
  assert.deepEqual(moved, { from: "2026-03-01", from_period_start: true });
  assert.deepEqual(await reopen!.contractOutcome(contract), { invoices: 1, findings: 1 });

  assert.equal(await reopen!.reopenContract(contract), true);
  const [rate] = await db!.query(
    "SELECT reviewed, effective_from, effective_to FROM contract_rate WHERE contract_id = $1",
    [contract],
  );
  assert.deepEqual(rate, { reviewed: false, effective_from: null, effective_to: null });
  assert.equal((await reopen!.contractOutcome(contract)).findings, 0);
  assert.equal(await reopen!.reopenContract(contract), false);
});

test("reopening takes the supplier lock before it touches a rate", async () => {
  const source = await readFile(new URL("../lib/contracts/reopen.ts", import.meta.url), "utf8");
  const lock = source.indexOf("await lockVendorCheck(");
  assert.ok(lock > 0 && lock < source.indexOf("UPDATE contract_rate"));
});
