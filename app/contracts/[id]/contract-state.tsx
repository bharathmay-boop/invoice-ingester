"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { contractStateAction, type StateResult } from "./state-actions.ts";

/** A contract that is waiting, being read, or could not be read. */
export function ContractState({
  contractId,
  status,
  failure,
}: {
  contractId: string;
  status: string;
  failure: string | null;
}) {
  const [result, act, busy] = useActionState<StateResult, FormData>(contractStateAction, null);
  const failed = status === "could_not_read";

  const fields = (intent: string) => (
    <>
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="intent" value={intent} />
    </>
  );

  return (
    <section aria-label="Next step" className="border-border rounded-lg border p-4">
      <p className="text-sm">
        {failed
          ? `This could not be read. ${failure ?? ""}`
          : status === "reading"
            ? "Being read now. A long contract takes a few minutes; you can leave and come back."
            : "Waiting to be read. You can leave and come back."}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <form action={act}>
          {fields(failed ? "retry" : "resume")}
          <Button type="submit" size="sm" variant={failed ? "default" : "outline"} disabled={busy}>
            {failed ? "Try again" : "Resume reading"}
          </Button>
        </form>
        {failed && (
          <Dialog>
            <DialogTrigger asChild>
              <Button type="button" size="sm" variant="outline">
                Remove
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Remove this contract?</DialogTitle>
                <DialogDescription>The stored file is deleted with it.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="ghost">
                    Keep it
                  </Button>
                </DialogClose>
                <form action={act}>
                  {fields("remove")}
                  <Button type="submit" disabled={busy}>
                    Remove
                  </Button>
                </form>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
        <Link href="/contracts" className="px-2 text-sm underline underline-offset-4">
          All contracts
        </Link>
      </div>
      {result && (
        <p role="status" className="text-muted-foreground mt-2 text-sm">
          {result.message}
        </p>
      )}
    </section>
  );
}
