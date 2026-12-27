import { QUOTE_LIMITS } from "@/lib/quote-engine";

/**
 * The area field of a quote line sold by m² (B-50). Quantities are whole numbers everywhere
 * (`quote_items.qty`), so part of a square metre counts as a whole one: "12,5" is 13 m².
 * `empty`: nothing to price yet; `invalid`: not a number; `tooLarge`: above the quote's limit.
 */
export function parseArea(text: string): number | "empty" | "invalid" | "tooLarge" {
  const clean = text.trim();
  if (clean === "") return "empty";
  // At most two decimals, so a thousands separator ("1.200") is refused, not read as 1,2.
  if (!/^\d+(?:[.,]\d{0,2})?$/.test(clean)) return "invalid";
  const area = Math.ceil(Number(clean.replace(",", ".")));
  if (area > QUOTE_LIMITS.maxQty) return "tooLarge";
  return area === 0 ? "empty" : area;
}
