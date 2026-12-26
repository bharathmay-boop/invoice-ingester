"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { parseExtraction } from "@/lib/extract/schema.ts";
import { DEFAULT_TOLERANCE_RUPEES } from "@/lib/extract/validate.ts";
import { getSetting } from "@/lib/settings/store.ts";
import { getThresholds } from "@/lib/items/match.ts";
import { isUuid } from "@/lib/invoices/filter.ts";
import { updateInvoice } from "@/lib/invoices/update.ts";
import type { SaveResult } from "../../../review/[id]/actions.ts";

export async function saveInvoiceEdit(_previous: SaveResult, form: FormData): Promise<SaveResult> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) {
    return { ok: false, message: "Sign in again to save this." };
  }
  const id = String(form.get("invoiceId"));
  if (!isUuid(id)) return { ok: false, message: "Nothing to save." };
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get("invoice")));
  } catch {
    return { ok: false, message: "Could not read the edited invoice. Reload and try again." };
  }
  const parsed = parseExtraction(raw);
  if (!parsed.ok) return { ok: false, message: parsed.error };

  const tolerance = (await getSetting<number>("rounding_tolerance")) ?? DEFAULT_TOLERANCE_RUPEES;
  const result = await updateInvoice(id, parsed.data, tolerance, await getThresholds());
  if (!result.ok) return result;
  for (const path of ["/invoices", "/vendors", "/items", "/findings"]) revalidatePath(path, "layout");
  redirect(`/invoices/${id}?saved=${id}`);
}
