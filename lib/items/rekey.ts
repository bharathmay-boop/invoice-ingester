import type pg from "pg";
import { normalize } from "./normalize.ts";

/**
 * Recompute the item keys #312 changed: the empty ones, and names with letters
 * outside ASCII. A key
 * another item already holds, under its name or an alias, is left and reported.
 */
export async function rekeyItems(client: Pick<pg.ClientBase, "query">) {
  let updated = 0;
  const pending: { table: string; id: string; owner: string; key: string }[] = [];
  for (const [table, name, owner] of [["item", "canonical_name", "id"], ["item_alias", "alias", "item_id"]] as const) {
    const { rows } = await client.query<{ id: string; owner: string; name: string; key: string }>(
      `SELECT id, ${owner} AS owner, ${name} AS name, normalized_name AS key FROM ${table}`,
    );
    for (const row of rows) {
      if (row.key !== "" && /^[\x00-\x7f]*$/.test(row.name)) continue;
      const key = normalize(row.name);
      if (key !== row.key) pending.push({ table, id: row.id, owner: row.owner, key });
    }
  }
  // Round again while anything moves: a key can be freed by a later row.
  let left = pending;
  for (let moved = true; moved; ) {
    moved = false;
    const blocked: typeof pending = [];
    for (const row of left) {
      // Another item must not hold it, and no other alias at all may: alias
      // keys are unique, even between two names of one item.
      const taken = await client.query(
        `SELECT 1 FROM item WHERE normalized_name = $1 AND id <> $2
         UNION ALL SELECT 1 FROM item_alias WHERE normalized_name = $1
                     AND (item_id <> $2 OR ($3 AND id <> $4)) LIMIT 1`,
        [row.key, row.owner, row.table === "item_alias", row.id],
      );
      if (taken.rows.length) {
        blocked.push(row);
        continue;
      }
      await client.query(`UPDATE ${row.table} SET normalized_name = $2 WHERE id = $1`, [row.id, row.key]);
      updated += 1;
      moved = true;
    }
    left = blocked;
  }
  return { updated, collisions: left.map((row) => `${row.table} ${row.id}`) };
}
