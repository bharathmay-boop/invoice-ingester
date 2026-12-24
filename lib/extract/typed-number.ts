/** What a half typed figure is worth: nothing yet for "-" or "", not zero. */
export function typedNumber(text: string): number | undefined {
  // A pasted figure keeps its thousands separators.
  const n = Number(text.replace(/,/g, ""));
  return text.trim() === "" || !Number.isFinite(n) ? undefined : n;
}
