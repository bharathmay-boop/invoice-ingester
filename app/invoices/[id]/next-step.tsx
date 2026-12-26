"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTIONS, type Intent, type InvoiceState } from "@/lib/invoices/next-step.ts";
import { invoiceAction, type ActionResult } from "./actions.ts";

/** `ask` present means the button opens a dialog before anything happens. */
const COPY: Record<
  Intent,
  { button: string; ask?: { title: string; body: string; input?: { label: string; type: string } } }
> = {
  accept: {
    button: "Accept as printed",
    ask: {
      title: "Accept the figures as printed?",
      body: "The invoice will count in your spend at its printed total, although its own figures do not add up.",
    },
  },
  pay: {
    button: "Mark as paid",
    ask: {
      title: "Mark as paid",
      body: "This records a payment you have already made. No money moves.",
      input: { label: "Paid on", type: "date" },
    },
  },
  unpay: { button: "Undo paid" },
  hold: {
    button: "Put on hold",
    ask: {
      title: "Put this invoice on hold?",
      body: "It cannot be marked as paid until you release it.",
      input: { label: "Why", type: "text" },
    },
  },
  release: { button: "Release hold" },
  void: {
    button: "Void",
    ask: {
      title: "Void this invoice?",
      body: "It stays on record and stops counting in spend, price history and findings. You can restore it.",
    },
  },
  restore: { button: "Restore" },
};

export function NextStep({
  invoiceId,
  state,
  sentence,
  reviewLine,
  today,
}: {
  invoiceId: string;
  state: InvoiceState;
  sentence: string;
  /** The first line holding the invoice, when a contract finding does. */
  reviewLine: string | null;
  today: string;
}) {
  const [asking, setAsking] = useState<Intent | null>(null);
  const [result, act, busy] = useActionState<ActionResult, FormData>(async (previous, form) => {
    const next = await invoiceAction(previous, form);
    if (next?.ok) setAsking(null);
    return next;
  }, null);

  const ask = asking ? COPY[asking].ask : undefined;
  const error = result && !result.ok ? result.message : null;

  return (
    <section aria-label="Next step" className="border-border mt-6 rounded-lg border p-4">
      <p className="text-sm">{sentence}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {reviewLine && (
          <Button asChild size="sm">
            <Link href={`/findings/${reviewLine}`}>Review the difference</Link>
          </Button>
        )}
        {/* Figures that disagree are fixed first; accepting them is the second choice. */}
        {state === "disagrees" && (
          <Button asChild size="sm">
            <Link href={`/invoices/${invoiceId}/edit`}>Fix figures</Link>
          </Button>
        )}
        {ACTIONS[state].map((intent, i) => {
          const variant = i === 0 && !reviewLine && state !== "disagrees" ? "default" : "outline";
          return COPY[intent].ask ? (
            <Button key={intent} type="button" size="sm" variant={variant} onClick={() => setAsking(intent)}>
              {COPY[intent].button}
            </Button>
          ) : (
            <form key={intent} action={act}>
              <input type="hidden" name="invoiceId" value={invoiceId} />
              <input type="hidden" name="intent" value={intent} />
              <Button type="submit" size="sm" variant={variant} disabled={busy}>
                {COPY[intent].button}
              </Button>
            </form>
          );
        })}
        {(state === "ready" || state === "held" || state === "finding") && (
          <Button asChild size="sm" variant="ghost">
            <Link href={`/invoices/${invoiceId}/edit`}>Edit</Link>
          </Button>
        )}
        <Button asChild size="sm" variant="ghost">
          <a href={`/api/invoices/csv?id=${invoiceId}`}>Download CSV</a>
        </Button>
      </div>
      {error && !asking && (
        <p role="alert" className="text-destructive mt-2 text-sm">
          {error}
        </p>
      )}

      <Dialog open={ask !== undefined} onOpenChange={(open) => !open && setAsking(null)}>
        {asking && ask && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{ask.title}</DialogTitle>
              <DialogDescription>{ask.body}</DialogDescription>
            </DialogHeader>
            <form action={act} className="space-y-4">
              <input type="hidden" name="invoiceId" value={invoiceId} />
              <input type="hidden" name="intent" value={asking} />
              {ask.input && (
                <div className="space-y-1.5">
                  <Label htmlFor="step-value">{ask.input.label}</Label>
                  <Input
                    id="step-value"
                    name="value"
                    type={ask.input.type}
                    defaultValue={ask.input.type === "date" ? today : ""}
                    maxLength={200}
                    required
                  />
                </div>
              )}
              {error && (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setAsking(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? "Saving…" : COPY[asking].button}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
