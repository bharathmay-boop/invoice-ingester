import "server-only";
import { pool } from "../db.ts";
import type { ExtractedInvoice } from "./schema.ts";

type Found = { invoice: ExtractedInvoice; first_page: number | null; last_page: number | null };

/**
 * One draft per invoice found, all or none, and the upload they came from goes
 * in the same transaction: the drafts own the file from there. A failure leaves
 * the upload, with its kept reading, to be saved again (#320).
 */
export async function saveDrafts(
  file: { url: string; name: string; contentType: string; meta: unknown },
  drafts: { found: Found; discrepancies: unknown[] }[],
): Promise<string[]> {
  const client = await pool.connect();
  const ids: string[] = [];
  try {
    await client.query("BEGIN");
    for (const { found, discrepancies } of drafts) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO draft (blob_url, file_name, content_type, extracted, discrepancies,
                            status, extraction_meta, first_page, last_page)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          file.url,
          file.name,
          file.contentType,
          JSON.stringify(found.invoice),
          JSON.stringify(discrepancies),
          discrepancies.length ? "needs_review" : "checks_passed",
          JSON.stringify(file.meta),
          found.first_page,
          found.last_page,
        ],
      );
      ids.push(rows[0].id);
    }
    await client.query("DELETE FROM upload WHERE blob_url = $1", [file.url]);
    await client.query("COMMIT");
    return ids;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
