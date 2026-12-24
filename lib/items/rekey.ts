import type pg from "pg";
import { normalize } from "./normalize.ts";

/**
 * Recompute the item keys #312 changed: the empty ones, and names with letters
 * outside ASCII. A key another row already holds is left and reported.
 */
export async function rekeyItems(client: Pick<pg.ClientBase, "query">) {
  let updated = 0;
  const collisions: string[] = [];
  for (const [table, name] of [["item", "canonical_name"], ["item_alias", "alias"]] as const) {
    const { rows } = await client.query<{ id: string; name: string; key: string }>(
      `SELECT id, ${name} AS name, normalized_name AS key FROM ${table}`,
    );
    for (const row of rows) {
      // eslint-disable-next-line no-control-regex
      if (row.key !== "" && /^[\x00-\x7f]*$/.test(row.name)) continue;
      const key = normalize(row.name);
      if (key === row.key) continue;
      const taken = await client.query(`SELECT 1 FROM ${table} WHERE normalized_name = $1 AND id <> $2`, [key, row.id]);
      if (taken.rows.length) {
        collisions.push(`${table} ${row.id}`);
        continue;
      }
      await client.query(`UPDATE ${table} SET normalized_name = $2 WHERE id = $1`, [row.id, key]);
      updated += 1;
    }
  }
  return { updated, collisions };
}
