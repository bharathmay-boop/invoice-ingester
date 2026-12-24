import "server-only";
import { query } from "./db.ts";

export type WaitingDraft = {
  id: string;
  file_name: string;
  vendor_name: string | null;
  invoice_number: string | null;
  first_page: number | null;
};

/**
 * Everything read and not yet saved. The dropzone links to these only while its
 * tab stays open, and the read has already been paid for (#310).
 */
export function listWaitingDrafts(): Promise<WaitingDraft[]> {
  return query<WaitingDraft>(
    `SELECT id, file_name, extracted->>'vendor_name' AS vendor_name,
            extracted->>'invoice_number' AS invoice_number, first_page
     FROM draft
     ORDER BY created_at, first_page, id
     LIMIT 50`,
  );
}
