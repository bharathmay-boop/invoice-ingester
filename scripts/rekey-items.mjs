// Recompute the item keys changed by #312. One off, safe to run twice. Run it
// straight after that code is live.
import pg from "pg";
import { verifyFull } from "../lib/db-url.ts";

const { rekeyItems } = await import("../lib/items/rekey.ts");

const client = new pg.Client({
  connectionString: verifyFull(process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL),
});
await client.connect();
try {
  await client.query("BEGIN");
  const { updated, collisions } = await rekeyItems(client);
  await client.query("COMMIT");
  console.log(`${updated} item key(s) updated`);
  for (const line of collisions) console.log(`  left alone, key already taken: ${line}`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
