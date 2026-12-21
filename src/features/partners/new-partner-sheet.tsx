"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { cities } from "@/demo/company";
import { partnerTypes, type PartnerType } from "@/demo/partners";
import type { CityId } from "@/demo/types";
import { cn } from "@/lib/utils";
import { validatePartner, type NewPartnerError, type NewPartnerForm } from "./logic";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCityId: CityId;
  /** Owner only: commission and B2B prices (`canEditPartnerTerms`). */
  canSetTerms: boolean;
  /** Resolves true when the partner was saved: only then does the sheet close and clear. */
  onSave: (form: NewPartnerForm) => Promise<boolean>;
  /** Saved on the server (B-42b): the "this browser only" hint goes. */
  onServer?: boolean;
}

const activeCities = cities.filter((c) => c.status === "active").map((c) => c.id);

const emptyForm = (cityId: CityId): NewPartnerForm => ({
  name: "",
  type: "designer",
  cityId,
  contactName: "",
  phone: "",
  commission: "",
  note: "",
});

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

/** "+ Партнёр" (S-19): a new partner enters as a prospect. */
export function NewPartnerSheet({
  open,
  onOpenChange,
  defaultCityId,
  canSetTerms,
  onSave,
  onServer = false,
}: Props) {
  const t = useTranslations("partners.form");
  const tTypes = useTranslations("partners.types");
  const tCities = useTranslations("cities");
  const [form, setForm] = useState<NewPartnerForm>(() => emptyForm(defaultCityId));
  const [errors, setErrors] = useState<NewPartnerError[]>([]);

  const update = (patch: Partial<NewPartnerForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => e.filter((k) => !(k in patch)));
  };

  const close = (next: boolean) => {
    if (!next) {
      setForm(emptyForm(defaultCityId));
      setErrors([]);
    }
    onOpenChange(next);
  };

  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const found = validatePartner(form);
    setErrors(found);
    if (found.length) return;
    setSaving(true);
    try {
      if (await onSave(canSetTerms ? form : { ...form, commission: "" })) close(false);
    } finally {
      setSaving(false);
    }
  };

  const errorText = (k: NewPartnerError) =>
    errors.includes(k) ? (
      <span className="text-xs text-destructive" id={`partner-${k}-error`}>
        {t(`errors.${k}`)}
      </span>
    ) : null;
  const invalid = (k: NewPartnerError) =>
    errors.includes(k) ? { "aria-invalid": true, "aria-describedby": `partner-${k}-error` } : {};

  return (
    <Drawer open={open} onOpenChange={close} title={t("title")} description={t("description")}>
      <form
        className="flex flex-col gap-3 text-[13px]"
        onSubmit={(e) => void submit(e)}
        noValidate
        data-testid="new-partner-form"
      >
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("name")}</span>
          <input
            value={form.name}
            onChange={(e) => update({ name: e.target.value })}
            autoComplete="off"
            className={field}
            {...invalid("name")}
          />
          {errorText("name")}
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("type")}</span>
            <select
              value={form.type}
              onChange={(e) => update({ type: e.target.value as PartnerType })}
              className={field}
            >
              {partnerTypes.map((id) => (
                <option key={id} value={id}>
                  {tTypes(id)}
                </option>
              ))}
            </select>
          </label>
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
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("contactName")}</span>
            <input
              value={form.contactName}
              onChange={(e) => update({ contactName: e.target.value })}
              autoComplete="off"
              className={field}
              {...invalid("contactName")}
            />
            {errorText("contactName")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("phone")}</span>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={form.phone}
              onChange={(e) => update({ phone: e.target.value })}
              placeholder="(47) 3····-····"
              className={field}
              {...invalid("phone")}
            />
            {errorText("phone")}
          </label>
        </div>

        {canSetTerms ? (
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("commission")}</span>
            <input
              inputMode="decimal"
              autoComplete="off"
              value={form.commission}
              onChange={(e) => update({ commission: e.target.value })}
              placeholder="10"
              className={field}
              {...invalid("commission")}
            />
            {errorText("commission") ?? (
              <span className="text-xs text-muted-foreground">{t("commissionHint")}</span>
            )}
          </label>
        ) : (
          <p
            className="rounded-md bg-surface px-2 py-1.5 text-xs text-ink-soft"
            data-testid="terms-owner-only"
          >
            {t("termsOwnerOnly")}
          </p>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("note")}</span>
          <textarea
            value={form.note}
            onChange={(e) => update({ note: e.target.value })}
            rows={2}
            placeholder={t("notePlaceholder")}
            className={cn(field, "py-2")}
          />
        </label>

        {!onServer && <p className="text-xs text-muted-foreground">{t("prospectHint")}</p>}
        <Button type="submit" size="touch" disabled={saving}>
          {t("save")}
        </Button>
      </form>
    </Drawer>
  );
}
