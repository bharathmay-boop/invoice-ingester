import "server-only";
import type { PoolClient } from "pg";
import { query as poolQuery } from "../db.ts";
import type { Coverage } from "./variance.ts";

/**
 * What the contract side says about a vendor, an item and a date.
 *
 * Three outcomes that are not the same thing, and keeping them apart is the
 * point. A vendor with no contract at all is silence. A vendor who has
 * contracts, none of which cover this date, is a finding that needs no correct
 * rate to be right. A covered item with no rate against it is a third thing
 * again.
 *
 * Only reviewed rates are visible here. That single `WHERE` is what makes
 * reading a two hundred page PDF with a cheap model safe: nothing a model read
 * can reach an invoice before a person agreed with it.
 */
export async function coverageFor(
  vendorId: string,
  itemId: string | null,
  invoiceDate: string,
  // A caller that already holds a connection passes it, so this never asks the
  // pool for a second one while the caller waits on the first.
  client?: Pick<PoolClient, "query">,
): Promise<Coverage> {
  return (await coveragesFor(vendorId, [{ itemId, date: invoiceDate }], client))[0];
}

/**
 * The same answer for many lines of one supplier, in one query, so a re-check
 * fits inside the save that caused it (#318). Answers come back in order.
 */
export async function coveragesFor(
  vendorId: string,
  lines: { itemId: string | null; date: string }[],
  client?: Pick<PoolClient, "query">,
): Promise<Coverage[]> {
  if (!lines.length) return [];
  // "Anything covered the date" includes a reviewed contract's own period, not
  // only its rates. A contract with no rate card is ordinary, and it still
  // covers its dates: an item it never prices is `not_priced`, where reading
  // rates alone made it indistinguishable from no contract at all (#118). One
  // reviewed before the period was stored has none, and is covered by its rates
  // alone; counting it would light up every invoice from that supplier.
  const sql = `
    SELECT r.rate::float, r.unit, r.currency, r.effective_from, r.effective_to,
      (EXISTS (SELECT 1 FROM contract_rate
               WHERE reviewed AND vendor_id = $1 AND effective_from <= c.day
                 AND (effective_to IS NULL OR effective_to >= c.day))
       OR EXISTS (SELECT 1 FROM contract
               WHERE status = 'reviewed' AND vendor_id = $1 AND effective_from <= c.day
                 AND (effective_to IS NULL OR effective_to >= c.day))) AS in_force,
      (EXISTS (SELECT 1 FROM contract_rate WHERE reviewed AND vendor_id = $1)
       OR EXISTS (SELECT 1 FROM contract
               WHERE status = 'reviewed' AND vendor_id = $1 AND effective_from IS NOT NULL)) AS ever
    FROM unnest($2::uuid[], $3::date[]) WITH ORDINALITY AS c(item_id, day, n)
    LEFT JOIN LATERAL (
      -- Currency comes with the rate, not as an afterthought: the comparison
      -- refuses a pair in two currencies, and it can only refuse what it is told.
      SELECT rate, unit, currency, effective_from, effective_to
      FROM contract_rate
      WHERE reviewed AND vendor_id = $1 AND item_id = c.item_id
        AND effective_from <= c.day AND (effective_to IS NULL OR effective_to >= c.day)
      ORDER BY effective_from DESC, id
      LIMIT 1
    ) r ON true
    ORDER BY c.n`;
  const params = [vendorId, lines.map((l) => l.itemId), lines.map((l) => l.date)];
  type Row = {
    rate: number | null;
    unit: string | null;
    currency: string;
    effective_from: string;
    effective_to: string | null;
    in_force: boolean;
    ever: boolean;
  };
  const rows = client ? (await client.query<Row>(sql, params)).rows : await poolQuery<Row>(sql, params);

  return rows.map(({ in_force, ever, rate, ...found }, i): Coverage => {
    // A line that never matched a catalogue item cannot be looked up at all,
    // and has nothing said about it.
    if (!lines[i].itemId) return { kind: "no_contract" };
    if (rate !== null) return { kind: "covered", rate: { ...found, rate } };
    if (in_force) return { kind: "not_priced" };
    // Contracts exist for this supplier, none covering this date. Billing after
    // one lapsed is a real finding. No contracts at all is silence, or every
    // invoice from every uncontracted supplier would light up.
    return ever ? { kind: "outside_period" } : { kind: "no_contract" };
  });
}
