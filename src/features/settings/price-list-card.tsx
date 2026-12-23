"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { offeredServices, stepsInForce, type PriceList } from "@/features/quote/price-list";
import { usePriceList } from "@/features/quote/price-list-context";
import { useActivePriceStep } from "@/features/quote/use-active-price-step";
import { usePriceLabel } from "@/features/quote/use-price-label";
import type { Locale } from "@/i18n/config";
import { formatMoneyShort } from "@/lib/format";
import { cn } from "@/lib/utils";
import { formatBp } from "./company-logic";
import { savePriceListAction } from "./price-list-actions";
import {
  changedFields,
  parsePriceDraft,
  priceDraftFrom,
  priceRowsFrom,
  type PriceChange,
  type PriceDraft,
  type PriceErrors,
} from "./price-list-logic";

const th =
  "px-2 py-2.5 text-left text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase";
const td = "border-t border-border px-2 py-2.5 align-top";
const inputClass =
  "min-h-11 w-24 rounded-md border border-input bg-card px-2 text-right text-base text-ink tabular-nums md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";

/**
 * «Прайс-лист» of Settings → «Компания». Everyone with Settings reads the offered services with
 * their base and B2B prices and the price steps in force. With the database (`onServer`) the owner
 * presses «Изменить цены» to change prices, the consumables estimate and whether a service is
 * offered (B-48b); the page then reloads the list from the server.
 */
export function PriceListCard({ canEdit, onServer }: { canEdit: boolean; onServer: boolean }) {
  const t = useTranslations("companySettings.prices");
  const tSteps = useTranslations("quote.priceSteps");
  const locale = useLocale() as Locale;
  const [weekStep] = useActivePriceStep();
  const list = usePriceList();
  const priceLabel = usePriceLabel(formatMoneyShort);
  const [editing, setEditing] = useState(false);
  const editable = canEdit && onServer;
  const offSale = editable ? list.services.filter((s) => s.inactive) : [];

  return (
    <Card className="gap-3 p-4" data-testid="company-prices">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("title")}</h2>
        {editable && !editing && (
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
      {editing ? (
        <PriceListForm list={list} onDone={() => setEditing(false)} />
      ) : (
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
                <th scope="col" className={cn(th, editable ? "text-right" : "pr-0 text-right")}>
                  {t("b2b")}
                </th>
                {editable && (
                  <th scope="col" className={cn(th, "pr-0 text-right")}>
                    {t("consumables")}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {offeredServices(list).map((s) => (
                <tr key={s.id}>
                  <th scope="row" className={cn(td, "pl-0 text-left font-normal")}>
                    {s.name[locale]}
                  </th>
                  <td className={cn(td, "text-right whitespace-nowrap tabular-nums")}>
                    {priceLabel(s, s.basePriceCents)}
                  </td>
                  <td className={cn(td, editable ? "" : "pr-0", "text-right whitespace-nowrap tabular-nums")}>
                    {priceLabel(s, s.b2bPriceCents)}
                  </td>
                  {editable && (
                    <td className={cn(td, "pr-0 text-right whitespace-nowrap tabular-nums")}>
                      {s.consumablesCents === 0 ? (
                        <span className="text-warning">{t("notCounted")}</span>
                      ) : (
                        priceLabel(s, s.consumablesCents)
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {offSale.length > 0 && !editing && (
        <p className="text-[12.5px] text-muted-foreground" data-testid="company-prices-off-sale">
          {t("offSale", { names: offSale.map((s) => s.name[locale]).join(", ") })}
        </p>
      )}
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
        <p className="text-[12.5px] text-muted-foreground">{t(onServer ? "noteServer" : "note")}</p>
      </div>
    </Card>
  );
}

function PriceListForm({ list, onDone }: { list: PriceList; onDone: () => void }) {
  const t = useTranslations("companySettings.prices");
  const tErrors = useTranslations("companySettings.errors");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [rows] = useState(() => priceRowsFrom(list));
  const [draft, setDraft] = useState<PriceDraft>(() => priceDraftFrom(rows));
  const [errors, setErrors] = useState<PriceErrors>({});
  const [saving, setSaving] = useState(false);
  const nameOf = (code: string) => list.services.find((s) => s.id === code)?.name[locale] ?? code;

  const describe = (c: PriceChange) =>
    `${nameOf(c.code)}: ${changedFields(c)
      .map((f) =>
        f === "active"
          ? t(c.to.active ? "changeOnSale" : "changeOffSale")
          : t("changeLine", {
              field: t(f),
              from: formatMoneyShort(
                f === "base"
                  ? c.from.basePriceCents
                  : f === "b2b"
                    ? c.from.b2bPriceCents
                    : c.from.consumablesCents,
              ),
              to: formatMoneyShort(
                f === "base" ? c.to.basePriceCents : f === "b2b" ? c.to.b2bPriceCents : c.to.consumablesCents,
              ),
            }),
      )
      .join(", ")}`;

  const set = (code: string, field: "base" | "b2b" | "consumables" | "active", value: string | boolean) => {
    setDraft((d) => ({ ...d, [code]: { ...d[code]!, [field]: value } }));
    if (errors[`${code}.${field}`] || errors.list)
      setErrors((current) => {
        const next = { ...current };
        delete next[`${code}.${field}`];
        delete next.list;
        return next;
      });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const parsed = parsePriceDraft(rows, draft);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    if (parsed.changes.length === 0) {
      toast(t("unchanged"));
      onDone();
      return;
    }
    setSaving(true);
    try {
      const result = await savePriceListAction(parsed.changes);
      if (result.status === "ok") {
        toast.success(t("saved", { count: result.changes.length }), {
          description: result.changes.map(describe).join(" · "),
        });
        onDone();
        router.refresh();
      } else if (result.status === "unchanged") {
        toast(t("unchanged"));
        onDone();
      } else if (result.status === "stale") {
        toast.error(t("saveFailed.stale"));
        onDone();
        router.refresh();
      } else if (result.status === "last_service") setErrors({ list: "lastService" });
      else toast.error(t(`saveFailed.${result.status}`));
    } catch {
      toast.error(t("saveFailed.error"));
    } finally {
      setSaving(false);
    }
  };

  const errorText = (key: string) => {
    const e = errors[key];
    if (!e) return null;
    return (
      <span id={`price-${key}-error`} className="block text-[12px] font-normal text-destructive">
        {e === "lastService" ? t("lastService") : tErrors(e)}
      </span>
    );
  };

  const amount = (code: string, field: "base" | "b2b" | "consumables", label: string) => {
    const key = `${code}.${field}`;
    return (
      <td className={cn(td, "text-right")}>
        <input
          className={inputClass}
          inputMode="decimal"
          aria-label={`${label}: ${nameOf(code)}`}
          value={draft[code]![field]}
          onChange={(e) => set(code, field, e.target.value)}
          aria-invalid={errors[key] ? true : undefined}
          aria-describedby={errors[key] ? `price-${key}-error` : undefined}
        />
        {errorText(key)}
      </td>
    );
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="company-prices-form">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-[13px]">
          <thead>
            <tr>
              <th scope="col" className={cn(th, "pl-0")}>
                {t("service")}
              </th>
              <th scope="col" className={cn(th, "text-right")}>
                {t("base")}, R$
              </th>
              <th scope="col" className={cn(th, "text-right")}>
                {t("b2b")}, R$
              </th>
              <th scope="col" className={cn(th, "text-right")}>
                {t("consumables")}, R$
              </th>
              <th scope="col" className={cn(th, "pr-0 text-center")}>
                {t("active")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code} className={draft[row.code]!.active ? undefined : "text-muted-foreground"}>
                <th scope="row" className={cn(td, "pl-0 text-left font-normal")}>
                  {nameOf(row.code)}
                  {list.services.find((s) => s.id === row.code)?.perSquareMeter && (
                    <span className="block text-[12px] text-muted-foreground">{t("perSquareMeter")}</span>
                  )}
                </th>
                {amount(row.code, "base", t("base"))}
                {amount(row.code, "b2b", t("b2b"))}
                {amount(row.code, "consumables", t("consumables"))}
                <td className={cn(td, "pr-0 text-center")}>
                  <input
                    type="checkbox"
                    className="size-5 accent-primary"
                    aria-label={`${t("active")}: ${nameOf(row.code)}`}
                    checked={draft[row.code]!.active}
                    onChange={(e) => set(row.code, "active", e.target.checked)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {errorText("list")}
      <p className="text-[12.5px] text-muted-foreground">{t("editNote")}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={saving}>
          {t("save")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onDone}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
