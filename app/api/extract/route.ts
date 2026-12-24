import { get } from "@vercel/blob";
import { NextResponse, type NextRequest } from "next/server.js";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { pool, query } from "@/lib/db.ts";
import { discardUpload } from "@/lib/blob.ts";
import { claimUpload, keepAnswer, releaseClaim } from "@/lib/extract/claim.ts";
import { extractWithAnthropic } from "@/lib/extract/anthropic.ts";
import { extractWithOpenRouter } from "@/lib/extract/openrouter.ts";
import { DEFAULT_ANTHROPIC_MODEL, getProvider, MODEL_SETTING } from "@/lib/extract/provider.ts";
import { DEFAULT_OPENROUTER_MODEL } from "@/lib/extract/models.ts";
import {
  DEFAULT_TOLERANCE_RUPEES,
  describeDiscrepancy,
  findRepeats,
  validateArithmetic,
  warning,
} from "@/lib/extract/validate.ts";
import type { ExtractedInvoice } from "@/lib/extract/schema.ts";
import { MAX_INVOICES_PER_FILE, MAX_PDF_PAGES, storedType } from "@/lib/upload.ts";
import { normalizeAddress, normalizeName, normalizeTaxId } from "@/lib/vendors/normalize.ts";
import { countPages } from "@/lib/pdf.ts";
import { recordExtraction } from "@/lib/usage.ts";
import { trackError } from "@/lib/analytics/server.ts";
import { getSetting } from "@/lib/settings/store.ts";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Whether this supplier's invoice number is already stored. Matched on the
 * normalized vendor identity used by the save path, so formatting differences
 * do not turn the same registration or address into a second supplier.
 */
async function alreadySaved(invoice: ExtractedInvoice): Promise<boolean> {
  const normalizedName = normalizeName(invoice.vendor_name);
  const normalizedAddress = normalizeAddress(invoice.vendor_address ?? "");
  const normalizedTaxId = invoice.tax_id ? normalizeTaxId(invoice.tax_id) : null;
  const rows = await query(
    `SELECT 1 FROM invoice i JOIN vendor v ON v.id = i.vendor_id
     WHERE i.invoice_number = $1
       AND CASE WHEN $2::text IS NOT NULL
                THEN v.tax_id_kind = $3 AND v.normalized_tax_id = $4
                ELSE v.tax_id IS NULL
                     AND v.normalized_name = $5
                     AND v.normalized_address = $6
           END
     LIMIT 1`,
    [
      invoice.invoice_number,
      invoice.tax_id,
      invoice.tax_id_kind,
      normalizedTaxId,
      normalizedName,
      normalizedAddress,
    ],
  );
  return rows.length > 0;
}

type Outcome = {
  outcome: Awaited<ReturnType<typeof extractWithAnthropic>>;
  cost: Awaited<ReturnType<typeof recordExtraction>>["cost"];
};

export async function POST(request: NextRequest) {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) {
    return NextResponse.json({ error: "Sign in to upload." }, { status: 401 });
  }

  // Only the URL is taken from the request. The name and type come from the
  // upload row and the bytes, since the browser can send anything.
  const { url } = await request.json().catch(() => ({}));
  if (typeof url !== "string") {
    return NextResponse.json({ error: "Expected a stored file." }, { status: 400 });
  }

  // Only a blob this app stored, and by one request at a time.
  const claimed = await claimUpload<Outcome>(url);
  if (!claimed) {
    return NextResponse.json(
      { error: "That file was not uploaded here, or has already been read." },
      { status: 404 },
    );
  }

  // The upload row lasts until the drafts are stored. Before the provider has
  // answered, a failure deletes the file, since nothing was bought. After, both
  // are kept so the save can be tried again without paying twice (#320).
  let kept = claimed.answer !== null;
  try {
    const provider = await getProvider();

    // Read the private blob here rather than handing the provider a URL. A
    // private blob has no URL anyone can fetch, which is the point of it.
    const stored = await get(url, { access: "private" });
    if (!stored) {
      await discardUpload(url);
      return NextResponse.json({ error: "Could not read the uploaded file." }, { status: 502 });
    }
    const bytes = Buffer.from(await new Response(stored.stream).arrayBuffer());
    const data = bytes.toString("base64");
    const name = claimed.file_name;
    const contentType = storedType(bytes, claimed.content_type);
    // The upload route refused any PDF it could not count, so null here means
    // the stored file is not what was checked. Counted again rather than
    // trusted, because a PDF accepted as an image was never counted there.
    const pages = contentType === "application/pdf" ? await countPages(bytes) : 1;
    if (pages === null) {
      await discardUpload(url);
      return NextResponse.json({ error: "Could not open the stored PDF." }, { status: 422 });
    }
    if (pages > MAX_PDF_PAGES) {
      await discardUpload(url);
      return NextResponse.json(
        { error: `${pages} pages is over the ${MAX_PDF_PAGES} page limit.` },
        { status: 413 },
      );
    }

    const read = async () => {
      // Kept for the record below, so a failed call is still attributable to the
      // model that failed, where the provider told us nothing.
      const configuredModel =
        provider === "anthropic"
          ? DEFAULT_ANTHROPIC_MODEL
          : ((await getSetting<string>(MODEL_SETTING)) ?? DEFAULT_OPENROUTER_MODEL);

      const startedAt = Date.now();
      const outcome =
        provider === "anthropic"
          ? await extractWithAnthropic({ data, contentType, pages })
          : await extractWithOpenRouter({ data, contentType, pages });

      // Recorded for every call, including the ones that came to nothing. A
      // failure is paid for too, and a month of them is worth seeing.
      const meta = outcome.ok ? outcome.meta : {};
      const { cost } = await recordExtraction({
        provider,
        model: String(meta.model ?? configuredModel),
        inputTokens: (meta.input_tokens as number | null) ?? null,
        outputTokens: (meta.output_tokens as number | null) ?? null,
        pages,
        invoices: outcome.ok ? outcome.invoices.length : 0,
        durationMs: Date.now() - startedAt,
        outcome: outcome.ok ? "extracted" : outcome.notInvoice ? "not_an_invoice" : "failed",
      });
      return { outcome, cost };
    };
    const { outcome, cost } = claimed.answer ?? (await read());

    if (!outcome.ok) {
      // A file that is not an invoice leaves nothing behind either: no draft
      // to confirm by accident, no original kept for a file nobody wanted read.
      await discardUpload(url);
      return NextResponse.json(
        { error: outcome.error, notInvoice: outcome.notInvoice === true, cost },
        { status: 422 },
      );
    }

    if (!kept) {
      await keepAnswer(url, { outcome, cost });
      kept = true;
    }

    const tolerance =
      (await getSetting<number>("rounding_tolerance")) ?? DEFAULT_TOLERANCE_RUPEES;
    const repeats = findRepeats(outcome.invoices.map((f) => f.invoice));

    const drafts = [];
    for (const [i, found] of outcome.invoices.entries()) {
      const checks = validateArithmetic(found.invoice, tolerance);
      if (repeats.has(i)) checks.discrepancies.push(warning("repeated_in_file"));
      if (await alreadySaved(found.invoice)) checks.discrepancies.push(warning("already_saved"));
      drafts.push({ found, discrepancies: checks.discrepancies });
    }

    // All or none. Half the invoices of a file saved as drafts, with the
    // original then deleted by the catch below, would leave drafts pointing at
    // nothing.
    const client = await pool.connect();
    const ids: string[] = [];
    try {
      await client.query("BEGIN");
      for (const { found, discrepancies } of drafts) {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO draft (blob_url, file_name, content_type, extracted, discrepancies,
                              status, extraction_meta, first_page, last_page)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            url,
            name,
            contentType,
            JSON.stringify(found.invoice),
            JSON.stringify(discrepancies),
            discrepancies.length ? "needs_review" : "checks_passed",
            JSON.stringify(outcome.meta),
            found.first_page,
            found.last_page,
          ],
        );
        ids.push(rows[0].id);
      }
      // The drafts own the file from here.
      await client.query("DELETE FROM upload WHERE blob_url = $1", [url]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    // Ownership has transferred. The drafts share the blob from here, and it
    // goes when the last of them is discarded.
    return NextResponse.json({
      // What this file actually cost, so the screen can put a real figure
      // beside the estimate it gave before spending anything.
      // Zero when this reading was paid for on an earlier try.
      cost: claimed.answer ? 0 : cost,
      drafts: drafts.map(({ found, discrepancies }, i) => ({
        id: ids[i],
        firstPage: found.first_page,
        lastPage: found.last_page,
        summary: discrepancies.length
          ? `${found.invoice.invoice_number}: ${discrepancies.map((d) => describeDiscrepancy(d)).join(" ")}`
          : `${found.invoice.vendor_name}, ${found.invoice.invoice_number}, ${found.invoice.line_items.length} line items. The figures add up.`,
      })),
      overLimit: drafts.length > MAX_INVOICES_PER_FILE,
    });
  } catch (error) {
    console.error("extraction failed after claiming the upload", error);
    await trackError(error, { route: "extract", content_type: claimed.content_type });
    if (kept) {
      await releaseClaim(url).catch(() => console.error("upload_release_failed"));
      return NextResponse.json(
        { error: "The invoice was read but not saved. Trying again costs nothing.", retry: true },
        { status: 500 },
      );
    }
    await discardUpload(url);
    return NextResponse.json({ error: "Could not read that invoice." }, { status: 500 });
  }
}
