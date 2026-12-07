"use client";

import { useLocale, useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import { company } from "@/demo/company";
import { installerAgenda } from "@/demo/installer";
import { formatDayParts } from "@/lib/dates";
import { AccessBadge } from "./access-badge";

/** Next 7 days after today, grouped by day; days off are shown too (S-28 Agenda). */
function nextDays(fromIso: string, count: number): string[] {
  const [y, m, d] = fromIso.slice(0, 10).split("-").map(Number);
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d + i + 1)).toISOString().slice(0, 10),
  );
}

export function AgendaView() {
  const t = useTranslations("installer.agenda");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const days = nextDays(company.today, 7);

  return (
    <>
      <div className="flex items-baseline justify-between">
        <h1 className="text-lg font-bold">{t("title")}</h1>
        <span className="text-xs text-muted-foreground">{t("count", { count: installerAgenda.length })}</span>
      </div>
      {days.map((day) => {
        const { weekday, date } = formatDayParts(day, locale);
        const jobs = installerAgenda.filter((j) => j.date === day);
        return (
          <section key={day} className="flex flex-col gap-1.5" data-testid="agenda-day">
            <CardLabel>
              {weekday} · {date}
            </CardLabel>
            {jobs.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">{t("dayOff")}</p>
            ) : (
              jobs.map((job) => (
                <Card key={job.id} className="flex-row items-center justify-between gap-3 p-3">
                  <div className="flex min-w-0 flex-col">
                    <b className="text-[15px]">
                      {job.time} · {job.summary}
                    </b>
                    <span className="text-[13px] text-muted-foreground">
                      {job.district}, {tCities(job.cityId)}
                    </span>
                  </div>
                  <AccessBadge status={job.accessStatus} />
                </Card>
              ))
            )}
          </section>
        );
      })}
    </>
  );
}
