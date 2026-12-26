import "server-only";
import { query } from "../db.ts";

/** The finding as it was on the screen when the button was pressed. */
export type Seen = { tag: string; impact: number | null };

/**
 * Accepts the finding that was seen, or with no `seen`, takes the acceptance
 * back. A re-check in between changes the answer, and then nothing is accepted.
 * False if nothing changed.
 */
export async function setAccepted(lineId: string, seen: Seen | null): Promise<boolean> {
  const sql = seen
    ? `UPDATE line_item SET accepted_tag = variance_tag, accepted_impact = variance_impact,
              accepted_at = now()
       WHERE id = $1 AND finding_open AND variance_tag = $2
         AND variance_impact IS NOT DISTINCT FROM $3::numeric RETURNING id`
    : `UPDATE line_item SET accepted_tag = NULL, accepted_impact = NULL, accepted_at = NULL
       WHERE id = $1 AND accepted_at IS NOT NULL RETURNING id`;
  return (await query(sql, seen ? [lineId, seen.tag, seen.impact] : [lineId])).length > 0;
}
