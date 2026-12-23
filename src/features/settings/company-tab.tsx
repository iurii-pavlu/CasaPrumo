"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { legalData, stages, workingHours, type Weekday } from "@/demo/company-settings";
import { payModels, taxRule } from "@/demo/finance";
import { pricingSettings } from "@/demo/pricing";
import { travelByCity } from "@/demo/quotes";
import { orderStatuses, type CityId } from "@/demo/types";
import { offeredServices, stepsInForce } from "@/features/quote/price-list";
import { usePriceList } from "@/features/quote/price-list-context";
import { useActivePriceStep } from "@/features/quote/use-active-price-step";
import { weekdayName } from "@/features/quote/use-quote";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { canEditSettings } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import {
  draftFrom,
  formatBp,
  resetCompanySettings,
  saveCompanySettings,
  travelCities,
  type CompanyDraft,
  type CompanyErrors,
  type CompanySettings,
  type SettingChange,
} from "./company-logic";
import {
  resetCompanySettingsAction,
  saveCompanySettingsAction,
  type CompanySaveActionResult,
} from "./actions";
import { useServerCompanySettings } from "./company-settings-context";
import { saveReviewRulesAction } from "@/features/reviews/actions";
import type { ReviewRules } from "@/features/reviews/review-request";
import { useCompanySettings } from "./use-company-settings";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink tabular-nums md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive disabled:bg-surface disabled:text-muted-foreground";
const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";
const th =
  "px-2 py-2.5 text-left text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase";
const td = "border-t border-border px-2 py-2.5 align-top";
const weekdays: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** "R$ 750" or "R$ 750,50": whole reais when there are no centavos. */
function moneyLabel(cents: number): string {
  return cents % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents);
}

function SectionTitle({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <h2 id={id} className="text-base font-semibold">
      {children}
    </h2>
  );
}

/**
 * Settings → «Компания» (S-24 `GUESS`, A-28a). The editable part is the
 * target average ticket, the quote modifiers and validity, and the travel fee
 * and cost per city: one shared value that the quote reads (docs/BACKEND.md
 * §4.2: "target average ticket, default R$ 750, setting"). Legal data,
 * stages, the price list, statuses, working hours, tax regime and pay models
 * are shown from the demo seed; their editors come with Phase B, where every
 * change is versioned with `effective_from`.
 */
export function CompanyTab({ reviewRules = null }: { reviewRules?: ReviewRules | null }) {
  const t = useTranslations("companySettings");
  const tCities = useTranslations("cities");
  const [role] = useDemoRole();
  const [settings, setSettings] = useCompanySettings();
  // With the database the server stores each save (B-06c); in the demo it stays on this device.
  const onServer = useServerCompanySettings() !== null;
  const canEdit = canEditSettings(role);

  const describe = (c: SettingChange) => {
    const value = (n: number) =>
      c.kind === "money" ? moneyLabel(n) : c.kind === "percent" ? `${formatBp(n)}%` : String(n);
    return t("changeLine", {
      field: t(`changes.${c.field}`, { city: c.city ? tCities(c.city) : "" }),
      from: value(c.from),
      to: value(c.to),
    });
  };

  const apply = (next: CompanySettings, changes: SettingChange[]) => {
    if (changes.length === 0) {
      toast(t("unchanged"));
      return;
    }
    setSettings(next);
    toast.success(t("saved", { count: changes.length }), {
      description: changes.map(describe).join(" · "),
    });
  };

  /** The server's answer to a save: the stored values, the form's errors, or a toast. */
  const fromServer = (result: CompanySaveActionResult): CompanyErrors | null => {
    if (result.status === "ok") apply(result.settings, result.changes);
    else if (result.status === "unchanged") apply(settings, []);
    else if (result.status === "invalid") return result.errors;
    else toast.error(t(`saveFailed.${result.status}`));
    return null;
  };

  return (
    <ScreenState
      skeleton={
        <div className="grid gap-4 xl:grid-cols-2">
          <SkeletonBlock className="h-96" />
          <SkeletonBlock className="h-96" />
        </div>
      }
      empty={{ text: t("empty") }}
    >
      <div className="flex flex-col gap-4" data-testid="company-tab">
        <h1 className="sr-only">{t("title")}</h1>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <QuoteSettingsCard
              key={JSON.stringify(settings)}
              settings={settings}
              canEdit={canEdit}
              onServer={onServer}
              onSave={async (draft) => {
                if (onServer) return fromServer(await saveCompanySettingsAction(draft));
                const result = saveCompanySettings(role, settings, draft);
                if (!result.ok) return result.errors;
                apply(result.settings, result.changes);
                return null;
              }}
              onReset={async () => {
                if (onServer) {
                  fromServer(await resetCompanySettingsAction());
                  return;
                }
                const result = resetCompanySettings(role, settings);
                if (result.ok) apply(result.settings, result.changes);
              }}
            />
            {reviewRules && (
              <ReviewRequestCard key={JSON.stringify(reviewRules)} rules={reviewRules} canEdit={canEdit} />
            )}
            <LegalCard />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <StagesCard />
            <PriceListCard />
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
              <StatusesCard />
              <HoursCard />
            </div>
          </div>
        </div>
      </div>
    </ScreenState>
  );
}

interface QuoteSettingsProps {
  settings: CompanySettings;
  canEdit: boolean;
  /** Returns field errors, or null when saved. */
  /** True when saves go to the database (the note under the form says so). */
  onServer: boolean;
  onSave: (draft: CompanyDraft) => Promise<CompanyErrors | null>;
  onReset: () => Promise<void>;
}

function QuoteSettingsCard({ settings, canEdit, onServer, onSave, onReset }: QuoteSettingsProps) {
  const t = useTranslations("companySettings");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const [draft, setDraft] = useState<CompanyDraft>(() => draftFrom(settings));
  const [errors, setErrors] = useState<CompanyErrors>({});

  const clear = (field: string) => {
    if (errors[field])
      setErrors((e) => {
        const next = { ...e };
        delete next[field];
        return next;
      });
  };
  const set = (key: Exclude<keyof CompanyDraft, "travel">, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    clear(key);
  };
  const setTravel = (city: CityId, key: "fee" | "cost", value: string) => {
    setDraft((d) => ({
      ...d,
      travel: { ...d.travel, [city]: { ...(d.travel[city] ?? { fee: "", cost: "" }), [key]: value } },
    }));
    clear(`travel.${city}.${key}`);
  };

  const [saving, setSaving] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const result = await onSave(draft);
      if (result) setErrors(result);
    } finally {
      setSaving(false);
    }
  };
  const reset = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onReset();
    } finally {
      setSaving(false);
    }
  };

  const fieldProps = (field: string) => ({
    disabled: !canEdit,
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `company-${field}-error` : undefined,
  });
  const error = (field: string) =>
    errors[field] ? (
      <span id={`company-${field}-error`} className="text-[12.5px] font-normal text-destructive">
        {t(`errors.${errors[field]}`)}
      </span>
    ) : null;

  const field = (
    key: Exclude<keyof CompanyDraft, "travel">,
    unit: "money" | "percent" | "days" | "count" | "hours",
    hint?: string,
  ) => (
    <label className={labelClass}>
      {t(`fields.${key}`)}
      <span className="flex items-center gap-2">
        {unit === "money" && <span className="text-sm text-muted-foreground">R$</span>}
        <input
          className={fieldClass}
          inputMode={unit === "days" || unit === "count" || unit === "hours" ? "numeric" : "decimal"}
          value={draft[key]}
          onChange={(e) => set(key, e.target.value)}
          {...fieldProps(key)}
        />
        {unit === "percent" && <span className="text-sm text-muted-foreground">%</span>}
        {unit === "days" && (
          <span className="text-sm whitespace-nowrap text-muted-foreground">{t("daysUnit")}</span>
        )}
        {unit === "hours" && (
          <span className="text-sm whitespace-nowrap text-muted-foreground">{t("hoursUnit")}</span>
        )}
      </span>
      {hint && <span className="text-[12px] font-normal text-muted-foreground">{hint}</span>}
      {error(key)}
    </label>
  );

  return (
    <Card className="gap-4 p-4" data-testid="company-quote-settings">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("quote.label")}</CardLabel>
        <SectionTitle>{t("quote.title")}</SectionTitle>
        <p className="text-[13px] text-muted-foreground">{t("quote.lead")}</p>
      </div>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
          {field("target", "money", t("fields.targetHint"))}
          {field("validityDays", "days")}
          {field("highCeiling", "percent")}
          {field("urgent", "percent")}
          {field("porcelain", "money", t("fields.porcelainHint"))}
        </div>

        <div className="flex flex-col gap-2" data-testid="company-travel">
          <SectionTitle>{t("travel.title")}</SectionTitle>
          <p className="text-[12.5px] text-muted-foreground">{t("travel.lead")}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[340px] border-collapse text-[13px]">
              <thead>
                <tr>
                  <th scope="col" className={cn(th, "pl-0")}>
                    {t("travel.city")}
                  </th>
                  <th scope="col" className={th}>
                    {t("travel.fee")}
                  </th>
                  <th scope="col" className={cn(th, "pr-0")}>
                    {t("travel.cost")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {travelCities.map((city) => {
                  const route = travelByCity[city];
                  const name = tCities(city);
                  return (
                    <tr key={city}>
                      <th scope="row" className={cn(td, "pl-0 text-left font-semibold")}>
                        {name}
                        {route && (
                          <span className="block text-[12px] font-normal text-muted-foreground">
                            {t("travel.routeDay", { weekday: weekdayName(route.date, locale) })}
                          </span>
                        )}
                      </th>
                      {(["fee", "cost"] as const).map((key) => {
                        const id = `travel.${city}.${key}`;
                        return (
                          <td key={key} className={cn(td, key === "cost" && "pr-0")}>
                            <span className="flex items-center gap-1.5">
                              <span className="text-sm text-muted-foreground">R$</span>
                              <input
                                className={fieldClass}
                                inputMode="decimal"
                                aria-label={t(`travel.${key}Label`, { city: name })}
                                value={draft.travel[city]?.[key] ?? ""}
                                onChange={(e) => setTravel(city, key, e.target.value)}
                                {...fieldProps(id)}
                              />
                            </span>
                            {error(id)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-col gap-2" data-testid="company-jobs">
          <SectionTitle>{t("jobs.title")}</SectionTitle>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            {field("minPhotosAfter", "count", t("fields.minPhotosAfterHint"))}
          </div>
        </div>

        <div className="flex flex-col gap-2" data-testid="company-cases">
          <SectionTitle>{t("cases.title")}</SectionTitle>
          <p className="text-[13px] text-muted-foreground">{t("cases.lead")}</p>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            {field("complaintHours", "hours", t("fields.caseHoursHint", { hours: 24 }))}
            {field("warrantyHours", "hours", t("fields.caseHoursHint", { hours: 72 }))}
          </div>
        </div>

        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={saving}>
              {t("save")}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={reset}>
              {t("reset")}
            </Button>
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("readOnly")}</p>
        )}
        <p className="text-[12.5px] text-muted-foreground">
          {t(onServer ? "quote.noteServer" : "quote.note")}{" "}
          <Link href="/orders/quote/0151" className="font-semibold text-primary hover:underline">
            {t("quote.openQuote")}
          </Link>
        </p>
      </form>
    </Card>
  );
}

/**
 * «Просьба об отзыве» (B-26b, BACKEND §4.4), with the database only: how long
 * after the payment the request is due and the company's Google review link
 * that goes to the client. Saved by the owner as the next version of
 * `reviews.request`, journalled.
 */
function ReviewRequestCard({ rules, canEdit }: { rules: ReviewRules; canEdit: boolean }) {
  const t = useTranslations("companySettings");
  const router = useRouter();
  const [delay, setDelay] = useState(String(rules.delayMinutes));
  const [link, setLink] = useState(rules.googleReviewUrl);
  const [invalid, setInvalid] = useState<"delay" | "link" | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const result = await saveReviewRulesAction({ delay, link });
      if (result.status === "ok") {
        toast.success(t("review.saved"));
        router.refresh();
      } else if (result.status === "unchanged") toast(t("unchanged"));
      else if (result.status === "invalid") setInvalid(result.field);
      else toast.error(t(`saveFailed.${result.status === "not_found" ? "error" : result.status}`));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="gap-4 p-4" data-testid="company-review-request">
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-1">
          <CardLabel>{t("review.label")}</CardLabel>
          <SectionTitle>{t("review.title")}</SectionTitle>
          <p className="text-[13px] text-muted-foreground">{t("review.lead")}</p>
        </div>
        <label className={labelClass}>
          {t("review.delay")}
          <span className="flex items-center gap-2">
            <input
              className={fieldClass}
              inputMode="numeric"
              value={delay}
              disabled={!canEdit}
              aria-invalid={invalid === "delay" || undefined}
              onChange={(e) => {
                setDelay(e.target.value);
                if (invalid === "delay") setInvalid(null);
              }}
              data-testid="review-delay"
            />
            <span className="text-sm whitespace-nowrap text-muted-foreground">{t("review.minutes")}</span>
          </span>
          <span className="text-[12px] font-normal text-muted-foreground">{t("review.delayHint")}</span>
          {invalid === "delay" && (
            <span className="text-[12.5px] font-normal text-destructive">{t("review.delayError")}</span>
          )}
        </label>
        <label className={labelClass}>
          {t("review.link")}
          <input
            className={fieldClass}
            type="url"
            inputMode="url"
            placeholder="https://g.page/r/…/review"
            value={link}
            disabled={!canEdit}
            aria-invalid={invalid === "link" || undefined}
            onChange={(e) => {
              setLink(e.target.value);
              if (invalid === "link") setInvalid(null);
            }}
            data-testid="review-link"
          />
          <span className="text-[12px] font-normal text-muted-foreground">{t("review.linkHint")}</span>
          {invalid === "link" && (
            <span className="text-[12.5px] font-normal text-destructive">{t("review.linkError")}</span>
          )}
        </label>
        {canEdit ? (
          <div>
            <Button type="submit" className="min-h-11" disabled={saving} data-testid="review-save">
              {t("save")}
            </Button>
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("readOnly")}</p>
        )}
      </form>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-t border-border py-2 first:border-t-0 sm:flex-row sm:justify-between sm:gap-4">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-[13.5px] font-semibold sm:text-right">{children}</dd>
    </div>
  );
}

function LegalCard() {
  const t = useTranslations("companySettings.legal");
  const installer = payModels.find((p) => p.personId === "installer-1");
  return (
    <Card className="gap-2 p-4" data-testid="company-legal">
      <SectionTitle>{t("title")}</SectionTitle>
      <dl>
        <Row label={t("tradeName")}>{legalData.tradeName}</Row>
        <Row label={t("legalName")}>{legalData.legalName}</Row>
        <Row label={t("cnpj")}>{legalData.cnpjMasked}</Row>
        <Row label={t("baseCity")}>{legalData.baseCity}</Row>
        <Row label={t("timeZone")}>{t("timeZoneValue")}</Row>
        <Row label={t("regime")}>
          <Link href="/finance?tab=taxes" className="text-primary hover:underline">
            {t(`regimes.${taxRule.regime}`)}
          </Link>
        </Row>
        {installer && (
          <Row label={t("payModel")}>
            <Link href="/finance?tab=payouts" className="text-primary hover:underline">
              {t("payModelValue", {
                pct: formatBp(pricingSettings.installerShareBp),
                from: formatDate(installer.effectiveFrom),
              })}
            </Link>
          </Row>
        )}
      </dl>
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
    </Card>
  );
}

function StagesCard() {
  const t = useTranslations("companySettings.stages");
  const tCities = useTranslations("cities");
  return (
    <Card className="gap-2 p-4" data-testid="company-stages">
      <SectionTitle>{t("title")}</SectionTitle>
      <ol className="flex flex-col">
        {stages.map((stage) => (
          <li key={stage.id} className="flex flex-col gap-1 border-t border-border py-2.5 first:border-t-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold">
                {t("stage", { number: stage.number })} · {stage.cityIds.map((c) => tCities(c)).join(", ")}
              </span>
              <span
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold",
                  stage.status === "launched" ? "bg-[#E6F3EC] text-success" : "bg-[#EEF0F2] text-ink-soft",
                )}
              >
                {t(`status.${stage.status}`)}
              </span>
            </div>
            <span className="text-[12.5px] text-muted-foreground">{t(`rules.${stage.ruleKey}`)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function PriceListCard() {
  const t = useTranslations("companySettings.prices");
  const tSteps = useTranslations("quote.priceSteps");
  const locale = useLocale() as Locale;
  const [weekStep] = useActivePriceStep();
  const list = usePriceList();
  return (
    <Card className="gap-3 p-4" data-testid="company-prices">
      <SectionTitle>{t("title")}</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[340px] border-collapse text-[13px]">
          <thead>
            <tr>
              <th scope="col" className={cn(th, "pl-0")}>
                {t("service")}
              </th>
              <th scope="col" className={cn(th, "text-right")}>
                {t("base")}
              </th>
              <th scope="col" className={cn(th, "pr-0 text-right")}>
                {t("b2b")}
              </th>
            </tr>
          </thead>
          <tbody>
            {offeredServices(list).map((s) => (
              <tr key={s.id}>
                <th scope="row" className={cn(td, "pl-0 text-left font-normal")}>
                  {s.name[locale]}
                </th>
                <td className={cn(td, "text-right whitespace-nowrap tabular-nums")}>
                  {formatMoneyWhole(s.basePriceCents)}
                </td>
                <td className={cn(td, "pr-0 text-right whitespace-nowrap tabular-nums")}>
                  {formatMoneyWhole(s.b2bPriceCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-[12.5px] font-semibold text-ink-soft">{t("steps")}</span>
        <ul className="flex flex-wrap gap-2" data-testid="company-price-steps">
          {stepsInForce(list).map((step) => (
            <li
              key={step}
              className={cn(
                "rounded-lg border px-2.5 py-1 text-[12.5px]",
                step === weekStep
                  ? "border-primary bg-accent-soft font-semibold text-primary"
                  : "border-border-strong",
              )}
              aria-current={step === weekStep ? "true" : undefined}
            >
              {tSteps(step)} · ×{formatBp(list.steps[step]! / 100)}
            </li>
          ))}
          <li className="rounded-lg border border-border-strong px-2.5 py-1 text-[12.5px]">{t("b2bStep")}</li>
        </ul>
        <p className="text-[12.5px] text-muted-foreground">
          {t("stepNote", { step: tSteps(weekStep) })}{" "}
          <Link href="/orders?tab=price-test" className="font-semibold text-primary hover:underline">
            {t("openPriceTest")}
          </Link>
        </p>
        <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
      </div>
    </Card>
  );
}

function StatusesCard() {
  const t = useTranslations("companySettings");
  const tStatus = useTranslations("orders.status");
  return (
    <Card className="gap-2 p-4" data-testid="company-statuses">
      <SectionTitle>{t("statuses.title")}</SectionTitle>
      <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px]">
        {orderStatuses.map((s) => (
          <li key={s}>{tStatus(s)}</li>
        ))}
      </ol>
      <p className="text-[12.5px] text-muted-foreground">{t("statuses.note")}</p>
    </Card>
  );
}

function HoursCard() {
  const t = useTranslations("companySettings.hours");
  return (
    <Card className="gap-2 p-4" data-testid="company-hours">
      <SectionTitle>{t("title")}</SectionTitle>
      <dl className="text-[13px]">
        {weekdays.map((day) => {
          const h = workingHours[day];
          return (
            <div key={day} className="flex justify-between gap-3 py-1">
              <dt className="text-muted-foreground">{t(`days.${day}`)}</dt>
              <dd className="font-semibold tabular-nums">{h ? `${h.from}–${h.to}` : t("closed")}</dd>
            </div>
          );
        })}
      </dl>
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
    </Card>
  );
}
