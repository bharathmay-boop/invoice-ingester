import "server-only";
import { query } from "../db.ts";

/** Accepts the finding as it stands, or takes that back. False if nothing changed. */
export async function setAccepted(lineId: string, accept: boolean): Promise<boolean> {
  const sql = accept
    ? `UPDATE line_item SET accepted_tag = variance_tag, accepted_impact = variance_impact,
              accepted_at = now()
       WHERE id = $1 AND finding_open RETURNING id`
    : `UPDATE line_item SET accepted_tag = NULL, accepted_impact = NULL, accepted_at = NULL
       WHERE id = $1 AND accepted_at IS NOT NULL RETURNING id`;
  return (await query(sql, [lineId])).length > 0;
}
