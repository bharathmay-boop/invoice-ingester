"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { setAccepted } from "@/lib/contracts/accept.ts";
import { isUuid } from "@/lib/invoices/filter.ts";

export async function acceptFinding(form: FormData): Promise<void> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) return;
  const lineId = String(form.get("lineId"));
  if (!isUuid(lineId)) return;
  await setAccepted(lineId, form.get("accept") === "yes");
  // A change that did not apply shows as the page reloading with what is true.
  revalidatePath("/findings", "layout");
  revalidatePath("/invoices", "layout");
}
