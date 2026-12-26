import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { getFinding } from "@/lib/queries.ts";
import { formatDate, money, unitMoney } from "@/lib/format.ts";
import { TAGS, TONE } from "@/lib/contracts/tags.ts";
import type { Tag } from "@/lib/contracts/variance.ts";
import { STATE_ENTER } from "@/lib/reveal.ts";
import { after } from "next/server.js";
import { track } from "@/lib/analytics/server.ts";
import { impactBucket } from "@/lib/analytics/value.ts";
import { printedUnit } from "@/lib/units.ts";
import { cookies } from "next/headers";
import { Button } from "@/components/ui/button";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { isUuid } from "@/lib/invoices/filter.ts";
import { acceptFinding } from "./actions.ts";

export const dynamic = "force-dynamic";

/**
 * One finding, with its source.
 *
 * The reason this screen exists rather than a list alone: a number on its own
 * is a claim, and a number with the line of the contract it came from is an
 * argument. This is the page somebody sends to a supplier, which is also why
 * it has its own URL.
 */
export default async function Finding({ params }: { params: Promise<{ lineId: string }> }) {
  const { lineId } = await params;
  // A bad id in the URL is a 404, not a database error.
  if (!isUuid(lineId)) notFound();
  const finding = await getFinding(lineId);
  if (!finding) notFound();
  const jar = await cookies();
  const signedIn = await isValidSession(jar.get(sessionCookie.name)?.value);
  const invoiceHref = `/invoices/${finding.invoice_id}`;

  // An old link: the line has since been re-checked and agrees, or was voided.
  if (!finding.variance_tag || finding.variance_tag === "matches_contract" || finding.invoice_status === "void") {
    return (
      <article className={STATE_ENTER}>
        <p className="text-sm">This is no longer a finding.</p>
        <Button asChild size="sm" className="mt-3">
          <Link href={invoiceHref}>Open the invoice</Link>
        </Button>
      </article>
    );
  }
  after(() =>
    track("finding_opened", { tag: finding.variance_tag ?? "none", impact: impactBucket(finding.variance_impact) }),
  );

  const tag = TAGS[finding.variance_tag as Tag];
  // Only when the check put a figure on it and both prices are per the same
  // unit. The agreed rate is stored in its own unit, so anything else would be
  // subtracting a price per kg from a price per g.
  const sameUnit = printedUnit(finding.unit) === printedUnit(finding.contract_unit);
  const agreedUnit = finding.contract_unit ?? finding.unit;
  const over =
    finding.variance_impact !== null && finding.variance_contracted !== null && sameUnit
      ? finding.unit_price - finding.variance_contracted
      : null;

  return (
    <article className={STATE_ENTER}>
      <Link
        href="/findings"
        className="mb-4 inline-flex items-center gap-1.5 text-sm lg:hidden"
      >
        <ArrowLeftIcon className="size-4" aria-hidden />
        All findings
      </Link>

      <span
        className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${TONE[tag?.tone ?? "soft"]}`}
      >
        {tag?.label ?? finding.variance_tag}
      </span>

      <h2 className="mt-3 text-xl font-semibold">
        {finding.item_name ?? finding.raw_description}
      </h2>
      <p className="text-muted-foreground mt-1 text-sm">
        {finding.vendor_name} · {finding.invoice_number} · {formatDate(finding.invoice_date)}
      </p>

      {finding.variance_reason && (
        <p className="mt-4 max-w-prose text-sm">{finding.variance_reason}</p>
      )}

      {finding.variance_contracted !== null && (
        <dl className="mt-6 grid gap-x-8 gap-y-3 sm:grid-cols-2">
          <Row label="Billed" value={`${unitMoney(finding.unit_price, finding.currency)}${finding.unit ? ` per ${finding.unit}` : ""}`} />
          <Row label="Contracted" value={`${unitMoney(finding.variance_contracted, finding.currency)}${agreedUnit ? ` per ${agreedUnit}` : ""}`} />
          {over !== null && (
            <Row
              label="Difference"
              value={`${unitMoney(Math.abs(over), finding.currency)}, ${
                over > 0 ? "over" : "under"
              }`}
            />
          )}
          <Row label="Quantity" value={`${finding.quantity}${finding.unit ? ` ${finding.unit}` : ""}`} />
        </dl>
      )}

      {finding.variance_impact !== null && finding.variance_impact !== 0 && (
        <div className="mt-6 flex items-baseline justify-between rounded-lg bg-black/5 px-4 py-3.5 dark:bg-white/10">
          <span className="text-xs uppercase tracking-wide opacity-60">
            {finding.variance_impact > 0 ? "Overbilled on this line" : "Underbilled on this line"}
          </span>
          <span className="text-2xl font-semibold tabular-nums">
            {money(Math.abs(finding.variance_impact), finding.currency)}
          </span>
        </div>
      )}

      {finding.contract_title && (
        <section className="mt-6">
          <h3 className="text-xs uppercase tracking-wide opacity-60">The rate came from</h3>
          <p className="mt-1.5 text-sm font-medium">
            {finding.contract_id ? (
              <Link href={`/contracts/${finding.contract_id}`} className="underline underline-offset-4">
                {finding.contract_title}
                {finding.source_page && `, page ${finding.source_page}`}
              </Link>
            ) : (
              finding.contract_title
            )}
          </p>
          {finding.source_quote && (
            <blockquote className="text-muted-foreground mt-2 max-w-prose border-l-2 border-black/20 pl-3 text-sm dark:border-white/20">
              {finding.source_quote}
            </blockquote>
          )}
        </section>
      )}

      {finding.accepted_at && !finding.finding_open && (
        <p className="mt-6 text-sm">Accepted on {formatDate(finding.accepted_at)}. It no longer holds the invoice.</p>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {signedIn && (
          <form action={acceptFinding}>
            <input type="hidden" name="lineId" value={finding.line_id} />
            <input type="hidden" name="accept" value={finding.finding_open ? "yes" : "no"} />
            <input type="hidden" name="tag" value={finding.variance_tag} />
            <input type="hidden" name="impact" value={finding.variance_impact ?? ""} />
            <Button type="submit" size="sm" variant={finding.finding_open ? "default" : "outline"}>
              {finding.finding_open ? "Accept this charge" : "Undo"}
            </Button>
          </form>
        )}
        <Button asChild size="sm" variant="outline">
          <Link href={invoiceHref}>Open the invoice</Link>
        </Button>
        <Link href={`/vendors/${finding.vendor_id}`} className="px-2 text-sm underline underline-offset-4">
          Everything from this supplier
        </Link>
      </div>
    </article>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-border/60 flex items-baseline justify-between gap-4 border-b pb-2 text-sm">
      <dt className="opacity-60">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
