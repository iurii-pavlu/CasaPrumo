"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Navigation } from "lucide-react";
import { VisitMap, type MapLine, type MapPin } from "@/components/map/visit-map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDayParts, isoDays } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { linkRange, pinColor, routeLinks, STOPS_PER_LINK, type RouteTarget } from "@/lib/visit-route";
import { AccessBadge } from "./access-badge";
import type { RouteStop } from "./data";
import { useWorkday } from "./workday-context";

/** Today and the seven days of the agenda. */
const DAYS = 8;

const targetOf = ({ id, target }: RouteStop): RouteTarget[] => (target ? [{ id, target }] : []);

/**
 * «Маршрут» (MAP-2): the visits of one day on the map and in a list, and one button that hands
 * the way to Google Maps. The list never waits for the map: it is in the page from the server.
 */
export function RouteView() {
  const t = useTranslations("installer.route");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const { data, state } = useWorkday();
  const days = isoDays(data.today, DAYS);
  // Today, or the next day with work when today has none.
  const [day, setDay] = useState(
    () => days.find((d) => data.route.some((stop) => stop.date === d)) ?? data.today,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { stops, pins, lines } = useMemo(() => {
    const stops = data.route
      .filter((stop) => stop.date === day)
      .map((stop, i) => {
        // The person's own visits of today move on with every step made on Today.
        const status = stop.leadName === null ? state.jobs[stop.id]?.status : undefined;
        const now: RouteStop["state"] = !status
          ? stop.state
          : status === "ready"
            ? "planned"
            : status === "running"
              ? "running"
              : "done";
        return { ...stop, state: now, n: i + 1 };
      });
    const onMap = stops.flatMap((stop) => (stop.point ? [{ ...stop, point: stop.point }] : []));
    const pins: MapPin[] = onMap.map((stop) => ({
      id: stop.id,
      point: stop.point,
      label: String(stop.n),
      color: pinColor(0),
      title: t("pin", {
        n: stop.n,
        time: stop.time,
        name: stop.clientFirstName,
        district: stop.district,
      }),
      faded: stop.state === "done",
    }));
    const lines: MapLine[] = [{ color: pinColor(0), points: onMap.map((stop) => stop.point) }];
    return { stops, pins, lines };
  }, [data.route, day, state.jobs, t]);

  const ahead = stops.filter((stop) => stop.state === "planned");
  const links = routeLinks(ahead.flatMap(targetOf));
  const numberOf = (id: string) => stops.find((stop) => stop.id === id)!.n;

  return (
    <>
      <div className="flex items-baseline justify-between">
        <h1 className="text-lg font-bold">{t("title")}</h1>
        <span className="text-xs text-muted-foreground" data-testid="route-count">
          {t("count", { count: stops.length })}
        </span>
      </div>

      <div
        role="group"
        aria-label={t("days")}
        className="-mx-3.5 flex shrink-0 gap-1.5 overflow-x-auto px-3.5 pb-1"
      >
        {days.map((d) => {
          const { weekday, date } = formatDayParts(d, locale);
          const count = data.route.filter((stop) => stop.date === d).length;
          return (
            <button
              key={d}
              type="button"
              aria-pressed={d === day}
              data-testid="route-day"
              onClick={() => {
                setDay(d);
                setSelectedId(null);
              }}
              className={cn(
                "flex min-h-14 min-w-[66px] shrink-0 flex-col items-center justify-center rounded-xl border px-2 text-[13px]",
                d === day ? "border-primary bg-primary text-white" : "border-border bg-card",
                d !== day && count === 0 && "text-muted-foreground",
              )}
            >
              <b className="font-semibold">{d === data.today ? t("today") : weekday}</b>
              <span className="text-xs">
                {date}
                {count > 0 && ` · ${count}`}
              </span>
            </button>
          );
        })}
      </div>

      {stops.length === 0 ? (
        <p className="px-1 py-6 text-center text-sm text-muted-foreground" data-testid="route-empty">
          {t("empty")}
        </p>
      ) : (
        <>
          {pins.length > 0 && (
            <>
              <VisitMap
                className="h-[280px] shrink-0"
                pins={pins}
                lines={lines}
                selectedId={selectedId}
                onSelect={setSelectedId}
              />
              {pins.length > 1 && <p className="px-1 text-xs text-muted-foreground">{t("straight")}</p>}
            </>
          )}

          {links.map((link, i) => (
            <Button
              key={link.ids[0]}
              asChild
              size="touch"
              variant={i === 0 ? "default" : "outline"}
              className="shrink-0"
            >
              <a href={link.href} target="_blank" rel="noreferrer" data-testid="route-navigate">
                <Navigation aria-hidden="true" />
                {links.length === 1 ? t("navigate") : t("navigatePart", { range: linkRange(link, numberOf) })}
              </a>
            </Button>
          ))}
          {links.length > 1 && (
            <p className="px-1 text-xs text-muted-foreground">
              {t("navigateParts", { max: STOPS_PER_LINK })}
            </p>
          )}
          {ahead.length === 0 && (
            <p className="px-1 text-sm text-muted-foreground" data-testid="route-done">
              {t("allDone")}
            </p>
          )}

          <ol className="flex flex-col gap-2">
            {stops.map((stop) => {
              const [own] = stop.state === "done" ? [] : routeLinks(targetOf(stop));
              return (
                <li
                  key={stop.id}
                  data-testid="route-stop"
                  data-state={stop.state}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl border bg-card px-3.5 py-3 text-[13px]",
                    stop.id === selectedId ? "border-primary ring-1 ring-primary" : "border-border",
                    stop.leadName !== null && "border-dashed",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      disabled={!stop.point}
                      aria-pressed={stop.id === selectedId}
                      aria-label={t("pin", {
                        n: stop.n,
                        time: stop.time,
                        name: stop.clientFirstName,
                        district: stop.district,
                      })}
                      onClick={() => setSelectedId(stop.id)}
                      className="-m-2 flex size-12 shrink-0 items-center justify-center"
                    >
                      <span
                        className={cn(
                          "flex size-7 items-center justify-center rounded-full text-[13px] font-bold text-white",
                          stop.state === "done" && "opacity-60",
                        )}
                        style={{ backgroundColor: pinColor(0) }}
                      >
                        {stop.n}
                      </span>
                    </button>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <b className="text-[15px] font-semibold">
                        {stop.time} · {stop.clientFirstName}
                      </b>
                      {stop.place && <span className="text-[14px]">{stop.place}</span>}
                      <span className="text-muted-foreground">
                        {[stop.district, tCities(stop.cityId)].filter(Boolean).join(", ")}
                      </span>
                      <span className="text-muted-foreground">{stop.summary}</span>
                      {stop.leadName !== null && (
                        <span className="text-muted-foreground">{t("lead", { lead: stop.leadName })}</span>
                      )}
                      {!stop.target ? (
                        <span className="font-semibold text-warning">{t("noAddress")}</span>
                      ) : (
                        !stop.point && <span className="text-muted-foreground">{t("noPoint")}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    {stop.state === "planned" ? (
                      <AccessBadge status={stop.accessStatus} />
                    ) : (
                      <Badge variant={stop.state === "done" ? "success" : "warning"}>
                        {t(`state.${stop.state}`)}
                      </Badge>
                    )}
                    {own && (
                      <a
                        href={own.href}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t("navigateOneLabel", { time: stop.time, name: stop.clientFirstName })}
                        className="inline-flex min-h-12 items-center gap-1.5 px-1 font-semibold text-primary"
                      >
                        <Navigation className="size-4" aria-hidden="true" />
                        {t("navigateOne")}
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </>
  );
}
