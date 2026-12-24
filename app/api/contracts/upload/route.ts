import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse, type NextRequest } from "next/server.js";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { CONTRACT_READER_SECRET } from "@/lib/contracts/read.ts";
import { describeSecret } from "@/lib/settings/store.ts";
import { registerUpload } from "@/lib/contracts/queue.ts";
import { callWorker } from "@/lib/contracts/cron.ts";
import { del } from "@vercel/blob";
import { MAX_CONTRACT_BYTES } from "@/lib/contracts/limits.ts";
import { track } from "@/lib/analytics/server.ts";

export const runtime = "nodejs";

/**
 * A contract goes from the browser straight to blob storage.
 *
 * Invoices are posted through a route, which works because an invoice is a
 * page or two. A two hundred page contract is past the 4.5 MB a Vercel
 * function will take as a request body, so the server never sees the bytes: it
 * hands out a token, the browser uploads, and the callback records the row.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json()) as HandleUploadBody;

  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        // Checked here and not only in the browser: this is the point where a
        // token to write into the blob store is handed out.
        const jar = await cookies();
        if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) {
          throw new Error("Sign in to upload a contract.");
        }

        // A disabled dropzone is a courtesy, not a guard. Without a key the
        // upload would succeed and the queue would then fail on every file.
        const key = await describeSecret(CONTRACT_READER_SECRET);
        if (!key.present) {
          throw new Error(
            "Contracts are read through OpenRouter, and no OpenRouter key is saved. Add one in settings before uploading.",
          );
        }

        // The browser sends the file's SHA-256 alongside its name. Hashing
        // here instead would mean the server reading bytes it deliberately
        // never receives, which is the whole reason the upload is direct.
        const sent = readPayload(clientPayload);
        if (!sent) {
          throw new Error("That upload did not say what file it is. Reload the page and try again.");
        }

        return {
          allowedContentTypes: ["application/pdf"],
          // Matches what the browser asks for. A mismatch here is refused by
          // Blob rather than quietly downgraded, which is the right way round.
          access: "private" as const,
          maximumSizeInBytes: MAX_CONTRACT_BYTES,
          // Carried through to the callback, which runs without a session.
          tokenPayload: JSON.stringify(sent),
          addRandomSuffix: true,
        };
      },

      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const sent = readPayload(tokenPayload);
        if (!sent) return;

        // The digest is the closest thing a contract has to a natural key.
        // Invoices get duplicate detection from UNIQUE (vendor_id,
        // invoice_number); a contract has no such pair, so the same file
        // dropped twice is recognised by being the same file.
        //
        const { kind, discard } = await registerUpload(sent.name, blob.url, sent.digest);
        if (discard) await del(discard).catch(() => console.error("contract_blob_delete_failed", discard));
        // Started from here as well as from the browser: this callback can
        // arrive after the browser's nudge found nothing waiting.
        if (kind !== "duplicate") callWorker(request.nextUrl.origin);
        await track("contract_queued", { duplicate: kind === "duplicate" });
      },
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "That upload could not be accepted." },
      { status: 400 },
    );
  }
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The file's name and content hash, as the browser sent them.
 *
 * Checked rather than trusted. The digest is a unique key, so a caller sending
 * a constant would make every contract after the first vanish into an
 * ON CONFLICT DO NOTHING with nothing to show for it. A string that is not a
 * SHA-256 is refused outright.
 */
function readPayload(raw?: string | null): { name: string; digest: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { name?: unknown; digest?: unknown };
    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    const digest = typeof parsed.digest === "string" ? parsed.digest.toLowerCase() : "";
    if (!name || !SHA256.test(digest)) return null;
    return { name: name.slice(0, 200), digest };
  } catch {
    return null;
  }
}
