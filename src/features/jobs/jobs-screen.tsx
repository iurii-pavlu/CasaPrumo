"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { inCity, useCityFilter } from "@/components/shell/city-filter";
import { DiscussButton } from "@/components/shell/discuss-button";
import { usePlainView } from "@/components/shell/plain-view";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company } from "@/demo/company";
import { formatDayParts } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { DayList } from "./day-list";
import { JobsTable } from "./jobs-table";
import { accessPending, freeSlotsOn, jobsOn, weekDays, weekLoad } from "./logic";
import { useJobs } from "./use-jobs";
import { installers, WeekGrid } from "./week-grid";

const tabIds = ["schedule", "stock"] as const;
type TabId = (typeof tabIds)[number];

/** Jobs (S-11): week load, schedule grid on desktop, day list on phones. */
export function JobsScreen() {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [city] = useCityFilter();
  const [plainView] = usePlainView();
  const { jobs } = useJobs();
  const days = weekDays();
  const [day, setDay] = useState(days.includes(company.today) ? company.today : days[0]);

  const tabParam = params.get("tab");
  const tab: TabId = tabParam === "stock" ? "stock" : "schedule";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "schedule") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const visible = jobs.filter((j) => inCity(city, j.cityId));
  const load = weekLoad(jobs, installers.length, days);
  const today = jobsOn(jobs, company.today);
  const awaiting = jobs.filter((j) => j.status === "awaiting_pix");
  const pending = accessPending(jobs);
  const freeOn = (d: string) => installers.reduce((s, p) => s + freeSlotsOn(jobs, p.id, d), 0);

  const kpis = [
    {
      id: "load",
      label: t("kpi.load"),
      value: `${load.percent}%`,
      sub: t("kpi.loadSub", { booked: load.booked, total: load.total }),
    },
    {
      id: "today",
      label: t("kpi.today"),
      value: String(today.length),
      sub: t("kpi.todaySub", {
        paid: today.filter((j) => j.status === "paid").length,
        inProgress: today.filter((j) => j.status === "in_progress").length,
      }),
    },
    {
      id: "pix",
      label: t("kpi.awaitingPix"),
      value: formatMoneyWhole(awaiting.reduce((s, j) => s + j.amountCents, 0)),
      sub: t("kpi.awaitingPixSub", { count: awaiting.length }),
    },
    {
      id: "access",
      label: t("kpi.access"),
      value: String(pending.length),
      sub: t("kpi.accessSub"),
    },
  ];

  const from = formatDayParts(days[0], locale).date;
  const to = formatDayParts(days.at(-1) ?? days[0], locale).date;

  const skeleton = (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <SkeletonBlock key={i} className="h-20" />
        ))}
      </div>
      <SkeletonBlock className="h-72" />
    </div>
  );

  return (
    <ScreenState
      skeleton={skeleton}
      isEmpty={jobs.length === 0}
      empty={{ text: t("empty"), action: { label: t("emptyAction"), onClick: () => router.push("/orders") } }}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-4" data-testid="jobs-screen">
        {city !== "all" && <p className="-mb-2 text-xs text-muted-foreground">{t("kpi.allCities")}</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {kpis.map((k) => (
            <div key={k.id} className="group relative" data-testid={`jobs-kpi-${k.id}`}>
              <KpiTile label={k.label} value={k.value} sub={k.sub} className="h-full" />
              <DiscussButton
                topic={k.label}
                className="absolute top-2 right-2 hidden opacity-0 group-hover:opacity-100 focus-visible:opacity-100 md:inline-flex"
              />
            </div>
          ))}
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList variant="line" className="-mx-1 max-w-full justify-start overflow-x-auto">
              {tabIds.map((id) => (
                <TabsTrigger key={id} value={id} className="min-h-11 flex-none px-2">
                  {t(`tabs.${id}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            {tab === "schedule" && (
              <span className="text-sm text-ink-soft" data-testid="jobs-week">
                {t("week", { from, to })}
              </span>
            )}
          </div>

          <TabsContent value="schedule" className="mt-2">
            {plainView ? (
              <JobsTable jobs={visible} />
            ) : (
              <>
                <div className="hidden lg:block">
                  <WeekGrid jobs={visible} allJobs={jobs} days={days} />
                </div>
                <div className="lg:hidden">
                  <DayList jobs={visible} days={days} day={day} onDayChange={setDay} freeOn={freeOn} />
                </div>
              </>
            )}
          </TabsContent>
          <TabsContent value="stock" className="mt-2">
            <Card className="items-start gap-2 p-4" data-testid="stock-soon">
              <p className="text-sm text-muted-foreground">{t("stockSoon")}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setTab("schedule")}>
                  {t("backToSchedule")}
                </Button>
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/m/estoque">{t("tabs.stock")} →</Link>
                </Button>
              </div>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </ScreenState>
  );
}
