"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  measurementUnits,
  type MeasurementJobType,
  type MeasurementUnit,
  type StoredMeasurementTemplates,
} from "@/lib/measurements";
import { cn } from "@/lib/utils";
import { saveMeasurementTemplatesAction } from "./measurement-templates-actions";
import {
  moveField,
  nextFieldId,
  parseTemplatesDraft,
  templatesDraftFrom,
  typesWithErrors,
  type FieldDraft,
  type TemplateErrors,
  type TemplatesDraft,
} from "./measurement-templates-logic";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";
const labelClass = "flex min-w-0 flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";

/**
 * Settings → Компания → «Шаблоны замеров» (C-06, owner, database only): which fields are measured
 * for each job type, their names in both languages, their unit and their order.
 */
export function MeasurementTemplatesCard({ stored }: { stored: StoredMeasurementTemplates }) {
  const t = useTranslations("measurements.templates");
  const locale = useLocale();
  const router = useRouter();
  const [draft, setDraft] = useState<TemplatesDraft>(() => templatesDraftFrom(stored.templates));
  const [type, setType] = useState<MeasurementJobType>(measurementJobTypes[0]);
  const [errors, setErrors] = useState<TemplateErrors>({});
  const [pending, start] = useTransition();
  const fields = draft[type];

  /** The list changes; its errors are named by place, so they go until the next save. */
  const change = (next: FieldDraft[]) => {
    setDraft((d) => ({ ...d, [type]: next }));
    setErrors({});
  };
  const edit = (index: number, patch: Partial<FieldDraft>) =>
    change(fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));

  const showErrors = (found: TemplateErrors) => {
    setErrors(found);
    const types = typesWithErrors(found);
    if (types.length === 0) return;
    if (!types.includes(type)) setType(types[0]);
    toast.error(t("checkFields", { types: types.map((x) => t(`jobTypes.${x}`)).join(", ") }));
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseTemplatesDraft(draft);
    if ("errors" in parsed) {
      showErrors(parsed.errors);
      return;
    }
    setErrors({});
    start(async () => {
      const result = await saveMeasurementTemplatesAction(draft, stored.version);
      if (result.status === "ok") {
        toast.success(t("saved"));
        router.refresh();
      } else if (result.status === "invalid") showErrors(result.errors);
      else if (result.status === "unchanged") toast(t("unchanged"));
      else if (result.status === "stale") toast.error(t("stale"));
      else
        toast.error(
          t(result.status === "forbidden" || result.status === "signed_out" ? "forbidden" : "failed"),
        );
    });
  };

  const label = (index: number, name: "labelRu" | "labelPt") => {
    const key = `${type}.${index}.${name}`;
    const id = `measurement-${type}-${index}-${name}-error`;
    return (
      <label className={labelClass}>
        {t(name)}
        <input
          className={fieldClass}
          value={fields[index][name]}
          onChange={(e) => edit(index, { [name]: e.target.value })}
          aria-invalid={errors[key] ? true : undefined}
          aria-describedby={errors[key] ? id : undefined}
        />
        {errors[key] && (
          <span id={id} className="text-[12.5px] font-normal text-destructive">
            {t(`errors.${errors[key]}`)}
          </span>
        )}
      </label>
    );
  };

  return (
    <Card className="gap-4 p-4" data-testid="company-measurements">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("title")}</CardLabel>
        <p className="text-[12.5px] text-ink-soft">{t("note")}</p>
        {stored.version === 0 && <p className="text-[12.5px] text-warning">{t("notSaved")}</p>}
      </div>
      <form className="flex flex-col gap-4" onSubmit={save} noValidate>
        <div role="group" aria-label={t("typesLabel")} className="flex flex-wrap gap-2">
          {measurementJobTypes.map((x) => (
            <Button
              key={x}
              type="button"
              variant={x === type ? "default" : "outline"}
              aria-pressed={x === type}
              className="min-h-11 md:min-h-9"
              onClick={() => setType(x)}
            >
              {t(`jobTypes.${x}`)}
            </Button>
          ))}
        </div>

        <ol className="flex flex-col gap-3">
          {fields.map((f, i) => {
            const name = (locale === "ru" ? f.labelRu : f.labelPt).trim() || t("unnamed", { number: i + 1 });
            return (
              <li
                key={f.id}
                className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border border-border p-2.5 md:grid-cols-2"
                data-testid="measurement-field"
              >
                {label(i, "labelRu")}
                {label(i, "labelPt")}
                <div className="flex items-end justify-between gap-2 md:col-span-2">
                  <label className={cn(labelClass, "w-24")}>
                    {t("unit")}
                    <select
                      className={fieldClass}
                      value={f.unit}
                      onChange={(e) => edit(i, { unit: e.target.value as MeasurementUnit })}
                    >
                      {measurementUnits.map((u) => (
                        <option key={u} value={u}>
                          {t(`units.${u}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 md:size-9"
                      aria-label={t("up", { name })}
                      disabled={i === 0}
                      onClick={() => change(moveField(fields, i, -1))}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 md:size-9"
                      aria-label={t("down", { name })}
                      disabled={i === fields.length - 1}
                      onClick={() => change(moveField(fields, i, 1))}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 text-destructive hover:text-destructive md:size-9"
                      aria-label={t("remove", { name })}
                      onClick={() => change(fields.filter((_, j) => j !== i))}
                    >
                      <X />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        {errors[type] && <p className="text-[12.5px] text-destructive">{t(`errors.${errors[type]}`)}</p>}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 md:min-h-9"
            disabled={fields.length >= MEASUREMENT_LIMITS.maxFields}
            onClick={() =>
              change([...fields, { id: nextFieldId(fields), key: "", labelRu: "", labelPt: "", unit: "cm" }])
            }
          >
            {t("add")}
          </Button>
          <Button type="submit" className="min-h-11 md:min-h-9" disabled={pending}>
            {t("save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
