// A draft has to be reachable after the upload tab is closed (#310).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { afterSave } from "../lib/save-ack.ts";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

const db = configured ? await import("../lib/db.ts") : null;
const drafts = configured ? await import("../lib/drafts.ts") : null;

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

test("waiting drafts are listed with what was read from them", { skip }, async () => {
  await db!.query(
    `INSERT INTO draft (blob_url, file_name, content_type, extracted, status)
     VALUES ('blob://a', 'march.pdf', 'application/pdf',
             '{"vendor_name":"Acme","invoice_number":"A-7"}', 'checks_passed')`,
  );
  const [row] = await drafts!.listWaitingDrafts();
  assert.deepEqual([row.file_name, row.vendor_name, row.invoice_number], ["march.pdf", "Acme", "A-7"]);
});

test("the last save in a file lands on the invoice that was saved", () => {
  const id = "7f74f3d7-7483-4deb-88ec-55a8734d98f7";
  assert.equal(afterSave(null, id), `/invoices/${id}?saved=${id}`);
});

test("every waiting draft is listed, however many there are", { skip }, async () => {
  await db!.query(
    `INSERT INTO draft (blob_url, file_name, content_type, extracted, status)
     SELECT 'blob://many', 'many.pdf', 'application/pdf', '{}', 'checks_passed' FROM generate_series(1, 60)`,
  );
  assert.ok((await drafts!.listWaitingDrafts()).length >= 60);
});
