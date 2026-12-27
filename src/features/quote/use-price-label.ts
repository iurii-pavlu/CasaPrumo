"use client";

import { useTranslations } from "next-intl";
import type { Service } from "@/demo/pricing";
import { formatMoneyShort, formatMoneyWhole } from "@/lib/format";

/**
 * A price of the price list as the screens show it: "R$ 380", or "R$ 14,40/м²" for a service sold
 * by area (B-50), where the centavos matter because they are multiplied by the area.
 */
export function usePriceLabel(format: (cents: number) => string = formatMoneyWhole) {
  const t = useTranslations("quote");
  return (service: Pick<Service, "perSquareMeter">, cents: number): string =>
    service.perSquareMeter ? t("perSquareMeter", { price: formatMoneyShort(cents) }) : format(cents);
}
