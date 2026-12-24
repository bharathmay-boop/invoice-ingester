import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { sessionRole, sessionCookie } from "@/lib/auth.ts";
import { query } from "@/lib/db.ts";
import { upgradeStoredInvoice } from "@/lib/extract/stored.ts";
import { originalHref, originalSrc } from "@/lib/original.ts";
import type { ExtractedInvoice } from "@/lib/extract/schema.ts";
import {
  DEFAULT_TOLERANCE_RUPEES,
  describeDiscrepancy,
  type Discrepancy,
} from "@/lib/extract/validate.ts";
import { getSetting } from "@/lib/settings/store.ts";
import { ReviewForm } from "./review-form.tsx";
import { SavedNotice } from "../../saved-notice.tsx";
import { savedFrom } from "@/lib/save-ack.ts";
import { readBy } from "@/lib/read-by.ts";

export const dynamic = "force-dynamic";

export const metadata = { title: "Review" };

type DraftRow = {
  id: string;
  blob_url: string;
  file_name: string;
  content_type: string;
  extracted: ExtractedInvoice;
  discrepancies: Discrepancy[];
  first_page: number | null;
  last_page: number | null;
  /** Drafts from the same file still waiting, this one included. */
  siblings: number;
  /** Which model read it, among other things; see readBy. */
  extraction_meta: unknown;
  is_demo: boolean;
};

export default async function Review({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
}) {
  const [{ id }, { saved }] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const [draft] = await query<DraftRow>(
    `SELECT id, blob_url, file_name, content_type, extracted, discrepancies,
            first_page, last_page, extraction_meta, is_demo,
            (SELECT count(*)::int FROM draft s WHERE s.blob_url = d.blob_url) AS siblings
     FROM draft d WHERE id = $1`,
    [id],
  );
  if (!draft) notFound();

  // A draft can outlive a schema change: it is an invoice that was extracted
  // and not yet saved, so one written in September is read by code that did
  // not exist then. Brought up to the current shape here rather than left to
  // every screen that touches it.
  draft.extracted = upgradeStoredInvoice(draft.extracted);
  const tolerance = (await getSetting<number>("rounding_tolerance")) ?? DEFAULT_TOLERANCE_RUPEES;

  // The next draft from the same file, so a batch can be walked without going
  // back to the upload list between invoices.
  // The one after this, not merely another one. Ordering by the same pair the
  // list uses and taking the first past this draft, so three invoices go
  // first, second, third rather than bouncing between the first two.
  const [next] = await query<{ id: string }>(
    `SELECT id FROM draft
     WHERE blob_url = $1
       AND (coalesce(first_page, 0), created_at, id) >
           (SELECT coalesce(first_page, 0), created_at, id FROM draft WHERE id = $2)
     ORDER BY coalesce(first_page, 0), created_at, id
     LIMIT 1`,
    [draft.blob_url, draft.id],
  );

  // The proxy already turns away anyone signed out; this page does not rely on it.
  const role = await sessionRole((await cookies()).get(sessionCookie.name)?.value);
  if (!role) notFound();
  const demo = role === "demo";

  const original = originalSrc(draft.blob_url);
  // The browser's PDF viewer opens at a page given in the fragment, so the
  // invoice being reviewed is the one on screen.
  const atPage = originalHref(draft.blob_url, draft.content_type, draft.first_page);
  const pages =
    draft.first_page && draft.last_page && draft.last_page > draft.first_page
      ? `pages ${draft.first_page} to ${draft.last_page}`
      : draft.first_page
        ? `page ${draft.first_page}`
        : null;

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      {/* The invoice before this one in the same file, just saved (#247). */}
      <SavedNotice invoiceId={savedFrom(saved)} />
      <h1 className="text-2xl font-semibold sm:text-3xl">Review</h1>
      <p className="text-muted-foreground mt-2 text-sm">
        {draft.file_name}
        {draft.siblings > 1 && (
          <>
            {" · "}
            <span className="text-foreground font-medium">
              {draft.siblings} invoices from this file left to review
            </span>
          </>
        )}
        {pages && draft.content_type === "application/pdf" && <> · {pages}</>}
      </p>

      {/* Side by side is the design. Checking an extraction means comparing it
          to its source, and a layout that makes you hold a number in your head
          while you scroll has already failed. */}
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <div className="lg:sticky lg:top-6 lg:self-start">
          <h2 className="text-sm font-medium">Original</h2>
          <div className="border-border bg-muted/30 mt-3 overflow-hidden rounded-lg border">
            {draft.content_type === "application/pdf" ? (
              <object
                // Keyed on the page: an <object> does not reload when only the
                // fragment of its data changes.
                key={atPage}
                data={atPage}
                type="application/pdf"
                className="h-[70vh] w-full"
                aria-label={`The original of ${draft.file_name}`}
              >
                <p className="p-6 text-sm">
                  This browser will not display the PDF inline.{" "}
                  <a href={atPage} className="underline">
                    Open it in a new tab
                  </a>
                  .
                </p>
              </object>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={original}
                alt={`The original of ${draft.file_name}`}
                className="max-h-[70vh] w-full object-contain"
              />
            )}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-medium">Extracted</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Kept as a draft until you save it. It counts in your spend from then.
          </p>
          {readBy(draft.extraction_meta, draft.is_demo) && (
            <p className="text-muted-foreground mt-1 text-xs">{readBy(draft.extraction_meta, draft.is_demo)}</p>
          )}
          <div className="mt-3">
            {/* A demo session sees the screen as the owner would, with every
              control disabled rather than left to fail with a 403 (#234). */}
            <fieldset disabled={demo} className="min-w-0">
            <ReviewForm
              draftId={draft.id}
              initial={draft.extracted}
              tolerance={tolerance}
              // Only what the figures cannot say for themselves: the screen
              // recomputes the rest as they are corrected.
              notes={draft.discrepancies
                .filter((d) => d.check === "repeated_in_file" || d.check === "already_saved")
                .map((d) => describeDiscrepancy(d))}
              nextHref={next ? `/review/${next.id}` : null}
            />
            </fieldset>
          </div>
        </div>
      </div>
    </main>
  );
}
