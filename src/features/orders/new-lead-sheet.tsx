"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { cities, company } from "@/demo/company";
import { leadSources, type LeadSource } from "@/demo/leads";
import type { CityId, Client } from "@/demo/types";
import type { CampaignRef } from "@/features/marketing/campaign-logic";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import {
  findDuplicate,
  LEAD_DISTRICT_MAX,
  LEAD_NAME_MAX,
  LEAD_TASK_MAX,
  normalisePhone,
  parseWaText,
  sourceForCode,
  validateLead,
  type NewLeadError,
  type NewLeadForm,
} from "./new-lead";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open as the page arrives (`/orders/new`), see `Drawer`. */
  openOnArrival?: boolean;
  /** Every client known on the board, for the phone dedupe hint. */
  clients: readonly Client[];
  /** Known campaigns, closed ones too: a code names its source. */
  campaigns: readonly CampaignRef[];
  /** City preselected from the city tabs; Blumenau when "all". */
  defaultCityId: CityId;
  /** Saves the lead; with the database the server may refuse fields or the whole lead. */
  onSave: (form: NewLeadForm) => Promise<SaveLeadOutcome> | SaveLeadOutcome;
}

export type SaveLeadOutcome = { ok: true } | { ok: false; errors: NewLeadError[]; message: string | null };

const activeCities = cities.filter((c) => c.status === "active").map((c) => c.id);
const sourceIds = Object.keys(leadSources) as LeadSource[];

const emptyForm = (cityId: CityId): NewLeadForm => ({
  phone: "",
  name: "",
  cityId,
  district: "",
  task: "",
  source: "other",
  campaignCode: "",
  photos: 0,
  consent: false,
});

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

/**
 * "+ Новая заявка" (S-09, docs/BACKEND.md §4.1): pasted WhatsApp text fills the
 * campaign code and phone, a known phone shows "Клиент уже есть", saving puts
 * the card in "Новая заявка". In the demo everything stays on this screen;
 * with the database the screen's `onSave` saves it on the server (B-13b).
 */
export function NewLeadSheet({
  open,
  onOpenChange,
  openOnArrival,
  clients,
  campaigns,
  defaultCityId,
  onSave,
}: Props) {
  const t = useTranslations("orders.leadForm");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const [form, setForm] = useState<NewLeadForm>(() => emptyForm(defaultCityId));
  const [pasted, setPasted] = useState("");
  const [errors, setErrors] = useState<NewLeadError[]>([]);
  /** A refusal that belongs to no field (the server's), shown above the buttons. */
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const update = (patch: Partial<NewLeadForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => e.filter((k) => !(k in patch)));
    setFailure(null);
  };

  const onPaste = (text: string) => {
    setPasted(text);
    const parsed = parseWaText(text);
    const patch: Partial<NewLeadForm> = {};
    if (parsed.campaignCode) {
      patch.campaignCode = parsed.campaignCode;
      const source = sourceForCode(parsed.campaignCode, campaigns);
      if (source && source !== "other") patch.source = source;
    }
    if (parsed.phoneDigits && !form.phone) patch.phone = parsed.phoneDigits;
    if (Object.keys(patch).length) update(patch);
  };

  const close = (next: boolean) => {
    if (!next) {
      setForm(emptyForm(defaultCityId));
      setPasted("");
      setErrors([]);
      setFailure(null);
    }
    onOpenChange(next);
  };

  const duplicate = findDuplicate(normalisePhone(form.phone), clients);
  const code = form.campaignCode.trim().toUpperCase();
  const unknownCode = code !== "" && !sourceForCode(code, campaigns);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const found = validateLead(form);
    setErrors(found);
    setFailure(null);
    if (found.length) return;
    setBusy(true);
    const outcome = await onSave(form);
    setBusy(false);
    if (outcome.ok) {
      close(false);
      return;
    }
    setErrors(outcome.errors);
    setFailure(outcome.message);
  };

  const errorText = (k: NewLeadError) =>
    errors.includes(k) ? (
      <span className="text-xs text-destructive" id={`lead-${k}-error`}>
        {t(`errors.${k}`)}
      </span>
    ) : null;
  const invalid = (k: NewLeadError) =>
    errors.includes(k) ? { "aria-invalid": true, "aria-describedby": `lead-${k}-error` } : {};

  return (
    <Drawer
      open={open}
      onOpenChange={close}
      title={t("title")}
      description={t("description")}
      openOnArrival={openOnArrival}
    >
      <form
        className="flex flex-col gap-3 text-[13px]"
        onSubmit={submit}
        noValidate
        data-testid="new-lead-form"
      >
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("paste")}</span>
          <textarea
            value={pasted}
            onChange={(e) => onPaste(e.target.value)}
            rows={3}
            placeholder={t("pastePlaceholder")}
            className={cn(field, "py-2")}
          />
          {code && !unknownCode && <span className="text-xs text-success">{t("codeFound", { code })}</span>}
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("phone")}</span>
          <input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={form.phone}
            onChange={(e) => update({ phone: e.target.value })}
            placeholder="(47) 9····-····"
            className={field}
            {...invalid("phone")}
          />
          {errorText("phone")}
          {duplicate && (
            <span className="rounded-md bg-warning-soft px-2 py-1.5 text-xs" data-testid="dedupe-hint">
              {t("duplicate", { name: duplicate.firstName })}
            </span>
          )}
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("name")}</span>
          <input
            value={form.name}
            onChange={(e) => update({ name: e.target.value })}
            autoComplete="off"
            maxLength={LEAD_NAME_MAX}
            className={field}
            {...invalid("name")}
          />
          {errorText("name")}
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("city")}</span>
            <select
              value={form.cityId}
              onChange={(e) => update({ cityId: e.target.value as CityId })}
              className={field}
            >
              {activeCities.map((id) => (
                <option key={id} value={id}>
                  {tCities(id)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("district")}</span>
            <input
              value={form.district}
              onChange={(e) => update({ district: e.target.value })}
              autoComplete="off"
              maxLength={LEAD_DISTRICT_MAX}
              className={field}
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("task")}</span>
          <input
            value={form.task}
            onChange={(e) => update({ task: e.target.value })}
            maxLength={LEAD_TASK_MAX}
            placeholder={t("taskPlaceholder")}
            className={field}
            {...invalid("task")}
          />
          {errorText("task")}
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("source")}</span>
            <select
              value={form.source}
              onChange={(e) => update({ source: e.target.value as LeadSource })}
              className={field}
            >
              {sourceIds.map((id) => (
                <option key={id} value={id}>
                  {leadSources[id][locale]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("campaignCode")}</span>
            <input
              value={form.campaignCode}
              onChange={(e) => {
                const campaignCode = e.target.value.toUpperCase();
                // A typed code names the source too, unless the person already chose one.
                const source = form.source === "other" ? sourceForCode(campaignCode.trim(), campaigns) : null;
                update({ campaignCode, ...(source && { source }) });
              }}
              placeholder="IG03"
              autoComplete="off"
              maxLength={14}
              className={cn(field, "uppercase")}
              {...invalid("campaignCode")}
            />
            {errorText("campaignCode")}
          </label>
        </div>
        {unknownCode && <p className="-mt-1 text-xs text-ink-soft">{t("codeUnknown", { code })}</p>}

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("photos")}</span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => update({ photos: e.target.files?.length ?? 0 })}
            className="text-[13px] file:mr-2 file:min-h-9 file:rounded-md file:border file:border-input file:bg-surface file:px-2"
          />
          <span className="text-xs text-muted-foreground">
            {form.photos > 0 ? t("photosCount", { count: form.photos }) : t("photosHint")}
          </span>
        </label>

        <label className="flex min-h-11 items-center gap-2.5">
          <input
            type="checkbox"
            checked={form.consent}
            onChange={(e) => update({ consent: e.target.checked })}
            className="size-4 accent-primary"
          />
          <span>
            {t("consent")}
            {form.consent && (
              <span className="text-ink-soft">
                {" "}
                · {t("consentSince", { date: formatDate(company.today) })}
              </span>
            )}
          </span>
        </label>

        {failure && (
          <p className="text-sm text-destructive" role="alert" data-testid="new-lead-failure">
            {failure}
          </p>
        )}
        <div className="sticky bottom-0 flex gap-2 bg-background pt-1 pb-1">
          <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={() => close(false)}>
            {t("cancel")}
          </Button>
          <Button type="submit" className="min-h-11 flex-1 font-semibold" disabled={busy}>
            {t("save")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
