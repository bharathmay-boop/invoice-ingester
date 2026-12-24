// Every item question ends with the line on an item and the contract check
// redone (#319).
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
const suggestions = configured ? await import("../lib/items/suggestions.ts") : null;
const merge = configured ? await import("../lib/items/merge.ts") : null;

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

const one = async (sql: string, params: unknown[] = []) => (await db!.query<{ id: string }>(sql, params))[0].id;
const item = (name: string) =>
  one("INSERT INTO item (canonical_name, normalized_name) VALUES ($1, lower($1)) RETURNING id", [name]);
const lineRow = async (id: string) =>
  (await db!.query<{ item_id: string | null; variance_tag: string | null }>(
    "SELECT item_id, variance_tag FROM line_item WHERE id = $1",
    [id],
  ))[0];

test("no makes an item, changing it re-checks, and merging keeps the contract rate", { skip }, async () => {
  const vendor = await one("INSERT INTO vendor (name, normalized_name) VALUES ('v','v') RETURNING id");
  const priced = await item("Priced");
  const other = await item("Other");
  const contract = await one(
    `INSERT INTO contract (title, vendor_id, blob_url, content_type, digest, status, effective_from)
     VALUES ('c',$1,'blob://c','application/pdf','d','reviewed','2026-01-01') RETURNING id`,
    [vendor],
  );
  await db!.query(
    `INSERT INTO contract_rate (contract_id, vendor_id, item_id, printed_name, rate, currency, effective_from, reviewed)
     VALUES ($1,$2,$3,'Priced',100,'INR','2026-01-01',true)`,
    [contract, vendor, priced],
  );
  const invoice = await one(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1,'1','2026-05-01',120,120,'confirmed') RETURNING id`,
    [vendor],
  );
  const line = await one(
    `INSERT INTO line_item (invoice_id, raw_description, quantity, unit_price, amount)
     VALUES ($1,'Toner',1,120,120) RETURNING id`,
    [invoice],
  );
  await db!.query("INSERT INTO match_suggestion (line_item_id, item_id, score) VALUES ($1,$2,0.5)", [line, other]);

  await suggestions!.applyDecision(line, "rejected");
  const own = (await lineRow(line)).item_id;
  assert.ok(own && own !== other);

  assert.equal(await suggestions!.changeLineItem(line, priced), true);
  assert.deepEqual(await lineRow(line), { item_id: priced, variance_tag: "billed_above_contract" });

  assert.equal((await merge!.mergeItems(other, priced)).ok, true);
  assert.deepEqual(await lineRow(line), { item_id: other, variance_tag: "billed_above_contract" });
  const [kept] = await db!.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM item_alias WHERE item_id = $1 AND alias = 'Priced'",
    [other],
  );
  assert.equal(kept.n, 1);
});

test("asking for a new item never lands back on the one with the same key", { skip }, async () => {
  const vendor = await one("INSERT INTO vendor (name, normalized_name) VALUES ('w','w') RETURNING id");
  const water = await one("INSERT INTO item (canonical_name, normalized_name) VALUES ('Water','water') RETURNING id");
  const invoice = await one(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1,'2','2026-05-01',1,1,'confirmed') RETURNING id`,
    [vendor],
  );
  const line = await one(
    `INSERT INTO line_item (invoice_id, raw_description, item_id, quantity, unit_price, amount)
     VALUES ($1,'Water Bottle',$2,1,1,1) RETURNING id`,
    [invoice, water],
  );
  assert.equal(await suggestions!.changeLineItem(line, "new"), true);
  assert.notEqual((await lineRow(line)).item_id, water);
});
