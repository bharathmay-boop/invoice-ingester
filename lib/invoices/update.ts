import "server-only";
import { pool, query } from "../db.ts";
import type { ExtractedInvoice } from "../extract/schema.ts";
import { validateArithmetic } from "../extract/validate.ts";
import { loadTolerance, lockVendorCheck, recomputeOn } from "../contracts/recompute.ts";
import { lockItemNames, saveLine } from "../items/save-line.ts";
import type { Thresholds } from "../items/match.ts";
import { upsertInvoiceVendor } from "../vendors/upsert.ts";

/** The saved invoice in the shape the review form edits. Null when it may not be edited. */
export async function getEditable(id: string): Promise<ExtractedInvoice | null> {
  const [row] = await query<ExtractedInvoice>(
    `SELECT v.name AS vendor_name, v.address AS vendor_address, v.tax_id, v.tax_id_kind,
            i.invoice_number, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.currency,
            i.subtotal::float, i.taxes, i.adjustments, i.total::float, -- Not stored. Held, with no tax and nothing between subtotal and total, is
            -- what an unreadable tax area leaves behind, so it is asked again.
            NOT (i.status = 'needs_review' AND i.taxes = '[]'::jsonb AND i.subtotal = i.total) AS taxes_read,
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

type OldLine = { id: string; raw_description: string; quantity: number; unit_price: number; amount: number };

/**
 * Which stored line each edited line is. Identical descriptions are told apart
 * by their figures first, so removing one does not hand its item to another.
 */
export function pairLines(old: OldLine[], lines: ExtractedInvoice["line_items"]): (string | null)[] {
  const left = [...old];
  const ids: (string | null)[] = lines.map(() => null);
  const passes: ((o: OldLine, l: ExtractedInvoice["line_items"][number]) => boolean)[] = [
    (o, l) => o.quantity === l.quantity && o.unit_price === l.unit_price && o.amount === l.amount,
    (o, l) => o.unit_price === l.unit_price,
    () => true,
  ];
  for (const same of passes) {
    lines.forEach((line, n) => {
      if (ids[n]) return;
      const at = left.findIndex((o) => o.raw_description === line.description && same(o, line));
      if (at >= 0) ids[n] = left.splice(at, 1)[0].id;
    });
  }
  return ids;
}

export type UpdateResult = { ok: true } | { ok: false; message: string };

/**
 * Writes the corrected figures over the same invoice, keeping every line whose
 * description did not change.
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
    // Both suppliers: the one it leaves has one invoice fewer to disagree with.
    // Their locks are taken before any line is touched, because a re-check holds
    // one while it writes lines, and item names come first as everywhere else.
    const vendors = [...new Set([rows[0].vendor_id, vendorId])].sort();
    await lockItemNames(client, invoice.line_items.map((l) => l.description));
    for (const vendor of vendors) await lockVendorCheck(client, vendor);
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
    // A line that is still there is updated where it sits, so its item, its
    // match question and anything accepted on it stay with it. Only a new or
    // renamed line goes through matching.
    const { rows: old } = await client.query<OldLine>(
      `SELECT id, raw_description, quantity::float, unit_price::float, amount::float
       FROM line_item WHERE invoice_id = $1 ORDER BY lower(raw_description), id`,
      [id],
    );
    const kept = pairLines(old, invoice.line_items);
    await client.query("DELETE FROM line_item WHERE invoice_id = $1 AND NOT (id = ANY($2::uuid[]))", [
      id,
      kept.filter(Boolean),
    ]);
    for (const [n, line] of invoice.line_items.entries()) {
      if (!kept[n]) {
        await saveLine(client, id, line, thresholds, { demo: false });
        continue;
      }
      await client.query(
        "UPDATE line_item SET hsn_code = $2, quantity = $3, unit = $4, unit_price = $5, amount = $6 WHERE id = $1",
        [kept[n], line.item_code, line.quantity, line.unit, line.unit_price, line.amount],
      );
    }
    for (const vendor of vendors) await recomputeOn(client, vendor, variance);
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
