import "server-only";
import { pool, query } from "../db.ts";
import { loadTolerance, lockVendorCheck, recomputeOn } from "./recompute.ts";

/** What confirming a contract led to, for the sentence on its page. */
export async function contractOutcome(contractId: string): Promise<{ invoices: number; findings: number }> {
  const [row] = await query<{ invoices: number; findings: number }>(
    `SELECT count(DISTINCT i.id)::int AS invoices,
            count(*) FILTER (WHERE li.finding_open AND li.variance_tag <> 'matches_contract')::int AS findings
     FROM contract c
     JOIN invoice i ON i.vendor_id = c.vendor_id AND i.status <> 'void'
     JOIN line_item li ON li.invoice_id = i.id
     WHERE c.id = $1`,
    [contractId],
  );
  return row;
}

/**
 * Takes a confirmed contract back to the review screen. Its rates stop counting
 * and its supplier's invoices are checked again without them, all or nothing.
 */
export async function reopenContract(contractId: string): Promise<boolean> {
  const tolerance = await loadTolerance();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // The supplier before any rate row, the order an item merge takes them in.
    const { rows: held } = await client.query<{ vendor_id: string | null }>(
      "SELECT vendor_id FROM contract WHERE id = $1",
      [contractId],
    );
    if (held[0]?.vendor_id) await lockVendorCheck(client, held[0].vendor_id);
    const { rows } = await client.query<{ vendor_id: string | null }>(
      `UPDATE contract SET status = 'ready_for_review', reviewed_at = NULL
       WHERE id = $1 AND status = 'reviewed' RETURNING vendor_id`,
      [contractId],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query(
      `UPDATE contract_rate
       SET reviewed = false,
           effective_from = CASE WHEN from_period_start THEN NULL ELSE effective_from END,
           effective_to = CASE WHEN from_period_end THEN NULL ELSE effective_to END
       WHERE contract_id = $1`,
      [contractId],
    );
    if (rows[0].vendor_id) await recomputeOn(client, rows[0].vendor_id, tolerance);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
