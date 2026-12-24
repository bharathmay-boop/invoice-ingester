import "server-only";
import { pool, query } from "../db.ts";
import type { ExtractedInvoice } from "../extract/schema.ts";
import { validateArithmetic } from "../extract/validate.ts";
import { loadTolerance, recomputeOn } from "../contracts/recompute.ts";
import { lockItemNames, saveLine } from "../items/save-line.ts";
import type { Thresholds } from "../items/match.ts";
import { upsertInvoiceVendor } from "../vendors/upsert.ts";

/** The saved invoice in the shape the review form edits. Null when it may not be edited. */
export async function getEditable(id: string): Promise<ExtractedInvoice | null> {
  const [row] = await query<ExtractedInvoice>(
    `SELECT v.name AS vendor_name, v.address AS vendor_address, v.tax_id, v.tax_id_kind,
            i.invoice_number, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.currency,
            i.subtotal::float, i.taxes, i.adjustments, i.total::float, true AS taxes_read,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'description', l.raw_description, 'item_code', l.hsn_code,
                      'quantity', l.quantity::float, 'unit', l.unit,
                      'unit_price', l.unit_price::float, 'amount', l.amount::float)
                    ORDER BY lower(l.raw_description), l.id), '[]')
             FROM line_item l WHERE l.invoice_id = i.id) AS line_items
     FROM invoice i JOIN vendor v ON v.id = i.vendor_id
     WHERE i.id = $1 AND i.status <> 'void' AND i.paid_on IS NULL`,
    [id],
  );
  return row ?? null;
}

export type UpdateResult = { ok: true } | { ok: false; message: string };

/**
 * Writes the corrected figures over the same invoice. Lines are written again,
 * and one whose description did not change keeps the item a person or the
 * matcher gave it and anything accepted about it.
 */
export async function updateInvoice(
  id: string,
  invoice: ExtractedInvoice,
  tolerance: number,
  thresholds: Thresholds,
): Promise<UpdateResult> {
  const { status } = validateArithmetic(invoice, tolerance);
  // Read before a connection is held; see recomputeVariance.
  const variance = await loadTolerance();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ vendor_id: string }>(
      "SELECT vendor_id FROM invoice WHERE id = $1 AND status <> 'void' AND paid_on IS NULL FOR UPDATE",
      [id],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return { ok: false, message: "A paid or void invoice cannot be edited. Undo that first." };
    }
    const vendorId = await upsertInvoiceVendor(client, invoice);
    await client.query(
      `UPDATE invoice SET vendor_id = $2, invoice_number = $3, invoice_date = $4, currency = $5,
              subtotal = $6, taxes = $7, adjustments = $8, total = $9, status = $10,
              accepted_at = NULL, is_demo = false
       WHERE id = $1`,
      [
        id, vendorId, invoice.invoice_number, invoice.invoice_date, invoice.currency, invoice.subtotal,
        JSON.stringify(invoice.taxes), JSON.stringify(invoice.adjustments), invoice.total, status,
      ],
    );
    const { rows: old } = await client.query<{
      raw_description: string;
      item_id: string | null;
      accepted_tag: string | null;
      accepted_impact: string | null;
      accepted_at: Date | null;
    }>(
      "DELETE FROM line_item WHERE invoice_id = $1 RETURNING raw_description, item_id, accepted_tag, accepted_impact, accepted_at",
      [id],
    );
    await lockItemNames(client, invoice.line_items.map((l) => l.description));
    for (const line of invoice.line_items) {
      const { lineItemId } = await saveLine(client, id, line, thresholds, { demo: false });
      const at = old.findIndex((o) => o.raw_description === line.description);
      if (at < 0) continue;
      const [kept] = old.splice(at, 1);
      await client.query(
        `UPDATE line_item SET item_id = coalesce($2, item_id), accepted_tag = $3, accepted_impact = $4,
                accepted_at = $5 WHERE id = $1`,
        [lineItemId, kept.item_id, kept.accepted_tag, kept.accepted_impact, kept.accepted_at],
      );
      // Settled before, so it is not asked again.
      if (kept.item_id) await client.query("DELETE FROM match_suggestion WHERE line_item_id = $1", [lineItemId]);
    }
    // Both suppliers: the one it left has one invoice fewer to disagree with.
    // Sorted, so two edits moving opposite ways cannot wait on each other.
    for (const vendor of [...new Set([rows[0].vendor_id, vendorId])].sort()) {
      await recomputeOn(client, vendor, variance);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (typeof error === "object" && error && "code" in error && error.code === "23505") {
      return { ok: false, message: `Invoice ${invoice.invoice_number} from this supplier is already stored.` };
    }
    throw error;
  } finally {
    client.release();
  }
  return { ok: true };
}
