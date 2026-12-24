import { isDeepStrictEqual } from "node:util";
import { parseExtraction } from "../extract/schema.ts";
import { upgradeStoredInvoice } from "../extract/stored.ts";

/**
 * Whether what is being saved is still the seeded draft, word for word. A
 * seeded draft someone typed real details into is a real record, and keeping
 * its demo flag would leave it on the public demo (#311).
 */
export function stillSeeded(draft: { is_demo: boolean; extracted: unknown }, saving: unknown): boolean {
  if (!draft.is_demo) return false;
  const seeded = parseExtraction(upgradeStoredInvoice(draft.extracted as never));
  return seeded.ok && isDeepStrictEqual(seeded.data, saving);
}
