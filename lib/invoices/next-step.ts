/**
 * Where a saved invoice stands and what to do about it: one sentence and one
 * main action. The list and the invoice page both ask here, so they cannot
 * disagree (#313). No imports from the server, so either side can use it.
 */
export type StateInput = {
  status: string;
  paid_on: string | Date | null;
  hold_reason: string | null;
  /** Lines carrying a contract finding that holds the invoice. */
  blocking: number;
};

export type InvoiceState = "void" | "disagrees" | "paid" | "held" | "finding" | "ready";

export const STATE: Record<InvoiceState, { label: string; tone: "neutral" | "warning" | "good" }> = {
  void: { label: "Void", tone: "neutral" },
  disagrees: { label: "Figures disagree", tone: "warning" },
  paid: { label: "Paid", tone: "good" },
  held: { label: "On hold", tone: "warning" },
  finding: { label: "On hold", tone: "warning" },
  ready: { label: "Ready to pay", tone: "good" },
};

/** First match wins. A finding that arrives after payment never un-pays. */
export function stateOf(invoice: StateInput): InvoiceState {
  if (invoice.status === "void") return "void";
  if (invoice.status !== "confirmed") return "disagrees";
  if (invoice.paid_on) return "paid";
  if (invoice.hold_reason) return "held";
  return invoice.blocking > 0 ? "finding" : "ready";
}

export type Intent = "accept" | "pay" | "unpay" | "hold" | "release" | "void" | "restore";

/**
 * The buttons for each state, the main one first. "Review the difference" is a
 * link to the finding, so it is not an intent. Never more than three here.
 */
export const ACTIONS: Record<InvoiceState, Intent[]> = {
  void: ["restore"],
  disagrees: ["accept", "void"],
  paid: ["unpay", "void"],
  held: ["release", "void"],
  finding: ["void"],
  ready: ["pay", "hold", "void"],
};
