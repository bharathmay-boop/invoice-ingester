// Correcting a saved invoice (#315), against the real schema.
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
const update = configured ? await import("../lib/invoices/update.ts") : null;
const match = configured ? await import("../lib/items/match.ts") : null;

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

test("a correction changes the same invoice, keeps the item, and can clear the discrepancy", { skip }, async () => {
  const [v] = await db!.query<{ id: string }>("INSERT INTO vendor (name, normalized_name) VALUES ('Acme','acme') RETURNING id");
  const [i] = await db!.query<{ id: string }>(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status, is_demo)
     VALUES ($1,'A-1','2026-04-01',100,900,'needs_review',true) RETURNING id`,
    [v.id],
  );
  const [item] = await db!.query<{ id: string }>(
    "INSERT INTO item (canonical_name, normalized_name) VALUES ('Chosen by hand','chosen by hand') RETURNING id",
  );
  await db!.query(
    `INSERT INTO line_item (invoice_id, raw_description, quantity, unit_price, amount, item_id)
     VALUES ($1,'Paper',1,100,100,$2)`,
    [i.id, item.id],
  );

  const editable = await update!.getEditable(i.id);
  assert.ok(editable);
  const thresholds = await match!.getThresholds();
  assert.deepEqual(await update!.updateInvoice(i.id, { ...editable, total: 100 }, 1, thresholds), { ok: true });

  const [after] = await db!.query<{ status: string; total: number; is_demo: boolean; item_id: string; n: number }>(
    `SELECT i.status, i.total::float, i.is_demo, l.item_id, (SELECT count(*)::int FROM invoice) AS n
     FROM invoice i JOIN line_item l ON l.invoice_id = i.id WHERE i.id = $1`,
    [i.id],
  );
  assert.deepEqual(after, { status: "confirmed", total: 100, is_demo: false, item_id: item.id, n: 1 });

  await db!.query("UPDATE invoice SET paid_on = '2026-04-02' WHERE id = $1", [i.id]);
  assert.equal(await update!.getEditable(i.id), null);
  assert.equal((await update!.updateInvoice(i.id, editable, 1, thresholds)).ok, false);
});

test("a re-check that fails saves nothing, so the error screen is telling the truth", { skip }, async () => {
  const [v] = await db!.query<{ id: string }>("INSERT INTO vendor (name, normalized_name) VALUES ('Beta','beta') RETURNING id");
  const [i] = await db!.query<{ id: string }>(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1,'B-1','2026-04-01',100,100,'confirmed') RETURNING id`,
    [v.id],
  );
  await db!.query(
    "INSERT INTO line_item (invoice_id, raw_description, quantity, unit_price, amount) VALUES ($1,'Ink',1,100,100)",
    [i.id],
  );
  const editable = await update!.getEditable(i.id);
  await db!.query(`CREATE FUNCTION ${SCHEMA}.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`);
  await db!.query(`CREATE TRIGGER refuse BEFORE UPDATE OF variance_tag ON line_item FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.refuse()`);
  await assert.rejects(update!.updateInvoice(i.id, { ...editable!, invoice_number: "B-2" }, 1, await match!.getThresholds()));
  const [row] = await db!.query<{ invoice_number: string }>("SELECT invoice_number FROM invoice WHERE id = $1", [i.id]);
  assert.equal(row.invoice_number, "B-1");
  await db!.query("DROP TRIGGER refuse ON line_item");
});

test("neither confirm re-checks after its commit", async () => {
  for (const file of ["../app/review/[id]/actions.ts", "../app/contracts/[id]/review-actions.ts"]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /recomputeVariance\(/);
    assert.match(source, /await recomputeOn\([^;]*;\s*await client\.query\("COMMIT"\)/);
  }
});

test("an edit keeps match questions, tells identical descriptions apart and remembers unread taxes", { skip }, async () => {
  const [v] = await db!.query<{ id: string }>("INSERT INTO vendor (name, normalized_name) VALUES ('Gamma','gamma') RETURNING id");
  const [i] = await db!.query<{ id: string }>(
    `INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status)
     VALUES ($1,'G-1','2026-04-01',30,30,'needs_review') RETURNING id`,
    [v.id],
  );
  const [other] = await db!.query<{ id: string }>(
    "INSERT INTO item (canonical_name, normalized_name) VALUES ('Other','other') RETURNING id",
  );
  const line = async (price: number) =>
    (await db!.query<{ id: string }>(
      `INSERT INTO line_item (invoice_id, raw_description, quantity, unit_price, amount)
       VALUES ($1,'Toner',1,$2,$2) RETURNING id`,
      [i.id, price],
    ))[0].id;
  const cheap = await line(10);
  const dear = await line(20);
  await db!.query("INSERT INTO match_suggestion (line_item_id, item_id, score, decision) VALUES ($1,$2,0.5,'rejected')", [dear, other.id]);

  const editable = (await update!.getEditable(i.id))!;
  assert.equal(editable.taxes_read, false);
  const lines = editable.line_items.filter((l) => l.unit_price === 20);
  await update!.updateInvoice(i.id, { ...editable, taxes_read: true, subtotal: 20, total: 20, line_items: lines }, 1, await match!.getThresholds());

  const rows = await db!.query<{ id: string; decision: string }>(
    `SELECT l.id, s.decision FROM line_item l LEFT JOIN match_suggestion s ON s.line_item_id = l.id WHERE l.invoice_id = $1`,
    [i.id],
  );
  assert.deepEqual(rows, [{ id: dear, decision: "rejected" }]);
  assert.notEqual(dear, cheap);
});

test("an edit takes the re-check lock before it touches a line", async () => {
  const source = await readFile(new URL("../lib/invoices/update.ts", import.meta.url), "utf8");
  const lock = source.indexOf("await lockVendorCheck(");
  assert.ok(lock > 0 && lock < source.indexOf("DELETE FROM line_item"));
});
