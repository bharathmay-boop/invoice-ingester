import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { contractOutcome } from "@/lib/contracts/reopen.ts";
import { reopenContractAction } from "./state-actions.ts";
import { cookies } from "next/headers";
import { sessionRole, sessionCookie } from "@/lib/auth.ts";
import { getContract } from "@/lib/queries.ts";
import { formatDate, money } from "@/lib/format.ts";
import { Empty, Page } from "../../ui.tsx";
import { ContractReview } from "./review.tsx";
import { listVendorChoices, listItemChoices } from "@/lib/queries.ts";
import { pool } from "@/lib/db.ts";
import { getThresholds } from "@/lib/items/match.ts";
import { nearMissesFor } from "@/lib/items/near.ts";
import { STATE_ENTER } from "@/lib/reveal.ts";
import { pageNote } from "@/lib/contracts/page-note.ts";
import { readBy } from "@/lib/read-by.ts";
import { checkEscalation } from "@/lib/contracts/escalation.ts";
import { track } from "@/lib/analytics/server.ts";
import { after } from "next/server.js";
import { isUuid } from "@/lib/invoices/filter.ts";
import { ContractState } from "./contract-state.tsx";

export const dynamic = "force-dynamic";

/** What a term that is recorded but never checked is called on screen. */
const TERM: Record<string, string> = {
  slab: "Volume slab",
  rebate: "Rebate",
  revenue_share: "Revenue share",
  minimum_guarantee: "Minimum guarantee",
  escalation: "Escalation",
  other: "Other term",
};

export default async function Contract({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const jar = await cookies();
  const role = await sessionRole(jar.get(sessionCookie.name)?.value);
  if (!role) notFound();
  const demo = role === "demo";

  if (!isUuid(id)) notFound();
  const contract = await getContract(id);
  if (!contract) notFound();

  // A contract waiting on a person gets the review screen. One already
  // confirmed gets the read only view below it, because re-presenting a form
  // for something already agreed invites it to be agreed again by accident.
  if (contract.status === "ready_for_review") {
    // A view, counted per render; demo views count too, which is how the
    // funnel from the home page is read (#201).
    after(() => track("contract_review_opened", { rates: contract.rates.length }));
    const [vendors, items] = await Promise.all([listVendorChoices(), listItemChoices()]);
    // Offered before a new item is made: the matcher leaves a rate unmatched
    // when it scores below the link threshold, which is not the same as the
    // catalogue lacking the thing (#149).
    const { suggest } = await getThresholds();
    const unmatched = contract.rates.filter((rate) => !rate.item_id);
    const found = await nearMissesFor(
      pool,
      unmatched.map((rate) => rate.printed_name),
      suggest,
    );
    const near = Object.fromEntries(
      unmatched.map((rate) => [rate.id, found.get(rate.printed_name) ?? []]),
    );
    const read = (contract.extraction ?? {}) as {
      vendor_name?: string;
      vendor_address?: string | null;
      tax_id?: string | null;
      tax_id_kind?: string | null;
      effective_from?: string | null;
      effective_to?: string | null;
    };

    return (
      <Page
        title={contract.title}
        lead="Check this against the document before it starts counting. Nothing here affects an invoice until you confirm."
      >
        {readBy(contract.extraction_meta) && (
          <p className="text-muted-foreground -mt-2 mb-4 text-xs">{readBy(contract.extraction_meta)}</p>
        )}
        {/* A demo session sees the screen as the owner would, with every
          control disabled rather than left to fail with a 403 (#234). */}
        <fieldset disabled={demo} className="min-w-0">
        <ContractReview
          contractId={contract.id}
          blobUrl={contract.blob_url}
          pageNote={pageNote(contract.extraction_meta?.text_layer, contract.rates)}
          // An undated rate takes the contract's period, which is what the
          // escalation rule is counted from.
          escalation={checkEscalation(
            contract.rates.map((rate) => ({
              ...rate,
              effective_from: rate.effective_from ?? read.effective_from ?? null,
              effective_to: rate.effective_to ?? read.effective_to ?? null,
            })),
            contract.other_terms,
          )}
          vendors={vendors}
          // A reopened contract starts from what was confirmed, not the guess.
          chosenVendorId={contract.vendor_id}
          suggested={{
            name: read.vendor_name ?? contract.title,
            address: read.vendor_address ?? null,
            taxId: read.tax_id ?? null,
            taxIdKind: read.tax_id_kind ?? null,
          }}
          period={{
            from: contract.effective_from ?? read.effective_from ?? null,
            to: contract.effective_from ? contract.effective_to : (read.effective_to ?? null),
          }}
          rates={contract.rates}
          items={items}
          near={near}
        />
        </fieldset>
      </Page>
    );
  }

  if (contract.status !== "reviewed") {
    return (
      <Page title={contract.title} lead={`Added ${formatDate(contract.created_at)}`}>
        <fieldset disabled={demo} className="min-w-0">
          <ContractState contractId={contract.id} status={contract.status} failure={contract.failure} />
        </fieldset>
      </Page>
    );
  }

  const outcome = await contractOutcome(contract.id);
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  return (
    <Page
      title={contract.title}
      lead={`${contract.vendor_name ?? "Vendor not confirmed yet"}, added ${formatDate(contract.created_at)}`}
    >
      {/* Keyed on the status, so the confirmed view arrives rather than
          appearing in place of the review screen (#248). */}
      <div key={contract.status} className={STATE_ENTER}>
      <section className="border-border mb-8 rounded-lg border p-4 text-sm">
        <p>
          {outcome.invoices === 0
            ? "No invoices from this supplier are stored yet. Each one is checked as it is saved."
            : `${count(outcome.invoices, "invoice")} from this supplier checked, ${
                outcome.findings ? `${count(outcome.findings, "open finding")}.` : "nothing to query."
              }`}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {outcome.findings > 0 && (
            <Button asChild size="sm">
              <Link href="/findings">See findings</Link>
            </Button>
          )}
          <form action={reopenContractAction}>
            <input type="hidden" name="contractId" value={contract.id} />
            <Button type="submit" size="sm" variant="outline" disabled={demo}>
              Reopen to change
            </Button>
          </form>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          While reopened, invoices are not checked against it. Confirm it again to turn the check back on.
        </p>
      </section>
      {contract.effective_from && (
        <section>
          <h2 className="text-sm font-medium">Period covered</h2>
          <p className="text-muted-foreground mt-2 max-w-prose text-sm">
            {formatDate(contract.effective_from)}
            {contract.effective_to ? ` to ${formatDate(contract.effective_to)}` : " onwards"}
            . Invoices dated in this period are checked against it, even for an
            item the rates below do not price.
          </p>
        </section>
      )}

      <section>
        <h2 className="text-sm font-medium">Agreed rates</h2>
        {contract.rates.length === 0 ? (
          <p className="text-muted-foreground mt-2 max-w-prose text-sm">
            No rate card was found in this contract. That is an ordinary
            document rather than a failure: a services agreement can set out
            what is owed without listing a price per item.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-black/10 dark:divide-white/15">
            {contract.rates.map((rate) => (
              <li key={rate.id} className="py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="font-medium">{rate.printed_name}</span>
                  <span className="tabular-nums">
                    {money(rate.rate, rate.currency)}
                    {rate.unit && <span className="opacity-60"> per {rate.unit}</span>}
                  </span>
                </div>
                <div className="text-muted-foreground mt-1 text-xs">
                  {rate.effective_from ? formatDate(rate.effective_from) : "No start date"}
                  {rate.effective_to ? ` to ${formatDate(rate.effective_to)}` : " onwards"}
                  {rate.item_name
                    ? `, matched to ${rate.item_name}`
                    : ", not yet matched to an item"}
                  {rate.source_page && `, page ${rate.source_page}`}
                </div>
                {rate.source_quote && (
                  <blockquote className="text-muted-foreground mt-1 border-l-2 border-black/20 pl-3 text-xs dark:border-white/20">
                    {rate.source_quote}
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {contract.other_terms.length > 0 && (
        <section className="mt-10">
          <h2 className="text-sm font-medium">Recorded, not checked</h2>
          <p className="text-muted-foreground mt-1 max-w-prose text-sm">
            These were found in the contract and are not compared against
            anything. A volume slab needs a running total across invoices, a
            rebate is worked out at the end of a period, and a revenue share
            depends on a figure no invoice carries. Checking them against one
            invoice would mean guessing.
          </p>
          <ul className="mt-3 divide-y divide-black/10 dark:divide-white/15">
            {contract.other_terms.map((term, i) => (
              <li key={`${term.label}-${i}`} className="py-3">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-medium">{term.label}</span>
                  <span className="text-muted-foreground text-xs">
                    {TERM[term.kind] ?? term.kind}
                    {term.page && `, page ${term.page}`}
                  </span>
                </div>
                <p className="mt-1 max-w-prose text-sm">{term.summary}</p>
                {term.quote && (
                  <blockquote className="text-muted-foreground mt-1 border-l-2 border-black/20 pl-3 text-xs dark:border-white/20">
                    {term.quote}
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {contract.rates.length === 0 && contract.other_terms.length === 0 && (
        <Empty title="Nothing was read out of this one">
          The document was read and no rates or commercial terms came back. It
          may be an annexure, a signature page, or a scan too faint to read.
        </Empty>
      )}
      </div>
    </Page>
  );
}
