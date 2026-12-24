"use client";

import { startTransition, useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { originalSrc } from "@/lib/original.ts";
import { money } from "@/lib/format.ts";
import { defaultVendorId } from "@/lib/vendors/normalize.ts";
import { amendRate, confirmContract, type ReviewOutcome } from "./review-actions.ts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { EscalationMismatch } from "@/lib/contracts/escalation.ts";

type Rate = {
  id: string;
  printed_name: string;
  unit: string | null;
  rate: number;
  currency: "INR" | "USD" | "EUR";
  effective_from: string | null;
  effective_to: string | null;
  source_page: number | null;
  source_quote: string | null;
  item_id: string | null;
  item_name: string | null;
  new_item_name: string | null;
};

type NearMiss = { itemId: string; name: string; score: number };

type Props = {
  contractId: string;
  blobUrl: string;
  pageNote: "scan" | "unmatched" | null;
  vendors: { id: string; name: string; tax_id: string | null }[];
  chosenVendorId: string | null;
  suggested: { name: string; address: string | null; taxId: string | null; taxIdKind: string | null };
  period: { from: string | null; to: string | null };
  rates: Rate[];
  items: { id: string; name: string }[];
  /** Catalogue items an unmatched rate might already be, by rate id. */
  near: Record<string, NearMiss[]>;
  /** Rates the stated escalation rule does not produce (#153). */
  escalation: EscalationMismatch[];
};

/**
 * Submits without `action=`, which would make React reset every field once the
 * action returns, a refusal included, and put the supplier back to the guess
 * (#308).
 */
function keepValues(send: (data: FormData) => void) {
  return (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => send(data));
  };
}

/**
 * The contract on the left, what was read out of it on the right.
 *
 * This reverses the decision made for invoices, which was no per-field
 * highlighting. On a one page invoice you can just look. On two hundred pages
 * finding the clause is the entire problem, so clicking a rate moves the
 * document to the page its quote was actually found on.
 *
 * Found, not claimed. A page a model names is a guess; the page a string
 * search located the quote on is a fact, and a jump that lands nowhere costs
 * more trust than no jump at all.
 */
export function ContractReview({
  contractId,
  blobUrl,
  pageNote,
  vendors,
  chosenVendorId,
  suggested,
  period,
  rates,
  items,
  near,
  escalation,
}: Props) {
  const [page, setPage] = useState<number | null>(null);
  const [confirmed, confirm, confirming] = useActionState<ReviewOutcome, FormData>(
    confirmContract,
    null,
  );

  // Only these need a decision. The rates themselves are shown as a table to
  // scan rather than forty things to click Accept on: a rate that is out by a
  // factor of ten looks wrong sitting next to its neighbours, and forty modals
  // produce the appearance of review and none of the substance.
  const unmatched = rates.filter((rate) => !rate.item_id).length;
  const undated = rates.filter((rate) => !rate.effective_from).length;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
      <div className="lg:sticky lg:top-4 lg:self-start">
        <iframe
          key={page ?? "first"}
          src={`${originalSrc(blobUrl)}${page ? `#page=${page}` : ""}`}
          title="The contract"
          className="h-[70vh] w-full rounded-lg border border-black/10 dark:border-white/15"
        />
        {pageNote === "scan" && (
          <p className="text-muted-foreground mt-2 text-xs">
            This is a scan with no text in it, so nothing can be located on a
            page. The rates below have no page to jump to.
          </p>
        )}
        {pageNote === "unmatched" && (
          <p className="text-muted-foreground mt-2 text-xs">
            None of the quoted lines below were found word for word in the
            document&rsquo;s text, so the rates have no page to jump to. Check
            each one against the document.
          </p>
        )}
      </div>

      <div>
        <form id="confirm-form" onSubmit={keepValues(confirm)} className="flex flex-col gap-4">
          <input type="hidden" name="contractId" value={contractId} />

          <fieldset className="flex flex-col gap-3">
            <legend className="text-sm font-medium">Who is this with?</legend>
            <p className="text-muted-foreground text-sm">
              A contract attached to the wrong supplier flags invoices from
              someone who never signed it, and every rate still looks right, so
              nothing downstream would catch it.
            </p>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="vendorId" className="text-xs font-normal">
                Supplier
              </Label>
              <select
                id="vendorId"
                name="vendorId"
                defaultValue={chosenVendorId ?? defaultVendorId(vendors, suggested.name)}
                className="border-input bg-background h-9 rounded-md border px-3 text-sm"
              >
                {vendors.map((vendor) => (
                  <option key={vendor.id} value={vendor.id}>
                    {vendor.name}
                  {vendor.tax_id && ` (${vendor.tax_id})`}
                  </option>
                ))}
                <option value="new">
                  New supplier: {suggested.name}
                </option>
              </select>
            </div>

            <details className="text-sm">
              <summary className="cursor-pointer text-xs underline underline-offset-4">
                Details for a new supplier
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <Field name="vendorName" label="Name" defaultValue={suggested.name} />
                <Field
                  name="vendorAddress"
                  label="Address"
                  defaultValue={suggested.address ?? ""}
                />
                <Field name="taxId" label="Tax number" defaultValue={suggested.taxId ?? ""} />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="taxIdKind" className="text-xs font-normal">
                    Which kind
                  </Label>
                  <select
                    id="taxIdKind"
                    name="taxIdKind"
                    defaultValue={suggested.taxIdKind ?? ""}
                    className="border-input bg-background h-9 rounded-md border px-3 text-sm"
                  >
                    <option value="">None printed</option>
                    <option value="gstin">GSTIN</option>
                    <option value="vat">VAT number</option>
                    <option value="ein">EIN</option>
                  </select>
                </div>
              </div>
            </details>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="text-sm font-medium">What period does it cover?</legend>
            <p className="text-muted-foreground text-sm">
              Without a start date nothing can be checked against it, because
              every check asks what was in force on an invoice date.
            </p>
            <div className="flex gap-3">
              <Field
                name="effectiveFrom"
                label="From"
                type="date"
                defaultValue={period.from ?? ""}
              />
              <Field name="effectiveTo" label="Until" type="date" defaultValue={period.to ?? ""} />
            </div>
          </fieldset>

          <div className="border-border rounded-lg border p-4">
            <p className="text-sm">
              {rates.length} {rates.length === 1 ? "rate" : "rates"}
              {unmatched > 0 && `, ${unmatched} will become new items`}
              {undated > 0 && `, ${undated} with no date of their own`}.
            </p>
            {undated > 0 && (
              <p className="text-muted-foreground mt-1 text-xs">
                {undated === 1 ? "That rate takes" : "Those rates take"} the period
                above when you confirm, so check it is right. Without a start date
                nothing is saved.
              </p>
            )}
            <p className="text-muted-foreground mt-1 text-xs">
              A rate with no item becomes a new item when you confirm, so it is
              checked like any other. Nothing here counts until you confirm.
            </p>
            <Button type="submit" className="mt-3" disabled={confirming}>
              {confirming ? "Confirming…" : "Confirm this contract"}
            </Button>
            {confirmed && (
              <p role="alert" className="text-destructive mt-2 text-sm">
                {confirmed.message}
              </p>
            )}
          </div>
        </form>

        {escalation.length > 0 && (
          // Shown, not corrected: the contract may state a rule and a table
          // that disagree, and only the reviewer can say which one holds.
          <Alert className="mt-8">
            <AlertTitle>These rates do not follow the escalation the contract states</AlertTitle>
            <AlertDescription>
              <ul className="mt-1 space-y-1">
                {escalation.map((m) => (
                  <li key={`${m.printed_name}-${m.effective_from}`}>
                    {m.printed_name} from {m.effective_from}: read as {money(m.read, rates[0].currency)}, the rule gives{" "}
                    {money(m.expected, rates[0].currency)}.
                  </li>
                ))}
              </ul>
              {escalation[0].quote && (
                <blockquote className="mt-2 border-l-2 border-black/20 pl-3 text-xs dark:border-white/20">
                  {escalation[0].quote}
                </blockquote>
              )}
              <p className="mt-2 text-xs">Check both against the document. Nothing here has been changed.</p>
            </AlertDescription>
          </Alert>
        )}

        <section className="mt-8">
          <h2 className="text-sm font-medium">The rates as read</h2>
          <ul className="mt-3 divide-y divide-black/10 dark:divide-white/15">
            {rates.map((rate) => (
              <RateRow
                key={rate.id}
                contractId={contractId}
                rate={rate}
                items={items}
                near={near[rate.id] ?? []}
                onJump={() => rate.source_page && setPage(rate.source_page)}
              />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function RateRow({
  contractId,
  rate,
  items,
  near,
  onJump,
}: {
  contractId: string;
  rate: Rate;
  items: { id: string; name: string }[];
  near: NearMiss[];
  onJump: () => void;
}) {
  const [problem, amend, saving] = useActionState<ReviewOutcome, FormData>(amendRate, null);
  // An unmatched rate is a new item, not a dead end. The name it would get is
  // editable because a printed name is often longer than a catalogue name wants to be.
  const [choice, setChoice] = useState(rate.item_id ?? "new");
  const [newName, setNewName] = useState(rate.new_item_name ?? rate.printed_name);
  // An untouched unmatched row shows "New item" only because that is the
  // default, which is not a decision. It becomes one when the reviewer changes
  // something, says so with the button below, or had already saved a choice.
  const [decided, setDecided] = useState(rate.item_id !== null || rate.new_item_name !== null);
  const [price, setPrice] = useState(String(rate.rate));
  const [unit, setUnit] = useState(rate.unit ?? "");
  const pick = (value: string) => {
    setChoice(value);
    setDecided(true);
  };

  return (
    <li className="py-3">
      {/* What this row shows right now, sent with Confirm. Save is a separate
          button, and a rename or a clicked close match is only state in the
          browser until then, so Confirm cannot rely on what was stored. */}
      <input
        type="hidden"
        name="decision"
        form="confirm-form"
        value={JSON.stringify({ rateId: rate.id, choice, name: newName, explicit: decided, rate: price, unit })}
      />
      <form onSubmit={keepValues(amend)} className="flex flex-col gap-2">
        <input type="hidden" name="contractId" value={contractId} />
        <input type="hidden" name="rateId" value={rate.id} />

        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">{rate.printed_name}</span>
          {rate.source_page ? (
            <button
              type="button"
              onClick={onJump}
              className="text-xs underline underline-offset-4"
            >
              page {rate.source_page}
            </button>
          ) : (
            <span className="text-muted-foreground text-xs" title="The quote behind this rate could not be found in the document, so there is no page to jump to.">
              no page found
            </span>
          )}
        </div>

        {rate.source_quote && (
          <blockquote className="text-muted-foreground border-l-2 border-black/20 pl-3 text-xs dark:border-white/20">
            {rate.source_quote}
          </blockquote>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`rate-${rate.id}`} className="text-xs font-normal">
              Rate
            </Label>
            <Input
              id={`rate-${rate.id}`}
              name="rate"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              inputMode="decimal"
              className="w-28"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`unit-${rate.id}`} className="text-xs font-normal">
              Per
            </Label>
            <Input
              id={`unit-${rate.id}`}
              name="unit"
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
              className="w-24"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`item-${rate.id}`} className="text-xs font-normal">
              Is this
            </Label>
            <Select name="itemId" value={choice} onValueChange={pick}>
              <SelectTrigger id={`item-${rate.id}`} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="new">New item: {rate.printed_name}</SelectItem>
                {items.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" variant="outline" size="sm" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>

        {choice === "new" && near.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Might already be:</span>
            {near.map((miss) => (
              <Button
                key={miss.itemId}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => pick(miss.itemId)}
              >
                {miss.name} ({Math.round(miss.score * 100)}%)
              </Button>
            ))}
            <Button
              type="button"
              variant={decided ? "secondary" : "outline"}
              size="xs"
              onClick={() => setDecided(true)}
            >
              {decided ? "New item, confirmed" : "None of these: new item"}
            </Button>
          </div>
        )}

        {choice === "new" && (
          <div className="flex flex-col gap-1">
            <Label htmlFor={`new-${rate.id}`} className="text-xs font-normal">
              Name for the new item
            </Label>
            <Input
              id={`new-${rate.id}`}
              name="newItemName"
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                setDecided(true);
              }}
              className="w-full max-w-md"
            />
            <p className="text-muted-foreground text-xs">
              A new item called &ldquo;{newName.trim() || rate.printed_name}&rdquo; will be
              created when you confirm this contract, and this rate will be linked to it.
              {near.length > 0 && " Check the close matches above first, so the catalogue does not end up with two of the same thing."}
            </p>
          </div>
        )}

        <p className="text-muted-foreground text-xs">
          Currently {money(rate.rate, rate.currency)}
          {rate.unit && ` per ${rate.unit}`}
          {rate.item_name ? `, matched to ${rate.item_name}` : ", will become a new item when confirmed"}
        </p>

        {problem && (
          <p role="alert" className="text-destructive text-xs">
            {problem.message}
          </p>
        )}
      </form>
    </li>
  );
}

function Field({
  name,
  label,
  defaultValue,
  type = "text",
}: {
  name: string;
  label: string;
  defaultValue: string;
  type?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={name} className="text-xs font-normal">
        {label}
      </Label>
      <Input id={name} name={name} type={type} defaultValue={defaultValue} />
    </div>
  );
}
