import type pg from "pg";
import type { ExtractedInvoice } from "../extract/schema.ts";
import { normalizeAddress, normalizeName, normalizeTaxId } from "./normalize.ts";

/**
 * The supplier an invoice is from, made if new. Saving a draft and correcting a
 * saved invoice both come here, so a supplier means the same thing to both.
 */
export async function upsertInvoiceVendor(client: pg.PoolClient, invoice: ExtractedInvoice): Promise<string> {
  const normalizedName = normalizeName(invoice.vendor_name);
  const normalizedAddress = normalizeAddress(invoice.vendor_address ?? "");
  const normalizedTaxId = invoice.tax_id ? normalizeTaxId(invoice.tax_id) : null;
  const vendor = invoice.tax_id
    ? await client.query<{ id: string }>(
        `INSERT INTO vendor
           (tax_id, tax_id_kind, normalized_tax_id, name, normalized_name,
            address, normalized_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tax_id_kind, normalized_tax_id) WHERE tax_id IS NOT NULL
         DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [
          invoice.tax_id,
          invoice.tax_id_kind,
          normalizedTaxId,
          invoice.vendor_name,
          normalizedName,
          invoice.vendor_address,
          normalizedAddress,
        ],
      )
    : await client.query<{ id: string }>(
        `INSERT INTO vendor
           (name, normalized_name, address, normalized_address)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (normalized_name, normalized_address) WHERE tax_id IS NULL
         DO UPDATE SET name = vendor.name
         RETURNING id`,
        [invoice.vendor_name, normalizedName, invoice.vendor_address, normalizedAddress],
      );

  return vendor.rows[0].id;
}
