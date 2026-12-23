"use client";

import { useTranslations } from "next-intl";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Channel, LocalizedText } from "@/demo/types";
import type { PriceStepId } from "@/demo/pricing";
import type { Locale } from "@/i18n/config";
import { unitPriceCents } from "./calc";
import { offeredServices } from "./price-list";
import { usePriceList } from "./price-list-context";
import { usePriceLabel } from "./use-price-label";

/** "+ Добавить позицию": service picker from the price list. */
export function AddItemSheet({
  open,
  onOpenChange,
  onPick,
  channel,
  priceStep,
  locale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (serviceId: string) => void;
  channel: Channel;
  priceStep: PriceStepId;
  locale: Locale;
}) {
  const t = useTranslations("quote");
  const list = usePriceList();
  const priceLabel = usePriceLabel();
  const name = (text: LocalizedText) => text[locale];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("addSheetTitle")}</SheetTitle>
          <SheetDescription>{t("addSheetDescription")}</SheetDescription>
        </SheetHeader>
        <ul className="flex flex-col gap-1 overflow-y-auto px-4 pb-4">
          {offeredServices(list)
            .filter((s) => !s.combo)
            .map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(s.id);
                    onOpenChange(false);
                  }}
                  className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 text-left text-sm hover:bg-surface"
                >
                  <span>{name(s.name)}</span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {priceLabel(s, unitPriceCents(s, channel, priceStep, list))}
                  </span>
                </button>
              </li>
            ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
