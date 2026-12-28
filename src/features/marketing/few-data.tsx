"use client";

import { useLocale, useTranslations } from "next-intl";
import { MIN_N } from "@/features/metrics/logic";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * A figure counted from `n` paid orders: grey, with the reason on hover, below MIN_N, as on Metrics
 * (docs/BACKEND.md §20.1). The one look of CAC, ROAS and average ticket on this screen: the
 * channel rows and their total, the city card and a campaign's sheet.
 */
function FewData({ n, className, children }: { n: number; className?: string; children: React.ReactNode }) {
  const t = useTranslations("blocks");
  const few = n < MIN_N;
  return (
    <span
      className={cn(few && "font-normal text-muted-foreground", className)}
      title={few ? t("smallNHint", { minN: MIN_N }) : undefined}
      data-below-min-n={few || undefined}
    >
      {children}
    </span>
  );
}

/** Money per paid order: a CAC or an average ticket; «—» when it is not known. */
export function PerOrder({ cents, orders }: { cents: number | null; orders: number }) {
  return cents === null ? "—" : <FewData n={orders}>{formatMoneyWhole(cents)}</FewData>;
}

/** Spend that has brought no money yet is red whatever the number of orders, as in the mockup. */
export function Roas({ value, orders }: { value: number | null; orders: number }) {
  const locale = useLocale();
  if (value === null) return "—";
  return (
    <FewData n={orders} className={value === 0 ? "text-destructive" : undefined}>
      {value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
    </FewData>
  );
}
