"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { useDemoRole } from "@/components/shell/demo-role";
import { MIN_N } from "@/features/metrics/logic";
import type { Locale } from "@/i18n/config";
import { formatDate, formatDayMonth } from "@/lib/dates";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { canEditSettings } from "@/lib/permissions";
import type { SpendDay } from "./ad-spend";
import {
  campaignMessage,
  campaignUtmLink,
  campaignWaLink,
  type CampaignContractor,
  type CampaignRow,
} from "./campaign-logic";
import type { MarketingPeriod } from "./data";
import { PerOrder, Roas } from "./few-data";
import { cac, roas, type Figures } from "./logic";

interface Props {
  campaign: CampaignRow;
  period: MarketingPeriod;
  /** What the campaign cost and brought in the period (C-12). */
  figures: Figures;
  contractors: readonly CampaignContractor[];
  whatsappDigits: string | null;
  /** The campaign's latest days of spend, newest first (C-04). */
  days: readonly SpendDay[];
  /** Opens a day to correct its figures. */
  onCorrect: (day: SpendDay) => void;
  canEdit: boolean;
  onClose: () => void;
  onSetActive: (campaign: CampaignRow, active: boolean) => Promise<void>;
}

/** One ready link with «Скопировать»; the text stays selectable when the browser refuses to copy. */
function ReadyLink({ link, testId }: { link: string; testId: string }) {
  const t = useTranslations("marketing.campaigns");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <p
        className="rounded-md bg-surface px-2.5 py-2 font-mono text-xs break-all select-all"
        data-testid={testId}
      >
        {link}
      </p>
      <Button type="button" variant="outline" className="min-h-11 md:min-h-9" onClick={() => void copy()}>
        <Copy aria-hidden="true" />
        {t("copy")}
      </Button>
    </div>
  );
}

/** The drill-down of S-16: the figures of the channel table for one campaign. */
function CampaignFigures({ figures: f, period }: { figures: Figures; period: MarketingPeriod }) {
  const t = useTranslations("marketing");
  const money = (cents: number | null) => (cents === null ? "—" : formatMoneyWhole(cents));
  const facts = [
    [t("table.spend"), money(f.spendCents)],
    [t("table.leads"), f.leads],
    [t("campaigns.quotes"), f.quotes],
    [t("table.orders"), f.orders],
    [t("table.revenue"), money(f.revenueCents)],
    ["CAC", <PerOrder key="cac" cents={cac(f.spendCents, f.orders)} orders={f.orders} />],
    ["ROAS", <Roas key="roas" value={roas(f.revenueCents, f.spendCents)} orders={f.orders} />],
  ] as const;
  return (
    <section className="flex flex-col gap-2" data-testid="campaign-figures">
      <h3 className="text-sm font-bold">
        {t(`campaigns.figures.${period.id}`, {
          from: formatDayMonth(period.from),
          to: formatDayMonth(period.to),
        })}
      </h3>
      <dl className="grid grid-cols-2 gap-x-6">
        {facts.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2 border-b border-border py-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {f.orders < MIN_N && (
        <p className="text-xs text-muted-foreground">{t("campaigns.few", { min: MIN_N })}</p>
      )}
    </section>
  );
}

/** Days of spend the sheet lists. */
const DAYS_SHOWN = 14;

/**
 * A campaign: its figures of the period (C-12), its two links (C-01, docs/UTM.md; WhatsApp with
 * the code, a site page with UTM) and its latest days of spend.
 */
export function CampaignSheet({
  campaign,
  period,
  figures,
  contractors,
  whatsappDigits,
  days,
  onCorrect,
  canEdit,
  onClose,
  onSetActive,
}: Props) {
  const t = useTranslations("marketing.campaigns");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const [role] = useDemoRole();
  const [page, setPage] = useState("");
  const [busy, setBusy] = useState(false);
  const { code, channel, cityId, contractorId, active } = campaign;
  const utm = campaignUtmLink(page, channel, code);
  const contractor = contractors.find((c) => c.id === contractorId);
  const facts = [
    [t("channel"), t(`channels.${channel}`)],
    [t("city"), cityId ? tCities(cityId) : t("everyCity")],
    [t("contractor"), contractor ? contractor.name[locale] : t("noContractor")],
  ] as const;

  const toggle = async () => {
    setBusy(true);
    await onSetActive(campaign, !active);
    setBusy(false);
  };

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${code} · ${campaign.name}`}
      description={active ? t("sheetHint") : t("closedHint")}
    >
      <div className="flex flex-col gap-5 text-[13px]" data-testid="campaign-sheet">
        <dl className="flex flex-col gap-2">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 border-b border-border pb-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right font-medium">{value}</dd>
            </div>
          ))}
        </dl>

        <CampaignFigures figures={figures} period={period} />

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-bold">{t("waTitle")}</h3>
          {whatsappDigits ? (
            <>
              <p className="text-xs text-muted-foreground">{t("waHint", { text: campaignMessage(code) })}</p>
              <ReadyLink link={campaignWaLink(whatsappDigits, code)} testId="campaign-wa-link" />
            </>
          ) : (
            <p className="rounded-md bg-warning-soft px-2.5 py-2" data-testid="campaign-no-phone">
              {t("noPhone")}{" "}
              {canEditSettings(role) && (
                <Link href="/settings/company" className="font-semibold text-primary underline">
                  {t("openSettings")}
                </Link>
              )}
            </p>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-bold">{t("utmTitle")}</h3>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t("utmHint")}</span>
            <input
              type="url"
              inputMode="url"
              value={page}
              onChange={(e) => setPage(e.target.value)}
              placeholder="https://"
              aria-label={t("utmPage")}
              autoComplete="off"
              className="min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9"
            />
          </label>
          {utm && <ReadyLink link={utm} testId="campaign-utm-link" />}
        </section>

        <section className="flex flex-col gap-2" data-testid="campaign-spend">
          <h3 className="text-sm font-bold">{t("spend.daysTitle")}</h3>
          {days.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("spend.none")}</p>
          ) : (
            <ul className="flex flex-col">
              {days.slice(0, DAYS_SHOWN).map((d) => (
                <li key={d.date} className="flex items-center justify-between gap-3 border-b border-border">
                  <span>{formatDate(d.date)}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {t(`spend.source.${d.source}`)}
                  </span>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => onCorrect(d)}
                      className="min-h-11 font-medium text-primary underline underline-offset-2 md:min-h-9"
                      aria-label={t("spend.correct", { date: formatDate(d.date) })}
                    >
                      {formatMoney(d.spendCents)}
                    </button>
                  ) : (
                    <span className="flex min-h-11 items-center font-medium md:min-h-9">
                      {formatMoney(d.spendCents)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {canEdit && (
          <Button type="button" variant="outline" size="touch" disabled={busy} onClick={() => void toggle()}>
            {active ? t("close") : t("reopen")}
          </Button>
        )}
      </div>
    </Drawer>
  );
}
