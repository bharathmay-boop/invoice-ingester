// Confirm commits what the reviewer was looking at (#308).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

const db = configured ? await import("../lib/db.ts") : null;
const items = configured ? await import("../lib/contracts/items.ts") : null;
const confirm = configured ? await import("../lib/contracts/confirm.ts") : null;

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
async function contract() {
  n += 1;
  const [c] = await db!.query<{ id: string }>(
    `INSERT INTO contract (title, blob_url, content_type, digest, status, extraction)
     VALUES ('c', 'blob://c', 'application/pdf', $1, 'ready_for_review',
             '{"effective_from":"2025-04-01","effective_to":"2026-03-31"}') RETURNING id`,
    [`digest-${n}`],
  );
  const [r] = await db!.query<{ id: string }>(
    `INSERT INTO contract_rate (contract_id, printed_name, unit, rate, currency, effective_from, effective_to)
     VALUES ($1, 'Paper', 'ream', 100, 'INR', '2025-04-01', '2026-03-31') RETURNING id`,
    [c.id],
  );
  return { contractId: c.id, rateId: r.id };
}

const decide = async (contractId: string, entry: object) => {
  const client = await db!.pool.connect();
  try {
    return await items!.applyDecisions(client, contractId, [JSON.stringify(entry)]);
  } finally {
    client.release();
  }
};

const rateRow = async (id: string) =>
  (await db!.query<{ rate: number; unit: string | null; from: string; to: string }>(
    `SELECT rate::float, unit, to_char(effective_from, 'YYYY-MM-DD') AS from,
            to_char(effective_to, 'YYYY-MM-DD') AS to FROM contract_rate WHERE id = $1`,
    [id],
  ))[0];

test("a rate typed and not saved is still the one confirmed", { skip }, async () => {
  const { contractId, rateId } = await contract();
  const entry = { rateId, choice: "new", name: "Paper", explicit: false, rate: "10", unit: "box" };
  assert.deepEqual(await decide(contractId, entry), { ok: true });
  const row = await rateRow(rateId);
  assert.deepEqual([row.rate, row.unit], [10, "box"]);
});

test("a blank rate stops the confirm rather than becoming zero", { skip }, async () => {
  const { contractId, rateId } = await contract();
  const out = await decide(contractId, { rateId, choice: "new", name: "Paper", rate: " ", unit: "" });
  assert.equal(out.ok, false);
  assert.match(out.ok ? "" : out.message, /Paper/);
  assert.equal((await rateRow(rateId)).rate, 100);
});

test("the confirmed period fills undated rates and leaves printed dates alone", { skip }, async () => {
  const { contractId, rateId } = await contract();
  const [undated] = await db!.query<{ id: string }>(
    `INSERT INTO contract_rate (contract_id, printed_name, rate, currency)
     VALUES ($1, 'Toner', 5, 'INR') RETURNING id`,
    [contractId],
  );
  const [v] = await db!.query<{ id: string }>("INSERT INTO vendor (name, normalized_name) VALUES ('v','v') RETURNING id");
  const client = await db!.pool.connect();
  try {
    await confirm!.applyReview(client, { contractId, vendorId: v.id, from: "2025-01-01", to: "2026-12-31" });
  } finally {
    client.release();
  }
  const filled = await rateRow(undated.id);
  assert.deepEqual([filled.from, filled.to], ["2025-01-01", "2026-12-31"]);
  // Printed on the rate, even though it is also the date the model read for the contract.
  const printed = await rateRow(rateId);
  assert.deepEqual([printed.from, printed.to], ["2025-04-01", "2026-03-31"]);
});

test("the review form is not reset when a confirm is refused", async () => {
  // React clears a form passed to `action` once it finishes, errors included,
  // which put the supplier back to the model's guess.
  const screen = await readFile(new URL("../app/contracts/[id]/review.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(screen, /<form[^>]*action=\{/);
  assert.match(screen, /keepValues\(confirm\)/);
});
