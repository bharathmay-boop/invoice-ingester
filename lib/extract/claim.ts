import "server-only";
import { query } from "../db.ts";

export type Claim<Answer> = { file_name: string; content_type: string; answer: Answer | null };

/**
 * Takes an upload for reading. Two requests for one file cannot both win, so
 * they cannot both call the provider. A claim older than the route can run has
 * been abandoned and may be taken again.
 */
export async function claimUpload<Answer>(url: string): Promise<Claim<Answer> | null> {
  const [row] = await query<Claim<Answer>>(
    `UPDATE upload SET claimed_at = now()
     WHERE blob_url = $1 AND (claimed_at IS NULL OR claimed_at < now() - interval '3 minutes')
     RETURNING file_name, content_type, answer`,
    [url],
  );
  return row ?? null;
}

/** Written as soon as the provider answers, before anything else can fail. */
export async function keepAnswer(url: string, answer: unknown): Promise<void> {
  await query("UPDATE upload SET answer = $2 WHERE blob_url = $1", [url, JSON.stringify(answer)]);
}

export async function releaseClaim(url: string): Promise<void> {
  await query("UPDATE upload SET claimed_at = NULL WHERE blob_url = $1", [url]);
}
