"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DEFAULT_WORKING_HOURS, weekdays, type DayHours, type WorkingHours } from "@/lib/working-time";
import { saveWorkingHoursAction } from "./work-calendar-actions";
import {
  hoursDraftFrom,
  parseHoursDraft,
  type HoursChange,
  type HoursDraft,
  type HoursErrors,
} from "./work-calendar-logic";

const timeClass =
  "min-h-11 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 text-base text-ink tabular-nums md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";

/**
 * «Рабочие часы» of Settings → «Компания» (C-02). With the database (`hours` set) the owner edits
 * the week; everyone else, and the demo, reads it. Follow-ups and case answer times made after the
 * save use the new hours.
 */
export function HoursCard({ hours, canEdit }: { hours: WorkingHours | null; canEdit: boolean }) {
  const t = useTranslations("companySettings.hours");
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const shown = hours ?? DEFAULT_WORKING_HOURS;
  const label = (h: DayHours) => (h ? `${h.from}–${h.to}` : t("closed"));

  return (
    <Card className="gap-2 p-4" data-testid="company-hours">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("title")}</h2>
        {hours && canEdit && !editing && (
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
        <HoursForm
          hours={shown}
          onCancel={() => setEditing(false)}
          onSaved={(changes) => {
            toast.success(t("saved"), {
              description: changes
                .map((c) =>
                  t("changeLine", { day: t(`days.${c.day}`), from: label(c.from), to: label(c.to) }),
                )
                .join(" · "),
            });
            setEditing(false);
            router.refresh();
          }}
        />
      ) : (
        <dl className="text-[13px]">
          {weekdays.map((day) => (
            <div key={day} className="flex justify-between gap-3 py-1">
              <dt className="text-muted-foreground">{t(`days.${day}`)}</dt>
              <dd className="font-semibold tabular-nums">{label(shown[day])}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
    </Card>
  );
}

function HoursForm({
  hours,
  onCancel,
  onSaved,
}: {
  hours: WorkingHours;
  onCancel: () => void;
  onSaved: (changes: HoursChange[]) => void;
}) {
  const t = useTranslations("companySettings.hours");
  const tSettings = useTranslations("companySettings");
  const [draft, setDraft] = useState<HoursDraft>(() => hoursDraftFrom(hours));
  const [errors, setErrors] = useState<HoursErrors>({});
  const [saving, setSaving] = useState(false);

  const set = (day: (typeof weekdays)[number], patch: Partial<HoursDraft["mon"]>) => {
    setDraft((d) => ({ ...d, [day]: { ...d[day], ...patch } }));
    setErrors({});
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const parsed = parseHoursDraft(draft);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setSaving(true);
    try {
      const result = await saveWorkingHoursAction(draft);
      if (result.status === "ok") onSaved(result.changes);
      else if (result.status === "unchanged") {
        toast(tSettings("unchanged"));
        onCancel();
      } else if (result.status === "invalid") setErrors(result.errors);
      else toast.error(tSettings(`saveFailed.${result.status}`));
    } catch {
      toast.error(tSettings("saveFailed.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate data-testid="company-hours-form">
      {weekdays.map((day) => {
        const { open, from, to } = draft[day];
        const name = t(`days.${day}`);
        const error = errors[day];
        return (
          <div key={day} className="flex flex-col gap-1">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
              <label className="flex min-h-11 items-center gap-2 text-[13.5px] font-semibold sm:w-40 md:min-h-9">
                <input
                  type="checkbox"
                  className="size-5 accent-primary"
                  checked={open}
                  onChange={(e) => set(day, { open: e.target.checked })}
                />
                {name}
              </label>
              {open ? (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {(["from", "to"] as const).map((key) => (
                    <input
                      key={key}
                      type="time"
                      className={timeClass}
                      aria-label={t(key, { day: name })}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? `hours-${day}-error` : undefined}
                      value={key === "from" ? from : to}
                      onChange={(e) => set(day, { [key]: e.target.value })}
                    />
                  ))}
                </div>
              ) : (
                <span className="text-[13px] text-muted-foreground">{t("closed")}</span>
              )}
            </div>
            {error && (
              <span id={`hours-${day}-error`} className="text-[12.5px] text-destructive">
                {t(`errors.${error}`)}
              </span>
            )}
          </div>
        );
      })}
      {errors.week && (
        <p className="text-[12.5px] text-destructive" role="alert">
          {t(`errors.${errors.week}`)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={saving}>
          {tSettings("save")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
