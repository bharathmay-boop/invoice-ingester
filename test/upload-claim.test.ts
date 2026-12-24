// A paid reading survives a failed save (#320).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_BYTES, reject } from "../lib/upload.ts";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

const db = configured ? await import("../lib/db.ts") : null;
const claim = configured ? await import("../lib/extract/claim.ts") : null;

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

test("one claim at a time, and a released one brings its answer back", { skip }, async () => {
  await db!.query("INSERT INTO upload (blob_url, file_name, content_type) VALUES ('b','a.pdf','application/pdf')");
  assert.equal((await claim!.claimUpload("b"))?.answer, null);
  assert.equal(await claim!.claimUpload("b"), null);
  await claim!.keepAnswer("b", { invoices: [1] });
  await claim!.releaseClaim("b");
  assert.deepEqual((await claim!.claimUpload("b"))?.answer, { invoices: [1] });
});

test("a file the platform would refuse is refused first, with the limit", () => {
  assert.equal(MAX_BYTES, 4 * 1024 * 1024);
  assert.match(reject({ name: "a.pdf", type: "application/pdf", size: MAX_BYTES + 1 })!.reason, /4MB limit/);
});

test("a kept reading is not paid for again, and the file is not deleted", async () => {
  const route = await readFile(new URL("../app/api/extract/route.ts", import.meta.url), "utf8");
  assert.match(route, /claimed\.answer \?\? /);
  assert.match(route, /if \(kept\)[\s\S]{0,120}releaseClaim\(url\)/);
  assert.match(route, /kept = true;[\s\S]{0,80}await keepAnswerTrying/);
});

test("a failed draft save leaves the reading to be saved again, once", { skip }, async () => {
  const { saveDrafts } = await import("../lib/extract/save-drafts.ts");
  await db!.query("INSERT INTO upload (blob_url, file_name, content_type, answer) VALUES ('r','r.pdf','application/pdf','{}')");
  const file = { url: "r", name: "r.pdf", contentType: "application/pdf", meta: {} };
  const draft = { found: { invoice: {} as never, first_page: 1, last_page: 1 }, discrepancies: [] };
  // The second row is refused by the database, so neither is stored.
  await assert.rejects(saveDrafts(file, [draft, { ...draft, found: { ...draft.found, first_page: "x" as never } }]));
  assert.ok((await claim!.listUnsaved()).some((u) => u.url === "r"));
  assert.equal((await saveDrafts(file, [draft])).length, 1);
  assert.ok(!(await claim!.listUnsaved()).some((u) => u.url === "r"));
  const [row] = await db!.query<{ n: number }>("SELECT count(*)::int AS n FROM draft WHERE blob_url = 'r'");
  assert.equal(row.n, 1);
});
