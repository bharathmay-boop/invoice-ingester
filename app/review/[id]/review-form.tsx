"use client";

import { useActionState, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { liveCheck, withTaxId } from "@/lib/extract/live-check.ts";
import { typedNumber } from "@/lib/extract/typed-number.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { money } from "@/lib/format.ts";
import type { ExtractedInvoice, ExtractedTax } from "@/lib/extract/schema.ts";
import { confirmDraft, discardDraft, type SaveResult } from "./actions.ts";
import { saveInvoiceEdit } from "../../invoices/[id]/edit/actions.ts";
import { intentOf } from "@/lib/review-keys.ts";

type Props = {
  /** A draft being reviewed, or else `editingId`, a saved invoice being corrected. */
  draftId?: string;
  editingId?: string;
  initial: ExtractedInvoice;
  /** The rounding slack from settings, the same one the save uses. */
  tolerance: number;
  /** What the figures cannot say: a printed copy, or one already saved. */
  notes: string[];
  /** The next draft from the same file, for moving through a batch. */
  nextHref: string | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function ReviewForm({ draftId, editingId, initial, tolerance, notes, nextHref }: Props) {
  const [invoice, setInvoice] = useState<ExtractedInvoice>(initial);
  const [saved, save, saving] = useActionState<SaveResult, FormData>(
    editingId ? saveInvoiceEdit : confirmDraft,
    null,
  );
  const [, discard, discarding] = useActionState<SaveResult, FormData>(discardDraft, null);
  // Put aside while "tax area was readable" is off, so unticking it by mistake
  // does not throw the lines away.
  const [hiddenTaxes, setHiddenTaxes] = useState<ExtractedTax[]>([]);
  const router = useRouter();
  const saveForm = useRef<HTMLFormElement>(null);

  function field<K extends keyof ExtractedInvoice>(key: K, value: ExtractedInvoice[K]) {
    setInvoice((current) => ({ ...current, [key]: value }));
  }

  function line(index: number, patch: Partial<ExtractedInvoice["line_items"][number]>) {
    setInvoice((current) => ({
      ...current,
      line_items: current.line_items.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line,
      ),
    }));
  }

  function tax(index: number, patch: Partial<ExtractedTax>) {
    setInvoice((current) => ({
      ...current,
      taxes: current.taxes.map((entry, taxIndex) =>
        taxIndex === index ? { ...entry, ...patch } : entry,
      ),
    }));
  }

  function adjustment(index: number, patch: Partial<ExtractedInvoice["adjustments"][number]>) {
    field(
      "adjustments",
      invoice.adjustments.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    );
  }

  // Recomputed as you type, so a correction shows its effect immediately
  // instead of only when you try to save.
  const lineTotal = round2(invoice.line_items.reduce((sum, line) => sum + (line.amount || 0), 0));
  const chargedTax = invoice.taxes
    .filter((entry) => !entry.included)
    .reduce((sum, entry) => sum + entry.amount, 0);
  const adjusted = invoice.adjustments.reduce((sum, entry) => sum + entry.amount, 0);
  const withTaxes = round2(invoice.subtotal + chargedTax + adjusted);
  const { confirmed: addsUp, problems, warnings: live, offChecks } = liveCheck(invoice, tolerance);
  const warnings = [...notes, ...live];
  const subtotalOff = offChecks.includes("line_items_sum");
  const totalOff = offChecks.includes("tax_total");
  // Leaving for the next draft drops what was typed, so the shortcut is only
  // offered while nothing has been.
  const untouched = invoice === initial;

  /**
   * Reviewing twenty invoices by mouse is slow in a way one invoice never
   * shows. Enter saves when the figures add up, since that is the answer for
   * most of them; when they do not, Enter does nothing, because saving a
   * flagged invoice should be a deliberate act rather than a reflex.
   */
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const intent = intentOf(
      {
        key: event.key,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        tagName: (event.target as HTMLElement).tagName,
        isComposing: event.nativeEvent.isComposing,
      },
      { addsUp, saving, hasNext: nextHref !== null && untouched },
    );

    if (intent === "save") {
      event.preventDefault();
      saveForm.current?.requestSubmit();
    } else if (intent === "next" && nextHref) {
      event.preventDefault();
      router.push(nextHref);
    }
  }

  return (
    // Listening on the container rather than on each field: the shortcut
    // belongs to the screen, and every input inside it bubbles here.
    <div className="space-y-6" onKeyDown={onKeyDown}>
      {warnings.length > 0 && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Check this before saving</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-5">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
            <p>
              Check the original. If this should not be saved, discard it. If
              it should, correct the invoice number or total below.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {problems.length > 0 && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>These figures do not add up</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-5">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
            <p>
              Correct them against the original, or save anyway and it is kept
              flagged for checking.
            </p>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {/* Focus starts on the first field, so a keyboard review begins by
            reading rather than by hunting for a way in. */}
        <Text
          label="Vendor"
          value={invoice.vendor_name}
          onChange={(value) => field("vendor_name", value)}
          autoFocus
        />
        <Text
          label="Vendor tax number"
          value={invoice.tax_id ?? ""}
          mono
          onChange={(value) => setInvoice((current) => withTaxId(current, value))}
        />
        {invoice.tax_id && (
          <div className="space-y-1.5">
            <Label htmlFor="tax-kind" className="text-xs">Kind of tax number</Label>
            <select
              id="tax-kind"
              className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              value={invoice.tax_id_kind ?? "gstin"}
              onChange={(event) =>
                field("tax_id_kind", event.target.value as ExtractedInvoice["tax_id_kind"])
              }
            >
              <option value="gstin">GSTIN</option>
              <option value="vat">VAT</option>
              <option value="ein">EIN</option>
            </select>
          </div>
        )}
        <Text
          label="Invoice number"
          value={invoice.invoice_number}
          mono
          onChange={(value) => field("invoice_number", value)}
        />
        <Text
          label="Date"
          type="date"
          value={invoice.invoice_date}
          onChange={(value) => field("invoice_date", value)}
        />
        <div className="space-y-1.5">
          <Label htmlFor="currency" className="text-xs">Currency</Label>
          <select
            id="currency"
            className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
            value={invoice.currency}
            onChange={(event) =>
              field("currency", event.target.value as ExtractedInvoice["currency"])
            }
          >
            <option value="INR">INR, Indian rupees</option>
            <option value="USD">USD, US dollars</option>
            <option value="EUR">EUR, euros</option>
          </select>
        </div>
      </div>

      <Separator />

      <div>
        <h2 className="text-sm font-medium">Line items</h2>
        <div className="mt-3 space-y-3">
          {invoice.line_items.map((item, index) => (
            <div key={index} className="border-border grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
              <div className="sm:col-span-4">
                <Text
                  label="Description"
                  value={item.description}
                  onChange={(value) => line(index, { description: value })}
                />
              </div>
              <div className="sm:col-span-1">
                <Text
                  label="Unit"
                  value={item.unit ?? ""}
                  onChange={(value) => line(index, { unit: value || null })}
                />
              </div>
              <div className="sm:col-span-2">
                <NumberField
                  label="Qty"
                  value={item.quantity}
                  onChange={(value) => line(index, { quantity: value ?? 0 })}
                />
              </div>
              <div className="sm:col-span-2">
                <NumberField
                  label="Unit price"
                  value={item.unit_price}
                  onChange={(value) => line(index, { unit_price: value ?? 0 })}
                />
              </div>
              <div className="sm:col-span-3">
                <NumberField
                  label="Amount"
                  value={item.amount}
                  onChange={(value) => line(index, { amount: value ?? 0 })}
                />
              </div>
              {invoice.line_items.length > 1 && (
                <button
                  type="button"
                  className="text-muted-foreground justify-self-start text-xs underline underline-offset-4 sm:col-span-12"
                  onClick={() => field("line_items", invoice.line_items.filter((_, i) => i !== index))}
                >
                  Remove line
                </button>
              )}
            </div>
          ))}
        </div>
        <p className={`mt-2 text-xs ${subtotalOff ? "text-destructive" : "text-muted-foreground"}`}>
          Line items add up to {money(lineTotal, invoice.currency)}.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() =>
            field("line_items", [
              ...invoice.line_items,
              { description: "", item_code: null, quantity: 1, unit: null, unit_price: 0, amount: 0 },
            ])
          }
        >
          Add line
        </Button>
      </div>

      <Separator />

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium">Taxes</h2>
          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={invoice.taxes_read}
              onChange={(event) => {
                const readable = event.target.checked;
                if (!readable) setHiddenTaxes(invoice.taxes);
                setInvoice((current) => ({
                  ...current,
                  taxes_read: readable,
                  taxes: readable ? hiddenTaxes : [],
                }));
              }}
            />
            Tax area was readable
          </label>
        </div>
        {!invoice.taxes_read && (
          <p className="text-muted-foreground text-xs">
            The tax area could not be read. No tax line has been inferred.
          </p>
        )}
        {invoice.taxes_read && (
          <>
            {invoice.taxes.map((entry, index) => (
              <div key={index} className="border-border grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <Text
                    label="Tax label"
                    value={entry.label}
                    onChange={(value) => tax(index, { label: value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <NumberField
                    label="Rate"
                    value={entry.rate ?? undefined}
                    onChange={(value) => tax(index, { rate: value ?? null })}
                  />
                </div>
                <div className="sm:col-span-3">
                  <NumberField
                    label="Tax amount"
                    value={entry.amount}
                    onChange={(value) => tax(index, { amount: value ?? 0 })}
                  />
                </div>
                <label className="text-muted-foreground flex items-center gap-2 self-center text-xs sm:col-span-3">
                  <input
                    type="checkbox"
                    checked={entry.included}
                    onChange={(event) => tax(index, { included: event.target.checked })}
                  />
                  Included in prices
                </label>
                <button
                  type="button"
                  className="text-muted-foreground justify-self-start text-xs underline underline-offset-4 sm:col-span-12"
                  onClick={() => field("taxes", invoice.taxes.filter((_, i) => i !== index))}
                >
                  Remove tax line
                </button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                field("taxes", [
                  ...invoice.taxes,
                  { label: "Tax", rate: null, amount: 0, included: false },
                ])
              }
            >
              Add tax line
            </Button>
          </>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-sm font-medium">Discounts and other charges</h2>
        {invoice.adjustments.map((entry, index) => (
          <div key={index} className="border-border grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
            <div className="sm:col-span-8">
              <Text label="Charge" value={entry.label} onChange={(value) => adjustment(index, { label: value })} />
            </div>
            <div className="sm:col-span-4">
              <NumberField
                label="Charge amount"
                signed
                value={entry.amount}
                onChange={(value) => adjustment(index, { amount: value ?? 0 })}
              />
            </div>
            <button
              type="button"
              className="text-muted-foreground justify-self-start text-xs underline underline-offset-4 sm:col-span-12"
              onClick={() => field("adjustments", invoice.adjustments.filter((_, i) => i !== index))}
            >
              Remove charge
            </button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => field("adjustments", [...invoice.adjustments, { label: "Discount", amount: 0 }])}
        >
          Add discount or charge
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <NumberField
          label="Subtotal"
          value={invoice.subtotal}
          onChange={(value) => field("subtotal", value ?? 0)}
          invalid={subtotalOff}
        />
        <NumberField
          label="Total"
          value={invoice.total}
          onChange={(value) => field("total", value ?? 0)}
          invalid={totalOff}
        />
        <div className="self-end">
          <p className={`text-xs ${totalOff ? "text-destructive" : "text-muted-foreground"}`}>
            Subtotal, taxes and charges come to {money(withTaxes, invoice.currency)}.
          </p>
        </div>
      </div>

      {saved && !saved.ok && (
        <p role="alert" className="text-destructive text-sm">
          {saved.message}{" "}
          {saved.duplicateId && (
            <Link href={`/invoices/${saved.duplicateId}`} className="underline">
              See the one already stored
            </Link>
          )}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <form action={save} ref={saveForm}>
          <input type="hidden" name={editingId ? "invoiceId" : "draftId"} value={editingId ?? draftId} />
          <input type="hidden" name="invoice" value={JSON.stringify(invoice)} />
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : !addsUp ? "Save and flag for checking" : editingId ? "Save changes" : "Confirm and save"}
          </Button>
        </form>
        {draftId && (
        <Dialog>
          <DialogTrigger asChild>
            <Button type="button" variant="ghost" disabled={saving}>
              Discard
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Discard this draft?</DialogTitle>
              <DialogDescription>
                What was read is thrown away, and so is the file if no other invoice came from it.
                Reading it again costs again.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Keep it
                </Button>
              </DialogClose>
              <form action={discard}>
                <input type="hidden" name="draftId" value={draftId} />
                <Button type="submit" disabled={discarding}>
                  {discarding ? "Discarding…" : "Discard"}
                </Button>
              </form>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        )}
      </div>

      <p className="text-muted-foreground text-xs">
        {addsUp ? "Enter saves." : "Enter is off while the figures disagree."}
        {nextHref && " Alt and right arrow opens the next invoice from this file."}
      </p>
    </div>
  );
}

function Text({
  label,
  value,
  onChange,
  type = "text",
  mono = false,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  mono?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        autoFocus={autoFocus}
        className={mono ? "font-mono" : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  invalid = false,
  signed = false,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  invalid?: boolean;
  /** May be negative. A number box reports "" for a lone minus, so this is a text box. */
  signed?: boolean;
}) {
  const id = useId();
  // What is in the box while it is being typed in.
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input
        id={id}
        type={signed ? "text" : "number"}
        step="0.01"
        inputMode="decimal"
        value={text ?? value ?? ""}
        aria-invalid={invalid || undefined}
        className="tabular-nums"
        onChange={(event) => {
          if (signed) setText(event.target.value);
          onChange(typedNumber(event.target.value));
        }}
        onBlur={() => setText(null)}
      />
    </div>
  );
}
