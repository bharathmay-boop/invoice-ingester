// The public demo must not show a real record (#311).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const configured = Boolean(process.env.DATABASE_URL);
const skip = configured ? false : "no DATABASE_URL, run `vercel env pull`";

const SCHEMA = `test_${Math.random().toString(36).slice(2, 10)}`;
process.env.DATABASE_SCHEMA = SCHEMA;
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
process.env.SETTINGS_MASTER_KEY = Buffer.alloc(32, 5).toString("base64");

const db = configured ? await import("../lib/db.ts") : null;
const access = configured ? await import("../lib/demo/access.ts") : null;
const { NextRequest } = await import("next/server.js");
const { proxy } = await import("../proxy.ts");
const { mintDemoSession, sessionCookie } = await import("../lib/auth.ts");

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

const visit = async () =>
  proxy(
    new NextRequest("http://localhost/invoices", {
      headers: { cookie: `${sessionCookie.name}=${await mintDemoSession()}` },
    }),
  );

test("the demo closes as soon as one record is real", { skip }, async () => {
  assert.equal(await access!.demoAllowed(), true);
  assert.equal((await visit()).status, 200);

  await db!.query(
    `INSERT INTO draft (blob_url, file_name, content_type, extracted, status, is_demo)
     VALUES ('blob://a', 'a.pdf', 'application/pdf', '{}', 'checks_passed', false)`,
  );
  assert.equal(await access!.demoAllowed(), false);
  const shut = await visit();
  assert.equal(shut.status, 307);
  assert.match(shut.headers.get("location") ?? "", /\/login/);
  assert.match(shut.headers.get("set-cookie") ?? "", new RegExp(`^${sessionCookie.name}=;`));
});

test("a seeded draft stays demo data only while nothing in it was changed", async () => {
  const { stillSeeded } = await import("../lib/demo/untouched.ts");
  const { parseExtraction } = await import("../lib/extract/schema.ts");
  const extracted = {
    vendor_name: "Acme", vendor_address: null, tax_id: null, tax_id_kind: null,
    invoice_number: "D-1", invoice_date: "2026-04-01", currency: "INR",
    line_items: [{ description: "Paper", item_code: null, quantity: 1, unit: null, unit_price: 100, amount: 100 }],
    subtotal: 100, taxes: [], taxes_read: true, adjustments: [], total: 100,
  };
  const parsed = parseExtraction(extracted);
  assert.ok(parsed.ok);
  assert.equal(stillSeeded({ is_demo: true, extracted }, parsed.data), true);
  assert.equal(stillSeeded({ is_demo: true, extracted }, { ...parsed.data, vendor_name: "A real supplier" }), false);
  assert.equal(stillSeeded({ is_demo: false, extracted }, parsed.data), false);
  const actions = await readFile(new URL("../app/review/[id]/actions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(actions, /draft\.is_demo,\s*\n\s*\]/);
  assert.match(actions, /stillSeeded\(draft, invoice\)/);
});

test("a closed demo session is turned away from the home page too", { skip }, async () => {
  const home = await proxy(
    new NextRequest("http://localhost/", { headers: { cookie: `${sessionCookie.name}=${await mintDemoSession()}` } }),
  );
  assert.equal(home.status, 307);
});
