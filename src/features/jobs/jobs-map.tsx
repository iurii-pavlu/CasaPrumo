"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Navigation } from "lucide-react";
import { DayStrip } from "@/components/common/day-strip";
import { VisitMap, type MapLine, type MapPin } from "@/components/map/visit-map";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ScheduledJob } from "@/demo/jobs";
import type { Person } from "@/demo/types";
import { AccessBadge } from "@/features/installer/access-badge";
import { isoDays } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { linkRange, pinColor, routeLinks, type RouteTarget } from "@/lib/visit-route";
import { useInstallers, useJobsData } from "./jobs-context";
import { jobsOn } from "./logic";
import { JobStatusBadge } from "./parts";

/** Today and the next seven days, as on the installer's phone. */
const DAYS = 8;

interface Stop extends ScheduledJob {
  /** The visit's number in its installer's day. */
  n: number;
}

interface Route {
  installer: Person;
  color: string;
  stops: Stop[];
}

const finished = (job: ScheduledJob) => job.status === "awaiting_pix" || job.status === "paid";
const targetOf = ({ id, target }: ScheduledJob): RouteTarget[] => (target ? [{ id, target }] : []);

/**
 * «Карта» (MAP-3): where every installer goes on one day. A colour is an installer, a number is
 * the visit's place in that installer's day; the list says the same without the map.
 */
export function JobsMap({ jobs }: { jobs: readonly ScheduledJob[] }) {
  const t = useTranslations("jobs.map");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const { today, people } = useJobsData();
  const installers = useInstallers();
  const days = isoDays(today, DAYS);
  const [day, setDay] = useState(today);
  const [only, setOnly] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const routes = useMemo<Route[]>(
    () =>
      installers.map((installer, i) => ({
        installer,
        color: pinColor(i),
        stops: jobsOn(jobs, day, installer.id)
          .sort((a, b) => a.time.localeCompare(b.time))
          .map((job, k) => ({ ...job, n: k + 1 })),
      })),
    [installers, jobs, day],
  );
  const { shown, pins, lines } = useMemo(() => {
    const shown = routes.filter((r) => r.stops.length > 0 && (only === null || r.installer.id === only));
    const pins: MapPin[] = shown.flatMap(({ installer, color, stops }) =>
      stops.flatMap((stop) =>
        stop.point
          ? [
              {
                id: stop.id,
                point: stop.point,
                label: String(stop.n),
                color,
                title: t("pin", {
                  installer: installer.displayName[locale],
                  n: stop.n,
                  time: stop.time,
                  client: stop.clientFirstName,
                  district: stop.district,
                }),
                faded: finished(stop),
              },
            ]
          : [],
      ),
    );
    const lines: MapLine[] = shown.map(({ color, stops }) => ({
      color,
      points: stops.flatMap((stop) => (stop.point ? [stop.point] : [])),
    }));
    return { shown, pins, lines };
  }, [routes, only, locale, t]);

  const nameOf = (id: string) => people.find((p) => p.id === id)?.displayName[locale] ?? "";
  const chip = (active: boolean) =>
    cn(
      "inline-flex min-h-11 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium",
      active ? "border-primary bg-primary text-white" : "border-border bg-card",
    );

  return (
    <div className="flex flex-col gap-3" data-testid="jobs-map">
      <DayStrip
        days={days}
        today={today}
        todayLabel={t("today")}
        value={day}
        onChange={(d) => {
          setDay(d);
          setSelectedId(null);
        }}
        countOn={(d) => jobsOn(jobs, d).length}
        label={t("days")}
        testId="map-day"
      />
      {installers.length > 1 && (
        <div role="group" aria-label={t("installers")} className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={only === null}
            onClick={() => setOnly(null)}
            className={chip(only === null)}
          >
            {t("all")}
          </button>
          {routes.map(({ installer, color, stops }) => (
            <button
              key={installer.id}
              type="button"
              data-testid="map-installer"
              aria-pressed={only === installer.id}
              onClick={() => {
                setOnly(installer.id);
                setSelectedId(null);
              }}
              className={chip(only === installer.id)}
            >
              <span
                className="size-3 rounded-full border border-white"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              {installer.displayName[locale]} · {stops.length}
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <Card className="items-center p-6 text-sm text-muted-foreground" data-testid="map-empty">
          {t("empty")}
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          {pins.length > 0 && (
            <div className="flex flex-col gap-1.5 lg:sticky lg:top-4 lg:self-start">
              <VisitMap
                className="h-[320px] lg:h-[560px]"
                pins={pins}
                lines={lines}
                selectedId={selectedId}
                onSelect={setSelectedId}
              />
              <p className="px-1 text-xs text-muted-foreground">{t("straight")}</p>
            </div>
          )}
          <div className="flex flex-col gap-4">
            {shown.map(({ installer, color, stops }) => {
              const links = routeLinks(stops.filter((stop) => stop.status === "scheduled").flatMap(targetOf));
              const numberOf = (id: string) => stops.find((stop) => stop.id === id)!.n;
              const name = installer.displayName[locale];
              return (
                <section key={installer.id} className="flex flex-col gap-2" data-testid="map-route">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                      <span
                        className="size-3.5 rounded-full"
                        style={{ backgroundColor: color }}
                        aria-hidden="true"
                      />
                      {name}
                      <span className="text-[13px] font-normal text-muted-foreground">
                        {t("count", { count: stops.length })}
                      </span>
                    </h2>
                    <span className="flex flex-wrap gap-1.5">
                      {links.map((link) => {
                        const range = linkRange(link, numberOf);
                        return (
                          <Button key={link.ids[0]} asChild variant="outline" className="min-h-11">
                            <a
                              href={link.href}
                              target="_blank"
                              rel="noreferrer"
                              data-testid="map-navigate"
                              aria-label={t("navigateLabel", { name, range })}
                            >
                              <Navigation aria-hidden="true" />
                              {links.length === 1 ? t("navigate") : t("navigatePart", { range })}
                            </a>
                          </Button>
                        );
                      })}
                    </span>
                  </div>
                  <ol className="flex flex-col gap-2">
                    {stops.map((stop) => {
                      const helpers = (stop.team ?? [])
                        .filter((m) => m.userId !== stop.installerId)
                        .map((m) => nameOf(m.userId));
                      return (
                        <li
                          key={stop.id}
                          data-testid="map-stop"
                          className={cn(
                            "flex gap-2.5 rounded-xl border bg-card p-3 text-[13px]",
                            stop.id === selectedId ? "border-primary ring-1 ring-primary" : "border-border",
                          )}
                        >
                          <button
                            type="button"
                            disabled={!stop.point}
                            aria-pressed={stop.id === selectedId}
                            aria-label={t("pin", {
                              installer: name,
                              n: stop.n,
                              time: stop.time,
                              client: stop.clientFirstName,
                              district: stop.district,
                            })}
                            onClick={() => setSelectedId(stop.id)}
                            className="-m-2 flex size-12 shrink-0 items-center justify-center"
                          >
                            <span
                              className={cn(
                                "flex size-7 items-center justify-center rounded-full font-bold text-white",
                                finished(stop) && "opacity-60",
                              )}
                              style={{ backgroundColor: color }}
                            >
                              {stop.n}
                            </span>
                          </button>
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <Link
                              href={`/jobs/${stop.id}`}
                              className="text-[15px] font-semibold hover:text-primary hover:underline"
                            >
                              {stop.time} · {stop.clientFirstName}
                            </Link>
                            <span>{stop.title[locale]}</span>
                            <span className="text-muted-foreground">
                              {[stop.place, stop.district, tCities(stop.cityId)].filter(Boolean).join(", ")}
                            </span>
                            {helpers.length > 0 && (
                              <span className="text-muted-foreground">
                                {t("helping", { names: helpers.join(", ") })}
                              </span>
                            )}
                            {!stop.target ? (
                              <span className="font-semibold text-warning">{t("noAddress")}</span>
                            ) : (
                              !stop.point && <span className="text-muted-foreground">{t("noPoint")}</span>
                            )}
                            <span className="flex flex-wrap gap-1.5">
                              <JobStatusBadge status={stop.status} />
                              <AccessBadge status={stop.accessStatus} />
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
