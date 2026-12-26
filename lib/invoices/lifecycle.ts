import "server-only";
import { query } from "../db.ts";
import { HOLDS_INVOICE } from "../contracts/recompute.ts";
import type { Intent } from "./next-step.ts";

/**
 * Each change names the state it may start from in its WHERE clause, so a
 * stale tab or a double click changes nothing instead of, say, paying a voided
 * invoice. `$1` is the invoice, `$2` what the person typed.
 */
const CHANGE: Record<Intent, string> = {
  accept: `status = 'confirmed', accepted_at = now()
           WHERE id = $1 AND status IN ('pending', 'needs_review')`,
  pay: `paid_on = $2::date
        WHERE id = $1 AND status = 'confirmed' AND paid_on IS NULL AND hold_reason IS NULL
          AND NOT EXISTS (SELECT 1 FROM line_item li
                          WHERE li.invoice_id = $1 AND li.finding_open AND li.variance_tag = ANY($3::text[]))`,
  unpay: `paid_on = NULL WHERE id = $1 AND status = 'confirmed' AND paid_on IS NOT NULL`,
  hold: `hold_reason = $2
         WHERE id = $1 AND status = 'confirmed' AND paid_on IS NULL AND hold_reason IS NULL`,
  release: `hold_reason = NULL WHERE id = $1 AND status = 'confirmed' AND hold_reason IS NOT NULL`,
  void: `voided_from = status, status = 'void' WHERE id = $1 AND status <> 'void'`,
  restore: `status = coalesce(voided_from, 'needs_review'), voided_from = NULL
            WHERE id = $1 AND status = 'void'`,
};

/** False when the invoice was not in a state this change may start from. */
export async function changeInvoice(id: string, intent: Intent, value = ""): Promise<boolean> {
  const sql = `UPDATE invoice SET ${CHANGE[intent]} RETURNING id`;
  const params: unknown[] = [id];
  if (intent === "pay") params.push(value, [...HOLDS_INVOICE]);
  if (intent === "hold") params.push(value);
  return (await query(sql, params)).length > 0;
}
