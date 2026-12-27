"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Locale } from "@/i18n/config";
import { formatDate, formatDayParts } from "@/lib/dates";
import {
  HOLIDAY_NAME_MAX,
  listedHolidays,
  missingHolidayYear,
  type HolidayChange,
  type HolidayChangeError,
  type HolidaySettings,
  type ListedHoliday,
} from "@/lib/holidays";
import { cn } from "@/lib/utils";
import { travelCities } from "./company-logic";
import { changeHolidaysAction } from "./work-calendar-actions";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";
const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";

/** The field of the form an error belongs to. */
const errorField: Partial<Record<HolidayChangeError, "date" | "name" | "scope">> = {
  date: "date",
  past: "date",
  exists: "date",
  name: "name",
  scope: "scope",
};

/**
 * «Праздники» of Settings → «Компания» (C-02): the official days ahead and the owner's own. Each
 * tap is saved at once and journalled: work on an official day or not, add a day, remove an added
 * one. Read-only for everyone but the owner, and in the demo.
 */
export function HolidaysCard({
  holidays,
  today,
  canEdit,
}: {
  holidays: HolidaySettings;
  today: string;
  canEdit: boolean;
}) {
  const t = useTranslations("companySettings.holidays");
  const tSettings = useTranslations("companySettings");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  const scopeName = (scope: string) =>
    scope === "BR" || scope === "SC" ? t(`scopes.${scope}`) : tCities(scope as Parameters<typeof tCities>[0]);

  /** Saves one change; the refusal of the list, or null. */
  const change = async (next: HolidayChange, done: string): Promise<HolidayChangeError | null> => {
    if (busy) return null;
    setBusy(true);
    try {
      const result = await changeHolidaysAction(next);
      if (result.status === "invalid") return result.error;
      if (result.status === "ok") {
        toast.success(done);
        setAdding(false);
        router.refresh();
      } else if (result.status === "unchanged") toast(tSettings("unchanged"));
      else toast.error(tSettings(`saveFailed.${result.status}`));
    } catch {
      toast.error(tSettings("saveFailed.error"));
    } finally {
      setBusy(false);
    }
    return null;
  };
  /** A tap on a row: another window may have changed it meanwhile, so the list is read again. */
  const tap = async (next: HolidayChange, done: string) => {
    const error = await change(next, done);
    if (error) {
      toast.error(t(`errors.${error}`));
      router.refresh();
    }
  };

  const ahead = listedHolidays(holidays).filter((h) => h.date >= today);
  const missingYear = missingHolidayYear(today);

  const row = (h: ListedHoliday) => {
    const name = h.name[locale];
    const date = formatDate(h.date);
    return (
      <li
        key={h.id}
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border py-2 first:border-t-0"
        data-testid={`holiday-${h.id}`}
      >
        <div className="flex min-w-0 flex-col">
          <span className={cn("text-[13.5px] font-semibold", h.working && "text-muted-foreground")}>
            <span className="tabular-nums">{date}</span> {formatDayParts(h.date, locale).weekday} · {name}
          </span>
          <span className="text-[12.5px] text-muted-foreground">
            {scopeName(h.scope)} · {t(h.working ? "working" : "closed")}
          </span>
          {h.unconfirmed && !h.working && (
            <span className="text-[12.5px] text-warning">{t("unconfirmed")}</span>
          )}
        </div>
        {canEdit && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 md:min-h-9"
            disabled={busy}
            aria-label={
              h.official
                ? t(h.working ? "closeLabel" : "workLabel", { name, date })
                : t("removeLabel", { name, date })
            }
            onClick={() =>
              void (h.official
                ? tap(
                    { type: "work", id: h.id, working: !h.working },
                    t(h.working ? "closedAgain" : "worked"),
                  )
                : tap({ type: "remove", id: h.id }, t("removed")))
            }
          >
            {h.official ? t(h.working ? "close" : "work") : t("remove")}
          </Button>
        )}
      </li>
    );
  };

  return (
    <Card className="gap-2 p-4" data-testid="company-holidays">
      <h2 className="text-base font-semibold">{t("title")}</h2>
      <p className="text-[12.5px] text-muted-foreground">{t("lead")}</p>
      {missingYear && (
        <p className="text-[12.5px] text-warning">{t("missingYear", { year: String(missingYear) })}</p>
      )}
      <ul className="flex flex-col">{ahead.map(row)}</ul>
      {canEdit &&
        (adding ? (
          <AddDayForm
            today={today}
            busy={busy}
            onCancel={() => setAdding(false)}
            onAdd={(day) => change({ type: "add", ...day }, t("added"))}
          />
        ) : (
          <div>
            <Button type="button" variant="dashed" className="min-h-11" onClick={() => setAdding(true)}>
              {t("add")}
            </Button>
          </div>
        ))}
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
    </Card>
  );
}

function AddDayForm({
  today,
  busy,
  onCancel,
  onAdd,
}: {
  today: string;
  busy: boolean;
  onCancel: () => void;
  onAdd: (day: { date: string; scope: string; name: string }) => Promise<HolidayChangeError | null>;
}) {
  const t = useTranslations("companySettings.holidays");
  const tCities = useTranslations("cities");
  const [day, setDay] = useState({ date: "", scope: "all", name: "" });
  const [error, setError] = useState<HolidayChangeError | null>(null);
  const set = (patch: Partial<typeof day>) => {
    setDay((d) => ({ ...d, ...patch }));
    setError(null);
  };
  const field = error ? errorField[error] : undefined;
  const invalid = (name: "date" | "name" | "scope") => ({
    "aria-invalid": field === name ? true : undefined,
    "aria-describedby": field === name ? "holiday-add-error" : undefined,
  });

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border p-3"
      data-testid="holiday-add-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void onAdd(day).then(setError);
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          {t("date")}
          <input
            type="date"
            className={fieldClass}
            min={today}
            value={day.date}
            onChange={(e) => set({ date: e.target.value })}
            {...invalid("date")}
          />
        </label>
        <label className={labelClass}>
          {t("where")}
          <select
            className={fieldClass}
            value={day.scope}
            onChange={(e) => set({ scope: e.target.value })}
            {...invalid("scope")}
          >
            <option value="all">{tCities("all")}</option>
            {travelCities.map((city) => (
              <option key={city} value={city}>
                {tCities(city)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={labelClass}>
        {t("name")}
        <input
          className={fieldClass}
          maxLength={HOLIDAY_NAME_MAX}
          placeholder={t("namePlaceholder")}
          value={day.name}
          onChange={(e) => set({ name: e.target.value })}
          {...invalid("name")}
        />
      </label>
      {error && (
        <p id="holiday-add-error" className="text-[12.5px] text-destructive" role="alert">
          {t(`errors.${error}`)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={busy}>
          {t("addDay")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
