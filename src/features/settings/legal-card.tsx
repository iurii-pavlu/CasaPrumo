"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { legalData } from "@/demo/company-settings";
import { payModels, taxRule } from "@/demo/finance";
import { pricingSettings } from "@/demo/pricing";
import { formatCnpj } from "@/lib/cnpj";
import { formatDate } from "@/lib/dates";
import { formatBp } from "./company-logic";
import { saveCompanyLegalAction } from "./legal-actions";
import {
  legalDraftFrom,
  legalFields,
  type CompanyLegal,
  type LegalChange,
  type LegalDraft,
  type LegalErrors,
  type LegalField,
} from "./legal-logic";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";
const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-t border-border py-2 first:border-t-0 sm:flex-row sm:justify-between sm:gap-4">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-[13.5px] font-semibold break-words sm:text-right">{children}</dd>
    </div>
  );
}

/** The label of each field; `city` keeps its earlier wording «Город регистрации». */
const labelKey = {
  tradeName: "tradeName",
  legalName: "legalName",
  cnpj: "cnpj",
  phone: "phone",
  email: "email",
  city: "baseCity",
} as const satisfies Record<LegalField, string>;

/**
 * «Реквизиты» of Settings → «Компания». With the database (`legal` set) the owner edits the legal
 * data printed on the client's quote PDF (B-48a); everyone else reads it. In the demo it shows the
 * invented demo data, read-only. The time zone, tax regime and pay model rows link to where they
 * are kept.
 */
export function LegalCard({ legal, canEdit }: { legal: CompanyLegal | null; canEdit: boolean }) {
  const t = useTranslations("companySettings.legal");
  const installer = payModels.find((p) => p.personId === "installer-1");
  const [saved, setSaved] = useState<CompanyLegal | null>(legal);
  const [editing, setEditing] = useState(false);

  const empty = <span className="font-normal text-muted-foreground">{t("notSet")}</span>;
  const value = (field: LegalField) => {
    const v = saved?.[field];
    if (!v) return empty;
    return field === "cnpj" ? formatCnpj(v) : v;
  };

  return (
    <Card className="gap-2 p-4" data-testid="company-legal">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("title")}</h2>
        {saved && canEdit && !editing && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 md:min-h-9"
            onClick={() => setEditing(true)}
          >
            {t("edit")}
          </Button>
        )}
      </div>
      {saved && editing ? (
        <LegalForm
          legal={saved}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            setSaved(next);
            setEditing(false);
          }}
        />
      ) : (
        <dl>
          {saved ? (
            legalFields.map((field) => (
              <Row key={field} label={t(labelKey[field])}>
                {value(field)}
              </Row>
            ))
          ) : (
            <>
              <Row label={t("tradeName")}>{legalData.tradeName}</Row>
              <Row label={t("legalName")}>{legalData.legalName}</Row>
              <Row label={t("cnpj")}>{legalData.cnpjMasked}</Row>
              <Row label={t("baseCity")}>{legalData.baseCity}</Row>
            </>
          )}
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
      )}
      <p className="text-[12.5px] text-muted-foreground">{t(saved ? "noteServer" : "note")}</p>
    </Card>
  );
}

function LegalForm({
  legal,
  onCancel,
  onSaved,
}: {
  legal: CompanyLegal;
  onCancel: () => void;
  onSaved: (legal: CompanyLegal) => void;
}) {
  const t = useTranslations("companySettings.legal");
  const [draft, setDraft] = useState<LegalDraft>(() => legalDraftFrom(legal));
  const [errors, setErrors] = useState<LegalErrors>({});
  const [saving, setSaving] = useState(false);

  const describe = (c: LegalChange) =>
    t("changeLine", { field: t(labelKey[c.field]), from: c.from ?? "—", to: c.to ?? "—" });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const result = await saveCompanyLegalAction(draft);
      if (result.status === "ok") {
        toast.success(t("saved"), { description: result.changes.map(describe).join(" · ") });
        onSaved(result.legal);
      } else if (result.status === "unchanged") {
        toast(t("unchanged"));
        onCancel();
      } else if (result.status === "invalid") setErrors(result.errors);
      else toast.error(t(`saveFailed.${result.status}`));
    } catch {
      toast.error(t("saveFailed.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="company-legal-form">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        {legalFields.map((field) => (
          <label key={field} className={labelClass}>
            {t(labelKey[field])}
            <input
              className={fieldClass}
              name={field}
              value={draft[field]}
              inputMode={field === "email" ? "email" : field === "phone" ? "tel" : "text"}
              autoComplete="off"
              aria-invalid={errors[field] ? true : undefined}
              aria-describedby={errors[field] ? `legal-${field}-error` : undefined}
              onChange={(e) => {
                const text = e.target.value;
                setDraft((d) => ({ ...d, [field]: text }));
                if (errors[field])
                  setErrors((current) => {
                    const next = { ...current };
                    delete next[field];
                    return next;
                  });
              }}
            />
            {field === "cnpj" && !errors.cnpj && (
              <span className="text-[12px] font-normal text-muted-foreground">{t("cnpjHint")}</span>
            )}
            {errors[field] && (
              <span id={`legal-${field}-error`} className="text-[12.5px] font-normal text-destructive">
                {t(`errors.${errors[field]}`)}
              </span>
            )}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={saving}>
          {t("save")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
