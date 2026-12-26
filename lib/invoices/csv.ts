/**
 * Invoices as a spreadsheet: one row per line, the invoice's own figures
 * repeated on each. This is the honest form of "send it to the accounting
 * system" until something is actually connected (#316).
 */
import type { InvoiceDetail } from "./queries.ts";
import { STATE, stateOf } from "./next-step.ts";
import { HOLDS_INVOICE } from "../contracts/recompute.ts";

const HEADER = [
  "Invoice number", "Invoice date", "Supplier", "Currency", "Subtotal", "Total", "Status", "Paid on",
  "Line description", "Item", "Quantity", "Unit", "Unit price", "Line amount",
];

/**
 * Quoted when it has to be, and never left able to run as a formula: a supplier
 * can print "=HYPERLINK(...)" on an invoice and a spreadsheet would run it.
 */
export function cell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const day = (value: string | Date | null) =>
  value === null ? null : typeof value === "string" ? value.slice(0, 10) : value.toLocaleDateString("en-CA");

export function toCsv(invoices: InvoiceDetail[]): string {
  const rows = invoices.flatMap((invoice) => {
    const blocking = invoice.lines.filter(
      (line) => line.finding_open && (HOLDS_INVOICE as readonly string[]).includes(line.variance_tag ?? ""),
    ).length;
    const head = [
      invoice.invoice_number, day(invoice.invoice_date), invoice.vendor_name, invoice.currency,
      invoice.subtotal, invoice.total, STATE[stateOf({ ...invoice, blocking })].label, day(invoice.paid_on),
    ];
    const lines = invoice.lines.length ? invoice.lines : [null];
    return lines.map((line) => [
      ...head,
      ...(line
        ? [line.raw_description, line.item_name, line.quantity, line.unit, line.unit_price, line.amount]
        : [null, null, null, null, null, null]),
    ]);
  });
  // The byte order mark is what makes Excel read a rupee sign or a name in
  // another script correctly.
  return "\uFEFF" + [HEADER, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
