import { originalHref, originalSrc } from "@/lib/original.ts";

/** The stored file, beside the figures being checked against it. */
export function OriginalPane({
  blobUrl,
  contentType,
  firstPage,
  name,
}: {
  blobUrl: string;
  contentType: string;
  firstPage: number | null;
  name: string;
}) {
  // The browser's PDF viewer opens at a page given in the fragment, so the
  // invoice in question is the one on screen.
  const atPage = originalHref(blobUrl, contentType, firstPage);
  return (
    <div className="border-border bg-muted/30 mt-3 overflow-hidden rounded-lg border">
      {contentType === "application/pdf" ? (
        <object
          // Keyed on the page: an <object> does not reload when only the
          // fragment of its data changes.
          key={atPage}
          data={atPage}
          type="application/pdf"
          className="h-[70vh] w-full"
          aria-label={`The original of ${name}`}
        >
          <p className="p-6 text-sm">
            This browser will not display the PDF inline.{" "}
            <a href={atPage} target="_blank" rel="noreferrer" className="underline">
              Open it in a new tab
            </a>
            .
          </p>
        </object>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={originalSrc(blobUrl)} alt={`The original of ${name}`} className="max-h-[70vh] w-full object-contain" />
      )}
    </div>
  );
}
