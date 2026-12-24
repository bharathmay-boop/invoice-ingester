import { query } from "../db.ts";

/**
 * The demo reads whatever the database holds, so it is only open while nothing
 * in it is real: one unseeded invoice, contract or draft closes it, for new
 * visitors and for demo sessions already issued (#311). Closed, too, when the
 * question cannot be answered.
 *
 * ponytail: all or nothing. Scoping every query to seeded rows is what would
 * let the demo and real records share a database; accounts (#174) do that.
 */
export async function demoAllowed(): Promise<boolean> {
  try {
    const [row] = await query<{ real: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM invoice WHERE NOT is_demo)
           OR EXISTS (SELECT 1 FROM contract WHERE NOT is_demo)
           OR EXISTS (SELECT 1 FROM draft WHERE NOT is_demo) AS real`,
    );
    return row?.real === false;
  } catch {
    return false;
  }
}
