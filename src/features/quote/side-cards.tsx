"use client";

import { useTranslations } from "next-intl";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card, CardLabel } from "@/components/ui/card";
import { hasMarketingConsent } from "@/demo/clients";
import type { Client, Order } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatMoneyWhole } from "@/lib/format";
import { calculateQuote, tryEstimateMargin, type MarginEstimate } from "./calc";
import type { useQuote } from "./use-quote";
import { inputFor } from "./use-quote";

type Quote = ReturnType<typeof useQuote>;

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 text-[13px]">
      <span className={strong ? "font-semibold" : undefined}>{label}</span>
      <b className="shrink-0 text-right font-semibold tabular-nums">{value}</b>
    </div>
  );
}

const minus = (cents: number) => (cents === 0 ? formatMoneyWhole(0) : `−${formatMoneyWhole(cents)}`);

function MarginRows({ quote, margin }: { quote: Quote; margin: MarginEstimate }) {
  const t = useTranslations("quote");
  const { ctx, locale, draft, upsells, settings, list, marginContext } = quote;
  const addOn = upsells.find((u) => !u.service.combo);
  const withAddOn =
    addOn &&
    tryEstimateMargin(
      {
        totals: calculateQuote({ ...inputFor(ctx, draft), items: addOn.items }, settings, list),
        travelCostCents: ctx.seed.travel.costCents,
        adCostCents: ctx.seed.adCostCents,
        ...(marginContext && { context: marginContext }),
      },
      settings,
    );
  const share = margin.installerShareBp;
  // B-49: the fuel by distance names its trip and car; the city's cost is an estimate, and says why.
  const fuel = marginContext?.fuel;
  const travelLabel =
    fuel?.kind === "distance" && margin.sources.travel === "distance"
      ? t("travelDistance", {
          km: (fuel.roundTripM / 1000).toLocaleString(locale, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
          car: fuel.vehicles.map((v) => v.name).join(", "),
        })
      : fuel?.kind === "none"
        ? t("travelEstimate", { why: t(`travelWhy.${fuel.reason}`) })
        : t("travelCost");
  // An estimate of R$ 0 means the owner has not counted the materials yet (B-48b): the margin
  // shown is then higher than the real one, and the card says so instead of passing it as exact.
  const consumablesUncounted = margin.sources.consumables !== "actual" && margin.consumablesCents === 0;
  return (
    <div className="flex flex-col gap-2" data-testid="margin-rows">
      <Row label={t("revenue")} value={formatMoneyWhole(margin.revenueCents)} />
      <Row
        label={share === null ? t("installerPayPlain") : t("installerPay", { pct: share / 100 })}
        value={minus(margin.installerCents)}
      />
      {consumablesUncounted ? (
        <Row label={t("consumablesNotCounted")} value="—" />
      ) : (
        <Row
          label={margin.sources.consumables === "actual" ? t("consumablesActual") : t("consumables")}
          value={minus(margin.consumablesCents)}
        />
      )}
      {margin.sources.travel === "missing" ? (
        <Row label={t("travelCostMissing")} value="—" />
      ) : (
        <Row label={travelLabel} value={minus(margin.travelCostCents)} />
      )}
      <Row
        label={
          margin.sources.adCost === "none"
            ? t("adCostNone")
            : t("adCost", { channel: ctx.order.source[locale] })
        }
        value={minus(margin.adCostCents)}
      />
      <Row label={t("tax")} value={minus(margin.taxCents)} />
      <div className="mt-1 flex items-center justify-between border-t border-border pt-2.5">
        <span className="text-sm font-semibold">{t("margin")}</span>
        <b
          className={
            margin.marginCents >= 0 ? "text-xl font-bold text-success" : "text-xl font-bold text-destructive"
          }
          data-testid="margin-value"
        >
          {t("marginValue", { amount: formatMoneyWhole(margin.marginCents), pct: margin.marginPercent })}
        </b>
      </div>
      {consumablesUncounted && (
        <span className="text-xs text-warning" data-testid="margin-no-consumables">
          {t("marginNoConsumables")}
        </span>
      )}
      <DiscussButton
        className="-mt-1 self-end"
        topic={t("discussMargin", {
          amount: formatMoneyWhole(margin.marginCents),
          pct: margin.marginPercent,
        })}
      />
      {addOn && withAddOn && (
        <span className="rounded-lg bg-surface px-2.5 py-2 text-xs text-ink-soft">
          {t("marginWithUpsell", {
            name: addOn.service.name[locale],
            total: formatMoneyWhole(addOn.totalAfterCents),
            amount: formatMoneyWhole(withAddOn.marginCents),
            pct: withAddOn.marginPercent,
          })}
        </span>
      )}
    </div>
  );
}

/** Owner-only order margin (docs/BACKEND.md §4.5); collapsed on phones. */
export function MarginCard({ quote }: { quote: Quote }) {
  const t = useTranslations("quote");
  const { margin, marginUnavailable } = quote;
  // Only the owner's page can say the margin failed (B-19b): the quote still works without it.
  if (!margin && marginUnavailable)
    return (
      <Card className="gap-1.5 px-4 py-4" data-testid="margin-unavailable">
        <CardLabel>{t("marginTitle")}</CardLabel>
        <span className="text-[13px] text-ink-soft">{t("marginUnavailable")}</span>
      </Card>
    );
  // No margin context reached this page (B-19: the server sends it to the owner only).
  if (!margin) return null;
  return (
    <>
      <Card className="hidden gap-3 px-4 py-4 lg:flex" data-testid="margin-card">
        <div className="flex flex-col gap-0.5">
          <CardLabel>{t("marginTitle")}</CardLabel>
          <span className="text-xs text-muted-foreground">{t("ownerOnly")}</span>
        </div>
        <MarginRows quote={quote} margin={margin} />
      </Card>
      <details
        className="group rounded-xl border bg-card px-4 py-3 shadow-sm lg:hidden"
        data-testid="margin-collapsed"
      >
        <summary className="flex min-h-8 cursor-pointer items-center justify-between text-sm font-semibold">
          {t("marginMobile")}
          <span className="text-success">
            {t("marginValue", {
              amount: formatMoneyWhole(margin.marginCents),
              pct: margin.marginPercent,
            })}
          </span>
        </summary>
        <div className="pt-3">
          <MarginRows quote={quote} margin={margin} />
        </div>
      </details>
    </>
  );
}

export function ClientCard({ client, order, locale }: { client: Client; order: Order; locale: Locale }) {
  const t = useTranslations("quote");
  const tCities = useTranslations("cities");
  return (
    <Card className="gap-2 px-4 py-4" data-testid="client-card">
      <CardLabel>{t("clientTitle")}</CardLabel>
      <b className="text-[15px] font-semibold">{client.firstName}</b>
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span>{t("phone")}</span>
        {/* The seed stores the phone already masked (LGPD). */}
        <span className="font-mono text-[13px] tabular-nums">{client.phoneMasked}</span>
      </div>
      <Row label={t("city")} value={tCities(order.cityId)} />
      <Row label={t("source")} value={order.source[locale]} />
      <Row label={t("consent")} value={hasMarketingConsent(client) ? t("yes") : t("no")} />
    </Card>
  );
}
