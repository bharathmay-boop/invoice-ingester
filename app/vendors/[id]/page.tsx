import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { InvoiceOriginal } from "../../invoice-original.tsx";
import { getVendor, listVendorInvoices } from "@/lib/queries.ts";
import { formatDate, money, moneyRounded } from "@/lib/format.ts";
import { Empty, Page, Stat, StatusBadge } from "../../ui.tsx";
import { DemoNotice } from "../../demo-notice.tsx";
import { after } from "next/server.js";
import { track } from "@/lib/analytics/server.ts";

export const dynamic = "force-dynamic";

const taxLabel = (kind: "gstin" | "vat" | "ein" | null) =>
  kind === "gstin" ? "GSTIN" : kind === "vat" ? "VAT number" : kind === "ein" ? "EIN" : "Tax number";

export default async function VendorDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // A bad id in the URL is a 404, not a crash.
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const vendor = await getVendor(id);
  if (!vendor) notFound();

  const invoices = await listVendorInvoices(id);
  after(() => track("vendor_viewed", { invoices: invoices.length }));
  // Originals are only readable with a session, so the icon is only offered
  // with one. An icon that answers 401 is worse than no icon.
  const jar = await cookies();
  const signedIn = await isValidSession(jar.get(sessionCookie.name)?.value);

  return (
    <Page title={vendor.name} lead={vendor.address ?? undefined}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Total spend"
          value={vendor.spends.map((entry) =>
            moneyRounded(entry.spend, entry.currency),
          ).join(" / ") || "Nothing confirmed"}
          note="Grouped by currency"
        />
        <Stat
          label="Invoices"
          value={String(vendor.invoice_count)}
          note={vendor.needs_review > 0 ? `${vendor.needs_review} need checking` : "All checked"}
        />
        <Stat
          label={taxLabel(vendor.tax_id_kind)}
          value={vendor.tax_id ?? "Not on file"}
        />
      </div>

      <h2 className="mt-10 text-lg font-semibold">Invoices</h2>
      {invoices.length === 0 ? (
        <Empty title="No invoices from this vendor yet" />
      ) : (
        <ul className="mt-3 divide-y divide-black/10 dark:divide-white/15">
          {invoices.map((invoice) => (
            <li
              key={invoice.id}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
            >
              <span className="flex flex-col">
                <Link href={`/invoices/${invoice.id}`} className="font-medium underline underline-offset-4">
                  {invoice.invoice_number}
                </Link>
                <span className="text-xs opacity-60">{formatDate(invoice.invoice_date)}</span>
              </span>
              <span className="flex items-center gap-3">
                <StatusBadge status={invoice.status} />
                <span className="font-semibold tabular-nums">
                  {money(invoice.total, invoice.currency)}
                </span>
                {signedIn && (
                  <InvoiceOriginal
                    invoiceNumber={invoice.invoice_number}
                    date={formatDate(invoice.invoice_date)}
                    blobUrl={invoice.blob_url}
                    contentType={invoice.content_type}
                    firstPage={invoice.first_page}
                  />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-8 text-sm">
        <Link href="/vendors" className="underline">All vendors</Link>
      </p>
      <DemoNotice />
    </Page>
  );
}
