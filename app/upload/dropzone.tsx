"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ACCEPT_ATTRIBUTE, MAX_BYTES, MAX_INVOICES_PER_FILE, reject } from "@/lib/upload.ts";
import { capture } from "../analytics-provider.tsx";
import type { Estimate } from "@/lib/extract/estimate.ts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Stage = "queued" | "uploading" | "extracting" | "ready" | "rejected" | "not_invoice" | "failed";

type Item = {
  id: string;
  name: string;
  size: number;
  stage: Stage;
  note: string;
  /** One per invoice found in the file. */
  drafts?: Draft[];
  /** When the current in-flight stage began, for the elapsed timer. */
  startedAt?: number;
  /** Set when the file was read but not saved: reading it again is free. */
  retryUrl?: string;
};

type Draft = { id: string; firstPage: number; lastPage: number; summary: string };

/** Dollars, at the precision the figure deserves rather than more. */
function money(amount: number): string {
  return amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}

const formatSpend = money;

/** When a stage began. Only ever called from an event handler. */
const clock = () => Date.now();

function priceEach({ low, high, model }: Estimate): string {
  if (low === null || high === null) {
    return `Cost per file is not known for ${model}.`;
  }
  return `About ${money(low)} to ${money(high)} a file with ${model}.`;
}

function estimateFor(estimate: Estimate, files: number): string {
  const { low, high } = estimate;
  if (low === null || high === null) {
    return `Cost per file is not known for ${estimate.model}, so this batch cannot be priced beforehand.`;
  }
  return `That is roughly ${money(low * files)} to ${money(high * files)}, at ${money(low)} to ${money(high)} a file.`;
}

const pagesOf = (d: Draft) =>
  d.lastPage > d.firstPage ? `Pages ${d.firstPage} to ${d.lastPage}` : `Page ${d.firstPage}`;

const STEPS = [
  { label: "Upload", stage: "uploading" },
  { label: "Read", stage: "extracting" },
  { label: "Check", stage: "ready" },
] as const;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return <span className="tabular-nums">{Math.max(0, Math.round((now - since) / 1000))}s</span>;
}

/**
 * Upload, read, check, with the live step spinning. Only drawn while a file is
 * in flight or done: a file that stopped just shows its reason.
 */
function Steps({ stage }: { stage: Stage }) {
  const current = STEPS.findIndex((s) => s.stage === stage);
  const at = stage === "queued" ? -1 : current;
  return (
    <ol className="flex items-center gap-2 text-xs">
      {STEPS.map((step, i) => {
        const done = i < at || stage === "ready";
        const active = i === at && stage !== "ready";
        return (
          <li
            key={step.label}
            className={`flex items-center gap-1.5 ${
              done ? "text-foreground" : active ? "text-foreground font-medium" : "text-muted-foreground"
            }`}
          >
            {done ? (
              <CheckIcon className="text-primary size-3.5" aria-hidden />
            ) : active ? (
              <Spinner className="size-3.5 motion-reduce:animate-none" aria-hidden />
            ) : (
              <span className="bg-border size-1.5 rounded-full" aria-hidden />
            )}
            {step.label}
            {i < STEPS.length - 1 && <span className="bg-border ml-1 h-px w-4" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

/** Stages where the file went no further, so there is no step trail to draw. */
const STOPPED: Stage[] = ["rejected", "not_invoice", "failed"];

const STAGE_TEXT: Record<Stage, string> = {
  queued: "Waiting",
  uploading: "Uploading",
  extracting: "Reading the invoice",
  ready: "Ready to review",
  rejected: "Not accepted",
  not_invoice: "Not an invoice",
  failed: "Failed",
};

export function Dropzone({
  enabled,
  estimate,
  unsaved = [],
}: {
  enabled: boolean;
  estimate: Estimate;
  /** Read earlier and not saved; offered again so a reload does not lose them. */
  unsaved?: { url: string; name: string }[];
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [items, setItems] = useState<Item[]>(() =>
    unsaved.map((file) => ({
      id: file.url,
      name: file.name,
      size: 0,
      stage: "failed" as Stage,
      note: "Read but not saved. Trying again costs nothing.",
      retryUrl: file.url,
    })),
  );
  // What this session has actually spent, added up from what each call cost.
  const [spent, setSpent] = useState(0);
  // A batch big enough to be worth asking about, held until it is confirmed.
  const [pending, setPending] = useState<File[] | null>(null);

  function update(id: string, patch: Partial<Item>) {
    setItems((current) => current.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  }

  /**
   * Big batches ask first. Thirty files is real money out of someone's own
   * key, and an estimate nobody had to go looking for is the whole point.
   */
  function offer(files: FileList | null) {
    if (!files || !enabled) return;
    const chosen = [...files];
    if (chosen.length >= estimate.confirmAt) {
      setPending(chosen);
      return;
    }
    void handle(chosen);
  }

  /** Reads a stored file into drafts. Also the retry, when only the save failed. */
  async function read(id: string, url: string) {
    try {
      await attempt(id, url);
    } catch (error) {
      // A dropped connection must not leave a row spinning with no way back.
      update(id, {
        stage: "failed",
        note: error instanceof Error ? error.message : "Something went wrong.",
        retryUrl: url,
      });
    }
  }

  async function attempt(id: string, url: string) {
    update(id, { stage: "extracting", startedAt: clock(), retryUrl: undefined });
    const extracted = await fetch("/api/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: url }),
    });
    const outcome = await extracted.json().catch(() => ({}));
    if (typeof outcome.cost === "number") setSpent((total) => total + outcome.cost);
    if (!extracted.ok) {
      capture("upload_rejected", { not_an_invoice: outcome.notInvoice === true });
      update(id, {
        stage: outcome.notInvoice ? "not_invoice" : "failed",
        note: outcome.error ?? "Extraction failed.",
        retryUrl: outcome.retry ? url : undefined,
      });
      return;
    }

    const drafts: Draft[] = outcome.drafts ?? [];
    capture("upload_extracted", { invoices: drafts.length, over_limit: outcome.overLimit === true });
    update(id, {
      stage: "ready",
      drafts,
      note:
        drafts.length === 1
          ? drafts[0].summary
          : `${drafts.length} invoices found.` +
            (outcome.overLimit
              ? ` That is over the ${MAX_INVOICES_PER_FILE} per file limit. All were read, but split larger files next time.`
              : ""),
    });
  }

  async function handle(files: File[] | FileList | null) {
    if (!files || !enabled) return;

    const queued: Item[] = [...files].map((file) => {
      const refusal = reject(file);
      return {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        stage: refusal ? ("rejected" as Stage) : ("queued" as Stage),
        note: refusal?.reason ?? "",
      };
    });

    setItems((current) => [...queued, ...current]);

    // One at a time. Extraction costs money per file, and a serial queue makes
    // the running total visible rather than spending it all at once.
    for (const [index, file] of [...files].entries()) {
      const item = queued[index];
      if (item.stage === "rejected") continue;

      try {
        update(item.id, { stage: "uploading", startedAt: clock() });
        capture("upload_started", { content_type: file.type, size_bytes: file.size });
        const body = new FormData();
        body.append("file", file);

        const stored = await fetch("/api/upload", { method: "POST", body });
        const result = await stored.json().catch(() => ({}));
        if (!stored.ok) {
          update(item.id, { stage: "failed", note: result.error ?? "Upload failed." });
          continue;
        }

        await read(item.id, result.url);
      } catch (error) {
        update(item.id, {
          stage: "failed",
          note: error instanceof Error ? error.message : "Something went wrong.",
        });
      }
    }

    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (enabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          offer(e.dataTransfer.files);
        }}
        className={`rounded-lg border border-dashed px-6 py-12 text-center transition-colors ${
          over ? "border-primary bg-accent/50" : "border-border"
        } ${enabled ? "" : "opacity-60"}`}
      >
        <p className="font-medium">
          {enabled ? "Drop invoices here" : "Uploading needs a provider key"}
        </p>
        <p className="text-muted-foreground mt-1 text-sm">
          PDF or image (JPEG, PNG, WebP), up to {MAX_INVOICES_PER_FILE} invoices and {MAX_BYTES / 1024 / 1024}MB per file.
          Several files at once is fine.
        </p>
        <p className="text-muted-foreground mt-2 text-xs">
          {priceEach(estimate)} Reading is paid for from your own key, whether
          or not you save what comes back.
        </p>

        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="sr-only"
          disabled={!enabled}
          onChange={(e) => {
            offer(e.target.files);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          disabled={!enabled}
          onClick={() => input.current?.click()}
        >
          Choose files
        </Button>
      </div>

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Read {pending?.length} files?</DialogTitle>
            <DialogDescription>
              {estimateFor(estimate, pending?.length ?? 0)} Each file is read
              once, with your {estimate.model} key, whether or not you save what
              comes back.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const files = pending;
                setPending(null);
                void handle(files);
              }}
            >
              Read them
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {spent > 0 && (
        <p className="text-muted-foreground text-xs">
          Spent {formatSpend(spent)} so far this session, from what each call
          actually used.
        </p>
      )}

      {items.length > 0 && (
        <ul className="divide-border divide-y">
          {items.map((item) => (
            <li key={item.id} className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              {(item.stage === "uploading" || item.stage === "extracting") && (
                <span className="bg-muted absolute inset-x-0 bottom-0 h-0.5 overflow-hidden" aria-hidden>
                  <span className="bg-primary animate-indeterminate block h-full w-1/4 motion-reduce:animate-none" />
                </span>
              )}
              <span className="flex flex-col gap-1">
                <span className="text-sm font-medium">{item.name}</span>
                {!STOPPED.includes(item.stage) && <Steps stage={item.stage} />}
                {item.note && (
                  <span
                    className={`text-xs ${
                      STOPPED.includes(item.stage)
                        ? "text-destructive"
                        : "text-muted-foreground"
                    }`}
                  >
                    {item.note}
                  </span>
                )}
                {item.retryUrl && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="self-start"
                    onClick={() => void read(item.id, item.retryUrl!).then(() => router.refresh())}
                  >
                    Try again
                  </Button>
                )}
              </span>
              <span className="flex items-center gap-3">
                <span className="text-muted-foreground text-xs">
                  <span aria-live="polite">{STAGE_TEXT[item.stage]}</span>
                  {(item.stage === "uploading" || item.stage === "extracting") && item.startedAt && (
                    // Out of the live region, or a reader would announce every tick.
                    <span aria-hidden>
                      {" · "}
                      <Elapsed key={item.startedAt} since={item.startedAt} />
                    </span>
                  )}
                </span>
                {item.stage === "ready" && item.drafts?.length === 1 && (
                  <Button asChild size="sm">
                    <a href={`/review/${item.drafts[0].id}`}>Review</a>
                  </Button>
                )}
              </span>
              {item.stage === "ready" && item.drafts && item.drafts.length > 1 && (
                <ol className="border-border w-full space-y-2 border-l pl-4">
                  {item.drafts.map((draft, i) => (
                    <li key={draft.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <span className="flex flex-col">
                        <span className="text-sm">
                          Invoice {i + 1}
                          <span className="text-muted-foreground"> · {pagesOf(draft)}</span>
                        </span>
                        <span className="text-muted-foreground text-xs">{draft.summary}</span>
                      </span>
                      <Button asChild size="sm" variant={i === 0 ? "default" : "outline"}>
                        <a href={`/review/${draft.id}`}>Review</a>
                      </Button>
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
