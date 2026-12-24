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

/** Read and paid for, but not yet saved as drafts. Offered again, free. */
export async function listUnsaved(): Promise<{ url: string; name: string }[]> {
  return query<{ url: string; name: string }>(
    "SELECT blob_url AS url, file_name AS name FROM upload WHERE answer IS NOT NULL ORDER BY file_name",
  );
}

/** The provider has been paid, so one dropped connection is not allowed to lose it. */
export async function keepAnswerTrying(url: string, answer: unknown, tries = 3): Promise<void> {
  for (let n = 1; ; n += 1) {
    try {
      return await keepAnswer(url, answer);
    } catch (error) {
      if (n >= tries) throw error;
      await new Promise((done) => setTimeout(done, 500 * n));
    }
  }
}
