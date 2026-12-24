// Deciding a borderline match writes two rows that have to agree: the decision
// and the link. A test schema rather than the live one, so a run cannot touch
// real invoices.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.SETTINGS_MASTER_KEY ??= Buffer.alloc(32, 5).toString("base64");
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

const db = configured ? await import("../lib/db.ts") : null;
const suggestions = configured ? await import("../lib/items/suggestions.ts") : null;

before(async () => {
  if (!db) return;
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
  // The real schema: these paths now re-check contracts, which reads most of it.
  const dir = fileURLToPath(new URL("../db/migrations/", import.meta.url));
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    await db.query(await readFile(dir + file, "utf8"));
  }
  // Lines here are written bare; they all belong to one invoice.
  const [v] = await db.query<{ id: string }>("INSERT INTO vendor (name, normalized_name) VALUES ('v','v') RETURNING id");
  const [i] = await db.query<{ id: string }>(
    "INSERT INTO invoice (vendor_id, invoice_number, invoice_date, subtotal, total, status) VALUES ($1,'1','2026-05-01',0,0,'confirmed') RETURNING id",
    [v.id],
  );
  await db.query(`ALTER TABLE line_item ALTER invoice_id SET DEFAULT '${i.id}',
    ALTER quantity SET DEFAULT 1, ALTER unit_price SET DEFAULT 1, ALTER amount SET DEFAULT 1`);
  await db.query("ALTER TABLE item ALTER normalized_name SET DEFAULT gen_random_uuid()::text");
});

after(async () => {
  if (!db) return;
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.pool.end();
});

/** A line waiting on a decision, and the catalogue item it might be. */
async function waiting(score = 0.7) {
  const [item] = await db!.query<{ id: string }>(
    "INSERT INTO item (canonical_name) VALUES ('Stapler HD-45') RETURNING id",
  );
  const [line] = await db!.query<{ id: string }>(
    "INSERT INTO line_item (raw_description) VALUES ('Stapler HD45') RETURNING id",
  );
  await db!.query(
    "INSERT INTO match_suggestion (line_item_id, item_id, score) VALUES ($1,$2,$3)",
    [line.id, item.id, score],
  );
  return { itemId: item.id, lineId: line.id };
}

const lineRow = (id: string) =>
  db!.query<{ item_id: string | null; match_confidence: string | null }>(
    "SELECT item_id, match_confidence FROM line_item WHERE id = $1",
    [id],
  );

test("accepting links the line and keeps the score it was accepted at", { skip }, async () => {
  const { itemId, lineId } = await waiting(0.712);
  assert.deepEqual(await suggestions!.applyDecision(lineId, "accepted"), {
    ok: true,
    verdict: "accepted",
  });

  const [line] = await lineRow(lineId);
  assert.equal(line.item_id, itemId);
  assert.equal(Number(line.match_confidence), 0.712);

  const [row] = await db!.query<{ decision: string; decided_at: string | null }>(
    "SELECT decision, decided_at FROM match_suggestion WHERE line_item_id = $1",
    [lineId],
  );
  assert.equal(row.decision, "accepted");
  assert.ok(row.decided_at, "a decision records when it was made");
});

test("rejecting records the answer and gives the line an item of its own", { skip }, async () => {
  const { lineId } = await waiting();
  assert.deepEqual(await suggestions!.applyDecision(lineId, "rejected"), {
    ok: true,
    verdict: "rejected",
  });

  const [line] = await lineRow(lineId);
  const [own] = await db!.query<{ canonical_name: string }>("SELECT canonical_name FROM item WHERE id = $1", [line.item_id]);
  assert.equal(own.canonical_name, "Stapler HD45");
  assert.equal(line.match_confidence, null);

  // Recorded so the queue does not ask again tomorrow.
  const [row] = await db!.query<{ decision: string }>(
    "SELECT decision FROM match_suggestion WHERE line_item_id = $1",
    [lineId],
  );
  assert.equal(row.decision, "rejected");
});

test("a second answer to the same question is refused", { skip }, async () => {
  const { lineId } = await waiting();
  await suggestions!.applyDecision(lineId, "rejected");

  assert.deepEqual(await suggestions!.applyDecision(lineId, "accepted"), {
    ok: false,
    reason: "already_decided",
  });

  // And the first answer stands: the late one cannot link what was rejected.
  const [line] = await lineRow(lineId);
  assert.notEqual((await db!.query<{ canonical_name: string }>("SELECT canonical_name FROM item WHERE id = $1", [line.item_id]))[0].canonical_name, "Stapler HD-45");
});

test("two tabs answering at once, only one wins", { skip }, async () => {
  const { lineId } = await waiting();
  const [a, b] = await Promise.all([
    suggestions!.applyDecision(lineId, "accepted"),
    suggestions!.applyDecision(lineId, "rejected"),
  ]);

  assert.equal([a, b].filter((r) => r.ok).length, 1, "exactly one decision should take");

  // Whichever won, the line agrees with the decision that was stored.
  const [row] = await db!.query<{ decision: string }>(
    "SELECT decision FROM match_suggestion WHERE line_item_id = $1",
    [lineId],
  );
  const [line] = await lineRow(lineId);
  const [on] = await db!.query<{ canonical_name: string }>("SELECT canonical_name FROM item WHERE id = $1", [line.item_id]);
  assert.equal(on.canonical_name, row.decision === "rejected" ? "Stapler HD45" : "Stapler HD-45");
});
