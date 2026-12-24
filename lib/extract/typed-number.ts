/** What a half typed figure is worth: nothing yet for "-" or "", not zero. */
export function typedNumber(text: string): number | undefined {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) ? undefined : n;
}
