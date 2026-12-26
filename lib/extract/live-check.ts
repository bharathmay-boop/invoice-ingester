// What the review screen says while someone is still typing. It runs the same
// check the save runs, with the same tolerance, so the button cannot promise
// one thing and the save do another (#309).
import type { ExtractedInvoice, TaxIdKind } from "./schema.ts";
import { describeDiscrepancy, isValidityWarning, validateArithmetic } from "./validate.ts";

export function liveCheck(invoice: ExtractedInvoice, tolerance: number) {
  let result;
  try {
    result = validateArithmetic(invoice, tolerance);
  } catch {
    // A figure too large to add up, part way through being typed.
    return { confirmed: false, problems: ["One of the figures is too large."], warnings: [], offChecks: [] };
  }
  const sums = result.discrepancies.filter((d) => !isValidityWarning(d));
  return {
    confirmed: result.status === "confirmed",
    problems: sums.map((d) => describeDiscrepancy(d, invoice.currency)),
    warnings: result.discrepancies.filter(isValidityWarning).map((d) => describeDiscrepancy(d, invoice.currency)),
    offChecks: sums.map((d) => d.check),
  };
}

/**
 * The number and its kind go together: the schema refuses a kind with no
 * number, and drops a number whose kind nobody said.
 */
export function withTaxId(invoice: ExtractedInvoice, value: string): ExtractedInvoice {
  const taxId = value ? value.toUpperCase() : null;
  const kind: TaxIdKind | null = taxId ? (invoice.tax_id_kind ?? "gstin") : null;
  return { ...invoice, tax_id: taxId, tax_id_kind: kind };
}
