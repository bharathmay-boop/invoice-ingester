"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { isUuid, realDate } from "@/lib/invoices/filter.ts";
import { changeInvoice } from "@/lib/invoices/lifecycle.ts";
import { ACTIONS, type Intent } from "@/lib/invoices/next-step.ts";

export type ActionResult = { ok: boolean; message?: string } | null;

const INTENTS = new Set<string>(Object.values(ACTIONS).flat());

export async function invoiceAction(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) {
    return { ok: false, message: "Sign in again to change this invoice." };
  }
  const id = String(form.get("invoiceId"));
  const intent = String(form.get("intent"));
  if (!isUuid(id) || !INTENTS.has(intent)) return { ok: false, message: "Nothing to change." };

  const value = String(form.get("value") ?? "").trim();
  if (intent === "pay" && !realDate(value)) return { ok: false, message: "Enter the date it was paid." };
  if (intent === "hold" && (!value || value.length > 200)) {
    return { ok: false, message: "Say why, in up to 200 characters." };
  }

  if (!(await changeInvoice(id, intent as Intent, value))) {
    return { ok: false, message: "That is no longer possible. Reload to see where this invoice stands." };
  }
  revalidatePath("/invoices", "layout");
  revalidatePath("/vendors", "layout");
  revalidatePath("/items", "layout");
  revalidatePath("/findings", "layout");
  return { ok: true };
}
