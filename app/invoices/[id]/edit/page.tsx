import Link from "next/link";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { isUuid } from "@/lib/invoices/filter.ts";
import { getInvoice } from "@/lib/invoices/queries.ts";
import { getEditable } from "@/lib/invoices/update.ts";
import { DEFAULT_TOLERANCE_RUPEES } from "@/lib/extract/validate.ts";
import { getSetting } from "@/lib/settings/store.ts";
import { ReviewForm } from "../../../review/[id]/review-form.tsx";
import { OriginalPane } from "../../../original-pane.tsx";

export const dynamic = "force-dynamic";

export const metadata = { title: "Edit invoice" };

export default async function EditInvoice({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const jar = await cookies();
  if (!isUuid(id) || !(await isValidSession(jar.get(sessionCookie.name)?.value))) notFound();
  const [editable, invoice] = await Promise.all([getEditable(id), getInvoice(id)]);
  if (!editable || !invoice) notFound();
  const tolerance = (await getSetting<number>("rounding_tolerance")) ?? DEFAULT_TOLERANCE_RUPEES;

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <h1 className="text-2xl font-semibold sm:text-3xl">Edit invoice {invoice.invoice_number}</h1>
      <p className="mt-2 text-sm">
        <Link href={`/invoices/${id}`} className="underline underline-offset-4">
          Back without saving
        </Link>
      </p>
      <div className={`mt-8 grid gap-6 ${invoice.blob_url ? "lg:grid-cols-2" : "max-w-3xl"}`}>
        {invoice.blob_url && (
          <div className="lg:sticky lg:top-6 lg:self-start">
            <h2 className="text-sm font-medium">Original</h2>
            <OriginalPane
              blobUrl={invoice.blob_url}
              contentType={invoice.content_type ?? "application/pdf"}
              firstPage={invoice.first_page}
              name={`invoice ${invoice.invoice_number}`}
            />
          </div>
        )}
        <ReviewForm editingId={id} initial={editable} tolerance={tolerance} notes={[]} nextHref={null} />
      </div>
    </main>
  );
}
