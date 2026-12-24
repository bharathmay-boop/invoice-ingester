// Thousands separators in either grouping, 1,000,000 or 10,00,000: the last
// group is always three digits, so "1,50" is not mistaken for 150.
const GROUPED = /^-?\d{1,3}((,\d{2,3})*,\d{3})?(\.\d*)?$/;

/** What a half typed figure is worth: nothing yet for "-" or "", not zero. */
export function typedNumber(text: string): number | undefined {
  const plain = GROUPED.test(text.trim()) ? text.replace(/,/g, "") : text;
  const n = Number(plain);
  return plain.trim() === "" || !Number.isFinite(n) ? undefined : n;
}
