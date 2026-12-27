"use client";

import { useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { usePlainView } from "@/components/shell/plain-view";
import { Card, CardLabel } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { How } from "./how-counted";
import { MIN_N, MIN_N_CHANNEL, pct, scaleY } from "./logic";
import { useMetricsData } from "./metrics-context";

/** The chart's range: 10–50 % as in the mockup, widened in steps of 10 to fit the data. */
function rangeOf(values: readonly number[]): { min: number; max: number } {
  return {
    min: Math.min(10, ...values.map((v) => Math.floor(v / 10) * 10)),
    max: Math.max(50, ...values.map((v) => Math.ceil(v / 10) * 10)),
  };
}

/** "+7", "−3", "0". */
function signed(pp: number): string {
  return pp > 0 ? `+${pp}` : pp < 0 ? `−${-pp}` : "0";
}

const wideQuery = "(min-width: 768px)";
function subscribeWide(cb: () => void) {
  const mq = window.matchMedia(wideQuery);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

/** Chart geometry: wide on tablets and desktops, compact on phones so text stays readable. */
function useChartSize() {
  const wide = useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(wideQuery).matches,
    () => true,
  );
  return wide ? { W: 640, H: 180, ticks: [0, 2, 4, 6, 8, 10, 11] } : { W: 300, H: 150, ticks: [0, 4, 8, 11] };
}

/** Trend of the OMTM with target and alert lines; plain view shows the same data as a table. */
function TrendChart() {
  const t = useTranslations("metrics.omtm");
  const { omtm, omtmTrend } = useMetricsData();
  const locale = useLocale();
  const [plain] = usePlainView();
  const { W, H, ticks: allTicks } = useChartSize();
  const known = omtmTrend.flatMap((p, i) => (p.percent === null ? [] : [{ i, percent: p.percent }]));
  const { min, max } = rangeOf(known.map((p) => p.percent));
  const x = (i: number) => (omtmTrend.length > 1 ? (i / (omtmTrend.length - 1)) * W : W);
  const y = (v: number) => scaleY(v, min, max, H);
  const ticks = allTicks.filter((i) => i < omtmTrend.length);
  const label = t("chartLabel", {
    from: omtmTrend[0] ? formatDayParts(omtmTrend[0].date, locale).date.slice(0, 5) : "",
    to: omtmTrend.at(-1) ? formatDayParts(omtmTrend.at(-1)!.date, locale).date.slice(0, 5) : "",
  });

  if (plain) {
    return (
      <Table data-testid="omtm-trend-table">
        <TableHeader>
          <TableRow>
            <TableHead>{t("date")}</TableHead>
            <TableHead className="text-right">{t("share")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {omtmTrend.map((p) => (
            <TableRow key={p.date}>
              <TableCell>{formatDayParts(p.date, locale).date}</TableCell>
              <TableCell className="text-right tabular-nums">
                {p.percent === null ? "—" : `${p.percent}%`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  const points = known.map((p) => `${x(p.i)},${y(p.percent)}`).join(" ");
  const last = known.at(-1);
  return (
    <figure className="flex flex-col gap-1" data-testid="omtm-trend-chart">
      <svg viewBox={`-36 -8 ${W + 64} ${H + 34}`} className="h-auto w-full" role="img" aria-label={label}>
        <text x={-8} y={y(max) + 4} textAnchor="end" className="fill-muted-foreground text-[12px]">
          {max}%
        </text>
        <line
          x1={0}
          x2={W}
          y1={y(omtm.targetPercent)}
          y2={y(omtm.targetPercent)}
          stroke="#1C7A4C"
          strokeDasharray="6 5"
        />
        <text x={-8} y={y(omtm.targetPercent) + 4} textAnchor="end" className="fill-[#1C7A4C] text-[12px]">
          {omtm.targetPercent}%
        </text>
        <line
          x1={0}
          x2={W}
          y1={y(omtm.alertBelowPercent)}
          y2={y(omtm.alertBelowPercent)}
          stroke="#B42318"
          strokeWidth={2}
          strokeDasharray="2 4"
        />
        <text
          x={-8}
          y={y(omtm.alertBelowPercent) + 10}
          textAnchor="end"
          className="fill-[#B42318] text-[12px]"
        >
          {omtm.alertBelowPercent}%
        </text>
        <line x1={0} x2={W} y1={H} y2={H} stroke="#D5DCE2" />
        <polyline points={points} fill="none" stroke="#8E3B95" strokeWidth={3} strokeLinejoin="round" />
        {last && <circle cx={x(last.i)} cy={y(last.percent)} r={6} fill="#8E3B95" />}
        {ticks.map((i) => (
          <text key={i} x={x(i)} y={H + 22} textAnchor="middle" className="fill-muted-foreground text-[12px]">
            {formatDayParts(omtmTrend[i].date, locale).date.slice(0, 5)}
          </text>
        ))}
      </svg>
      <figcaption className="text-xs text-muted-foreground">{t("chartCaption")}</figcaption>
    </figure>
  );
}

/** OMTM hero: lead → agreed quote, by channel, trend (S-17). */
export function OmtmCard() {
  const t = useTranslations("metrics");
  const tO = useTranslations("metrics.omtm");
  const { omtm, channels: metricsChannels } = useMetricsData();
  const value = pct(omtm.agreed, omtm.leads);
  // Honest small numbers (BACKEND §20.1): below MIN_N leads the share is grey and says so.
  const few = omtm.leads < MIN_N;
  const change = omtm.changeVsLastWeekPp;
  const channels = metricsChannels.filter((c) => c.leads > 0);
  return (
    <Card className="gap-4 p-5" data-testid="omtm">
      <div className="flex flex-col gap-4 md:flex-row md:justify-between">
        <div className="flex flex-col gap-1">
          <CardLabel>{tO("label")}</CardLabel>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            {tO("title")}
            <How of="lead_to_agreed_quote" place="omtm" />
          </h2>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span
              className={cn("text-5xl font-bold tabular-nums", few && "text-muted-foreground")}
              data-testid="omtm-value"
            >
              {value === null ? "—" : `${value}%`}
            </span>
            {few ? (
              <span className="text-sm text-muted-foreground" data-testid="omtm-few">
                {tO("fewData", { min: MIN_N })}
              </span>
            ) : (
              change !== null && (
                <span
                  className={cn("text-sm font-semibold", change >= 0 ? "text-success" : "text-destructive")}
                  data-testid="omtm-change"
                >
                  {tO("change", { pp: signed(change) })}
                </span>
              )
            )}
          </div>
          <span className="text-sm text-muted-foreground">
            {tO("sub", {
              agreed: omtm.agreed,
              leads: omtm.leads,
              target: omtm.targetPercent,
              alert: omtm.alertBelowPercent,
            })}
          </span>
        </div>
        <div className="flex min-w-64 flex-col">
          <div className="flex items-center gap-2 border-b border-border pb-1.5">
            <CardLabel>{tO("byChannel")}</CardLabel>
            <How of="lead_to_agreed_quote" place="omtmChannels" />
          </div>
          {channels.length === 0 && (
            <span className="py-1.5 text-sm text-muted-foreground">{tO("noLeads")}</span>
          )}
          {channels.map((c) => {
            const share = pct(c.agreed, c.leads);
            return (
              <div
                key={c.channel}
                className="flex justify-between gap-4 border-b border-border py-1.5 text-sm"
              >
                <span>{t(`channelsShort.${c.channel}`)}</span>
                <b
                  className={cn(
                    "tabular-nums",
                    c.leads < MIN_N ? "text-muted-foreground" : c.agreed === 0 && "text-destructive",
                  )}
                >
                  {t("counts", { n: c.agreed, d: c.leads })}
                  {c.leads >= MIN_N_CHANNEL && ` · ${share}%`}
                </b>
              </div>
            );
          })}
          {channels.some((c) => c.leads < MIN_N) && (
            <span className="border-t border-border pt-1.5 text-xs text-muted-foreground">
              {tO("byChannelFew", { min: MIN_N })}
            </span>
          )}
        </div>
      </div>
      <TrendChart />
    </Card>
  );
}
