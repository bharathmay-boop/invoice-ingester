"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { changeLineItem } from "@/lib/items/suggestions.ts";
import { isUuid } from "@/lib/invoices/filter.ts";

export async function changeLineItemAction(form: FormData): Promise<void> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) return;
  const lineId = String(form.get("lineId"));
  const itemId = String(form.get("itemId"));
  if (!isUuid(lineId) || (itemId !== "new" && !isUuid(itemId))) return;
  if (!(await changeLineItem(lineId, itemId))) return;
  for (const path of ["/invoices", "/items", "/vendors", "/findings", "/suggestions"]) revalidatePath(path, "layout");
}
