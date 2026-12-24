"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { del } from "@vercel/blob";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { callWorker } from "@/lib/contracts/cron.ts";
import { reclaimStale, removeFailed, requeue, waitingCount } from "@/lib/contracts/queue.ts";
import { isUuid } from "@/lib/invoices/filter.ts";
import { reopenContract } from "@/lib/contracts/reopen.ts";

export type StateResult = { message: string } | null;

export async function contractStateAction(_previous: StateResult, form: FormData): Promise<StateResult> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) return { message: "Sign in again first." };
  const id = String(form.get("contractId"));
  if (!isUuid(id)) return { message: "Nothing to change." };
  const intent = form.get("intent");

  if (intent === "remove") {
    const file = await removeFailed(id);
    if (file) await del(file).catch(() => console.error("contract_blob_delete_failed", file));
    revalidatePath("/contracts");
    redirect("/contracts");
  }
  if (intent === "retry") await requeue(id);
  else await reclaimStale();

  if ((await waitingCount()) > 0) {
    if (!process.env.CRON_SECRET) return { message: "CRON_SECRET is not set, so the reader cannot be started." };
    // Production uses its own address from the environment; the fallback is
    // only for a local run, and never taken from the request.
    callWorker(`http://localhost:${process.env.PORT ?? 3000}`);
  }
  revalidatePath("/contracts", "layout");
  return { message: intent === "retry" ? "Back in the queue." : "The reader has been asked to carry on." };
}

export async function reopenContractAction(form: FormData): Promise<void> {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) return;
  const id = String(form.get("contractId"));
  if (!isUuid(id) || !(await reopenContract(id))) return;
  for (const path of ["/contracts", "/findings", "/invoices"]) revalidatePath(path, "layout");
}
