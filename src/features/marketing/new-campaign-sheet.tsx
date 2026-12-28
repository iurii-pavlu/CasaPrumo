"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { cities } from "@/demo/company";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import {
  CAMPAIGN_NAME_MAX,
  campaignChannels,
  nextCampaignCode,
  normaliseCode,
  type CampaignChannel,
  type CampaignContractor,
  type CampaignForm,
  type CampaignFormErrors,
} from "./campaign-logic";

interface Props {
  onClose: () => void;
  /** Codes in use, closed campaigns too. */
  takenCodes: readonly string[];
  defaultCityId: string;
  contractors: readonly CampaignContractor[];
  onCreate: (form: CampaignForm) => Promise<CampaignFormErrors | null>;
  /** The code of the campaign just created: its links open. */
  onCreated: (code: string) => void;
}

const activeCities = cities.filter((c) => c.status === "active").map((c) => c.id);
const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

/** «+ Кампания» (C-01): the code is suggested, the next free one of the channel. */
export function NewCampaignSheet({
  onClose,
  takenCodes,
  defaultCityId,
  contractors,
  onCreate,
  onCreated,
}: Props) {
  const t = useTranslations("marketing.campaigns");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const [form, setForm] = useState<CampaignForm>(() => ({
    channel: "meta",
    code: nextCampaignCode("meta", takenCodes),
    name: "",
    cityId: defaultCityId,
    contractorId: "",
  }));
  /** Typed by hand: a change of channel no longer replaces the code. */
  const [ownCode, setOwnCode] = useState(false);
  const [errors, setErrors] = useState<CampaignFormErrors>({});
  const [saving, setSaving] = useState(false);

  const update = (patch: Partial<CampaignForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((before) => {
      const left = { ...before };
      for (const k of Object.keys(patch) as (keyof CampaignForm)[]) delete left[k];
      return left;
    });
  };
  const setChannel = (channel: CampaignChannel) =>
    update({ channel, ...(!ownCode && { code: nextCampaignCode(channel, takenCodes) }) });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const found = await onCreate(form);
    setSaving(false);
    if (found === null) onCreated(normaliseCode(form.code));
    else setErrors(found);
  };

  const errorText = (k: keyof CampaignForm) => {
    const error = errors[k];
    if (!error) return null;
    return (
      <span className="text-xs text-destructive" id={`campaign-${k}-error`}>
        {k === "code"
          ? t(`errors.code.${error === "taken" || error === "reserved" ? error : "invalid"}`)
          : t(k === "name" ? "errors.name" : "errors.choice")}
      </span>
    );
  };
  const invalid = (k: keyof CampaignForm) =>
    errors[k] ? { "aria-invalid": true, "aria-describedby": `campaign-${k}-error` } : {};

  return (
    <Drawer open onOpenChange={(open) => !open && onClose()} title={t("new")} description={t("newHint")}>
      <form
        className="flex flex-col gap-3 text-[13px]"
        onSubmit={(e) => void submit(e)}
        noValidate
        data-testid="new-campaign-form"
      >
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("name")}</span>
          <input
            value={form.name}
            onChange={(e) => update({ name: e.target.value })}
            maxLength={CAMPAIGN_NAME_MAX}
            placeholder={t("namePlaceholder")}
            autoComplete="off"
            className={field}
            {...invalid("name")}
          />
          {errorText("name")}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("channel")}</span>
            <select
              value={form.channel}
              onChange={(e) => setChannel(e.target.value as CampaignChannel)}
              className={field}
              {...invalid("channel")}
            >
              {campaignChannels.map((id) => (
                <option key={id} value={id}>
                  {t(`channels.${id}`)}
                </option>
              ))}
            </select>
            {errorText("channel")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("code")}</span>
            <input
              value={form.code}
              onChange={(e) => {
                setOwnCode(true);
                update({ code: e.target.value.toUpperCase() });
              }}
              maxLength={10}
              autoComplete="off"
              autoCapitalize="characters"
              className={cn(field, "font-mono uppercase")}
              {...invalid("code")}
            />
            {errorText("code")}
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("city")}</span>
          <select
            value={form.cityId}
            onChange={(e) => update({ cityId: e.target.value })}
            className={field}
            {...invalid("cityId")}
          >
            <option value="all">{t("everyCity")}</option>
            {activeCities.map((id) => (
              <option key={id} value={id}>
                {tCities(id)}
              </option>
            ))}
          </select>
          {errorText("cityId")}
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("contractor")}</span>
          <select
            value={form.contractorId}
            onChange={(e) => update({ contractorId: e.target.value })}
            className={field}
            {...invalid("contractorId")}
          >
            <option value="">{t("noContractor")}</option>
            {contractors
              .filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name[locale]}
                </option>
              ))}
          </select>
          {errorText("contractorId")}
        </label>
        <p className="text-xs text-muted-foreground">{t("codeForGood")}</p>
        <Button type="submit" size="touch" disabled={saving}>
          {t("create")}
        </Button>
      </form>
    </Drawer>
  );
}
