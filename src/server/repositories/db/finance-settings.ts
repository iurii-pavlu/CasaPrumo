/**
 * The Finance settings keys and their shapes (B-06c). Kept free of page and
 * i18n imports so the seed script (plain Node) can use them.
 */
import { z } from "zod";

/** The opening cash: the balance in cents on a given São Paulo day. */
export const OPENING_CASH_KEY = "finance.opening_cash";

export const openingCashValue = z
  .object({
    cents: z.number().int().safe(),
    on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
