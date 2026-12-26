import Link from "next/link";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { getInvoice } from "@/lib/invoices/queries.ts";
import { isUuid } from "@/lib/invoices/filter.ts";
import { TAGS } from "@/lib/contracts/tags.ts";
import { HOLDS_INVOICE } from "@/lib/contracts/recompute.ts";
import { STATE, stateOf, type InvoiceState } from "@/lib/invoices/next-step.ts";
import { DEFAULT_TOLERANCE_RUPEES, describeDiscrepancy, validateArithmetic } from "@/lib/extract/validate.ts";
import { getSetting } from "@/lib/settings/store.ts";
import { NextStep } from "./next-step.tsx";
import type { Tag } from "@/lib/contracts/variance.ts";
import { formatDate, money, unitMoney } from "@/lib/format.ts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Page, StatusBadge } from "../../ui.tsx";
import { InvoiceOriginal } from "../../invoice-original.tsx";
import { DemoNotice } from "../../demo-notice.tsx";
import { SavedNotice } from "../../saved-notice.tsx";
import { savedFrom } from "@/lib/save-ack.ts";
import { Button } from "@/components/ui/button";
import { changeLineItemAction } from "./line-item-actions.ts";
import { listItemChoices } from "@/lib/queries.ts";

export const dynamic = "force-dynamic";

export const metadata = { title: "Invoice" };

export default async function InvoiceDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
}) {
  const [{ id }, { saved }] = await Promise.all([params, searchParams]);

  // A bad id in the URL is a 404, not a crash.
  if (!isUuid(id)) notFound();

  const invoice = await getInvoice(id);
  if (!invoice) notFound();

  const jar = await cookies();
  const signedIn = await isValidSession(jar.get(sessionCookie.name)?.value);
  const dated = formatDate(invoice.invoice_date);
  const items = signedIn ? await listItemChoices() : [];

  const blocking = invoice.lines.filter((line) =>
    line.finding_open && (HOLDS_INVOICE as readonly string[]).includes(line.variance_tag ?? ""),
  );
  const state = stateOf({ ...invoice, blocking: blocking.length });
  const sentences: Record<InvoiceState, () => string | Promise<string>> = {
    void: () => "Voided. It is not counted anywhere.",
    disagrees: async () => {
      // Worked out again from what was saved, so the reason is on the screen
      // rather than only the fact.
      const tolerance = (await getSetting<number>("rounding_tolerance")) ?? DEFAULT_TOLERANCE_RUPEES;
      const problems = validateArithmetic(
        {
          invoice_number: invoice.invoice_number,
          currency: invoice.currency,
          subtotal: invoice.subtotal,
          total: invoice.total,
          taxes: invoice.taxes,
          adjustments: invoice.adjustments,
          taxes_read: true,
          line_items: invoice.lines,
        } as unknown as Parameters<typeof validateArithmetic>[0],
        tolerance,
      ).discrepancies.map((d) => describeDiscrepancy(d));
      return problems.join(" ") || "This invoice was saved without passing its checks. Compare it with the original.";
    },
    paid: () => `Paid on ${formatDate(invoice.paid_on!)}.`,
    held: () => `On hold: ${invoice.hold_reason}`,
    finding: () =>
      `On hold. ${blocking.length === 1 ? "One line disagrees" : `${blocking.length} lines disagree`} with the contract.`,
    ready: () => "Everything checks out. Ready to pay.",
  };
  const sentence = await sentences[state]();

  return (
    <Page title={`Invoice ${invoice.invoice_number}`} lead={`${invoice.vendor_name}, ${dated}`}>
      <SavedNotice invoiceId={savedFrom(saved)} />
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge status={invoice.status} state={STATE[state]} />
        {signedIn && (
          <InvoiceOriginal
            invoiceNumber={invoice.invoice_number}
            date={dated}
            blobUrl={invoice.blob_url}
            contentType={invoice.content_type}
            firstPage={invoice.first_page}
          />
        )}
        <Link href={`/vendors/${invoice.vendor_id}`} className="text-sm underline underline-offset-4">
          {invoice.vendor_name}
        </Link>
      </div>

      {signedIn && (
        <NextStep
          invoiceId={invoice.id}
          state={state}
          sentence={sentence}
          reviewLine={state === "finding" ? blocking[0].id : null}
          today={new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}
        />
      )}

      <h2 className="mt-8 text-lg font-semibold">Lines</h2>
      {invoice.lines.length === 0 ? (
        <p className="mt-2 text-sm opacity-70">This invoice was saved with no lines.</p>
      ) : (
        <Table className="mt-3">
          <TableHeader>
            <TableRow>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Unit price</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Check</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoice.lines.map((line) => {
              const tag = line.variance_tag ? TAGS[line.variance_tag as Tag] : undefined;
              const flagged = line.variance_tag !== null && line.variance_tag !== "matches_contract";
              return (
                <TableRow key={line.id}>
                  <TableCell className="whitespace-normal">
                    <span className="block">{line.raw_description}</span>
                    {line.item_id && line.item_name ? (
                      <Link
                        href={`/items/${line.item_id}`}
                        className="text-xs underline underline-offset-4 opacity-70"
                      >
                        {line.item_name}
                      </Link>
                    ) : (
                      <span className="text-xs opacity-60">Not matched to an item</span>
                    )}
                    {signedIn && state !== "void" && (
                      <details className="mt-1 text-xs">
                        <summary className="cursor-pointer opacity-70">Change item</summary>
                        <form action={changeLineItemAction} className="mt-2 flex flex-wrap items-center gap-2">
                          <input type="hidden" name="lineId" value={line.id} />
                          <select
                            name="itemId"
                            aria-label={`Item for ${line.raw_description}`}
                            defaultValue={line.item_id ?? "new"}
                            className="border-input bg-background h-8 max-w-56 rounded-md border px-2"
                          >
                            <option value="new">New item: {line.raw_description}</option>
                            {items.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                          <Button type="submit" size="xs" variant="outline">
                            Save
                          </Button>
                        </form>
                      </details>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {line.quantity}
                    {line.unit && <span className="opacity-60"> {line.unit}</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {unitMoney(line.unit_price, invoice.currency)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(line.amount, invoice.currency)}
                  </TableCell>
                  <TableCell>
                    {flagged && tag ? (
                      <Link href={`/findings/${line.id}`} className="text-xs underline underline-offset-4">
                        {tag.label}
                        {!line.finding_open && ", accepted"}
                      </Link>
                    ) : tag ? (
                      <span className="text-xs opacity-60">{tag.label}</span>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <dl className="mt-6 ml-auto flex max-w-sm flex-col gap-1.5 text-sm">
        <div className="flex justify-between gap-6">
          <dt className="opacity-70">Subtotal</dt>
          <dd className="tabular-nums">{money(invoice.subtotal, invoice.currency)}</dd>
        </div>
        {invoice.taxes.map((tax, index) => (
          <div key={`tax-${index}`} className="flex justify-between gap-6">
            <dt className="opacity-70">
              {tax.label}
              {tax.included && <span className="text-xs"> (already in the prices)</span>}
            </dt>
            <dd className="tabular-nums">{money(tax.amount, invoice.currency)}</dd>
          </div>
        ))}
        {invoice.adjustments.map((adjustment, index) => (
          <div key={`adj-${index}`} className="flex justify-between gap-6">
            <dt className="opacity-70">{adjustment.label}</dt>
            <dd className="tabular-nums">{money(adjustment.amount, invoice.currency)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-6 border-t border-black/10 pt-1.5 font-semibold dark:border-white/15">
          <dt>Total</dt>
          <dd className="tabular-nums">{money(invoice.total, invoice.currency)}</dd>
        </div>
      </dl>

      <p className="mt-8 text-sm">
        <Link href="/invoices" className="underline underline-offset-4">
          All invoices
        </Link>
      </p>
      <DemoNotice />
    </Page>
  );
}
