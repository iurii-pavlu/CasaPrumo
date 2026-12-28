"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { openingCashField } from "@/features/finance/opening-cash";
import { localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import {
  csvChannels,
  SPEND_REREAD_DAYS,
  spendKey,
  type SpendDay,
  type SpendForm,
  type SpendFormErrors,
} from "./ad-spend";
import { sortCampaigns, type CampaignRow } from "./campaign-logic";
import type { SaveSpendOutcome } from "./use-campaigns";

interface Props {
  campaigns: readonly CampaignRow[];
  /** The days the page knows; an older one is found by the server when it is saved. */
  days: readonly SpendDay[];
  /** A day to correct, or null for «Внести расход», which goes through the running campaigns. */
  day: Pick<SpendDay, "campaignId" | "date"> | null;
  onSave: (form: SpendForm, seen: number | null) => Promise<SaveSpendOutcome>;
  onClose: () => void;
}

type Values = Omit<SpendForm, "campaignId" | "date">;

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";
const counts = ["impressions", "clicks", "conversations"] as const;

const valuesOf = (day: SpendDay | undefined): Values => ({
  spend: day ? openingCashField(day.spendCents) : "",
  impressions: day?.impressions?.toString() ?? "",
  clicks: day?.clicks?.toString() ?? "",
  conversations: day?.conversations?.toString() ?? "",
});

const yesterday = () => localDateOf(new Date(Date.now() - 86_400_000));

/** One day of ad spend, typed (C-04). A day that is already there opens with its figures. */
export function SpendSheet({ campaigns, days, day, onSave, onClose }: Props) {
  const t = useTranslations("marketing.campaigns");
  const sorted = sortCampaigns(campaigns);
  const running = sorted.filter((c) => c.active);
  const [campaignId, setCampaignId] = useState(day?.campaignId ?? running[0]?.id ?? sorted[0]?.id ?? "");
  const [date, setDate] = useState(() => day?.date ?? yesterday());
  /** Days as the server answered after somebody else changed them; they win over the page's. */
  const [newer, setNewer] = useState<ReadonlyMap<string, SpendDay | null>>(new Map());
  const savedDay = (id: string, on: string) => {
    const key = spendKey({ campaignId: id, date: on });
    return newer.has(key) ? (newer.get(key) ?? undefined) : days.find((d) => spendKey(d) === key);
  };
  const [values, setValues] = useState<Values>(() => valuesOf(savedDay(campaignId, date)));
  const [errors, setErrors] = useState<SpendFormErrors>({});
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const saved = savedDay(campaignId, date);
  /** The platform that reads this day again, when it came from one. */
  const readFrom =
    saved?.source === "api" &&
    csvChannels.find((c) => c === campaigns.find(({ id }) => id === campaignId)?.channel);

  const open = (id: string, on: string) => {
    setCampaignId(id);
    setDate(on);
    setValues(valuesOf(savedDay(id, on)));
    setErrors({});
    setStale(false);
  };
  const type = (patch: Partial<Values>) => {
    setValues((v) => ({ ...v, ...patch }));
    setErrors((before) => {
      const left = { ...before };
      for (const k of Object.keys(patch) as (keyof Values)[]) delete left[k];
      return left;
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setStale(false);
    const outcome = await onSave({ campaignId, date, ...values }, saved?.version ?? null);
    setSaving(false);
    if (outcome.status === "invalid") setErrors(outcome.errors);
    else if (outcome.status === "stale") {
      // What was typed stays; the note shows the saved amount and the next save replaces it.
      setNewer((map) => new Map(map).set(spendKey({ campaignId, date }), outcome.current));
      setStale(true);
    } else if (outcome.status === "saved") {
      const next = day ? undefined : running[running.findIndex((c) => c.id === campaignId) + 1];
      if (next) open(next.id, date);
      else onClose();
    }
  };

  const errorText = (k: keyof SpendForm) =>
    errors[k] && (
      <span className="text-xs text-destructive" id={`spend-${k}-error`}>
        {t(`spend.errors.${errors[k]}`)}
      </span>
    );
  const invalid = (k: keyof SpendForm) =>
    errors[k] ? { "aria-invalid": true, "aria-describedby": `spend-${k}-error` } : {};

  return (
    <Drawer
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("spend.title")}
      description={t("spend.hint")}
    >
      <form
        className="flex flex-col gap-3 text-[13px]"
        onSubmit={(e) => void submit(e)}
        noValidate
        data-testid="spend-form"
      >
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("spend.campaign")}</span>
          <select
            value={campaignId}
            onChange={(e) => open(e.target.value, date)}
            className={field}
            {...invalid("campaignId")}
          >
            {sorted.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>
          {errorText("campaignId")}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("spend.day")}</span>
            <input
              type="date"
              value={date}
              max={localDateOf(new Date())}
              onChange={(e) => open(campaignId, e.target.value)}
              className={field}
              {...invalid("date")}
            />
            {errorText("date")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("spend.amount")}</span>
            <input
              inputMode="decimal"
              value={values.spend}
              onChange={(e) => type({ spend: e.target.value })}
              placeholder="0,00"
              autoComplete="off"
              className={field}
              {...invalid("spend")}
            />
            {errorText("spend")}
          </label>
        </div>
        {saved && (
          <p
            className={stale ? "rounded-md bg-warning-soft px-2.5 py-2" : "text-xs text-muted-foreground"}
            role={stale ? "alert" : undefined}
            data-testid="spend-saved-now"
          >
            {t(stale ? "spend.changedMeanwhile" : "spend.savedNow", {
              amount: formatMoney(saved.spendCents),
              source: t(`spend.source.${saved.source}`),
            })}
          </p>
        )}
        {readFrom && (
          <p className="text-xs text-muted-foreground" data-testid="spend-from-api">
            {t("spend.fromApi", { days: SPEND_REREAD_DAYS[readFrom] })}
            {readFrom === "google_ads" && ` ${t("spend.noConversations")}`}
          </p>
        )}
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-xs text-muted-foreground">{t("spend.optional")}</legend>
          <div className="grid grid-cols-3 gap-2">
            {counts.map((k) => (
              <label key={k} className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-ink-soft">{t(`spend.${k}`)}</span>
                <input
                  inputMode="numeric"
                  value={values[k]}
                  onChange={(e) => type({ [k]: e.target.value })}
                  autoComplete="off"
                  className={field}
                  {...invalid(k)}
                />
                {errorText(k)}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-muted-foreground">{t("spend.notLedger")}</p>
        <Button type="submit" size="touch" disabled={saving}>
          {t("spend.save")}
        </Button>
      </form>
    </Drawer>
  );
}
