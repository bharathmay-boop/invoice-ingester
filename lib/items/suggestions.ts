import "server-only";
import type pg from "pg";
import { pool } from "../db.ts";
import { loadTolerance, lockVendorCheck, recomputeOn } from "../contracts/recompute.ts";
import { lockItemNames } from "./save-line.ts";
import { normalize } from "./normalize.ts";

export type Verdict = "accepted" | "rejected";

export type Applied =
  | { ok: true; verdict: Verdict }
  /** Already answered, by another tab or another person. */
  | { ok: false; reason: "already_decided" };

/**
 * Records one decision and links the line: to the candidate on yes, to an item
 * of its own on no, which used to leave it with none for good (#319).
 *
 * Both in one transaction: a price history that shows a purchase whose
 * decision was never saved, or a decision saved against a line that was never
 * linked, are both wrong in a way nothing downstream would announce.
 */
export async function applyDecision(lineItemId: string, verdict: Verdict): Promise<Applied> {
  const applied = await onLine(lineItemId, async (client, line) => {
    // The update is the claim: `decision IS NULL` means only the first caller
    // gets the row, so two tabs cannot both decide the same suggestion.
    const claimed = await client.query<{ item_id: string; score: string }>(
      `UPDATE match_suggestion
       SET decision = $2, decided_at = now()
       WHERE line_item_id = $1 AND decision IS NULL
       RETURNING item_id, score`,
      [lineItemId, verdict],
    );
    if (!claimed.rows.length) return false;
    const accepted = verdict === "accepted";
    await link(
      client,
      lineItemId,
      accepted ? claimed.rows[0].item_id : await ownItem(client, line.raw_description, claimed.rows[0].item_id),
      accepted ? claimed.rows[0].score : null,
    );
    return true;
  });
  return applied ? { ok: true, verdict } : { ok: false, reason: "already_decided" };
}

/** Moves one line to the item a person picked, or to a new one of its own. */
export async function changeLineItem(lineItemId: string, itemId: string | "new"): Promise<boolean> {
  return onLine(lineItemId, async (client, line) => {
    // Asked for a new one, so never the item of the same key it is on now.
    const target = itemId === "new" ? await newItem(client, line.raw_description) : itemId;
    if (!(await client.query("SELECT 1 FROM item WHERE id = $1", [target])).rows.length) return false;
    // A question still open about this line has just been answered.
    await client.query("DELETE FROM match_suggestion WHERE line_item_id = $1 AND decision IS NULL", [lineItemId]);
    await link(client, lineItemId, target, null);
    return true;
  });
}

type Line = { raw_description: string; vendor_id: string; item_id: string | null };

/**
 * A change to which item a line is, with the supplier's invoices checked again
 * in the same transaction: the contract rate that applies depends on it.
 */
async function onLine(
  lineItemId: string,
  change: (client: pg.PoolClient, line: Line) => Promise<boolean>,
): Promise<boolean> {
  // Read before a connection is held; see recomputeVariance.
  const tolerance = await loadTolerance();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<Line>(
      // The invoice is locked first, as an edit locks it, so the supplier read
      // here cannot change before it is checked.
      `SELECT li.raw_description, li.item_id, i.vendor_id
       FROM line_item li JOIN invoice i ON i.id = li.invoice_id
       WHERE li.id = $1 FOR UPDATE OF i`,
      [lineItemId],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return false;
    }
    // Item names before the supplier, as every save takes them.
    await lockItemNames(client, [rows[0].raw_description]);
    await lockVendorCheck(client, rows[0].vendor_id);
    if (!(await change(client, rows[0]))) {
      await client.query("ROLLBACK");
      return false;
    }
    await recomputeOn(client, rows[0].vendor_id, tolerance);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function link(client: pg.PoolClient, lineItemId: string, itemId: string, score: string | null) {
  await client.query("UPDATE line_item SET item_id = $2, match_confidence = $3 WHERE id = $1", [
    lineItemId,
    itemId,
    score,
  ]);
}

/** The item with exactly this name, other than the one just ruled out, made if there is none. */
async function ownItem(client: pg.PoolClient, description: string, not: string): Promise<string> {
  const found = await client.query<{ id: string }>(
    "SELECT id FROM item WHERE normalized_name = $1 AND id <> $2 ORDER BY created_at LIMIT 1",
    [normalize(description), not],
  );
  return found.rows.length ? found.rows[0].id : newItem(client, description);
}

async function newItem(client: pg.PoolClient, description: string): Promise<string> {
  const made = await client.query<{ id: string }>(
    "INSERT INTO item (canonical_name, normalized_name) VALUES ($1, $2) RETURNING id",
    [description, normalize(description)],
  );
  return made.rows[0].id;
}
