"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { aiUsagePeriod, installerDailyQuestions, type AiUsageDay } from "@/demo/ai-usage";
import { aiConnections, aiSpend } from "@/demo/settings";
import { company, people } from "@/demo/company";
import { shortRange } from "@/features/finance/logic";
import { formatDayParts, formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { sumCents } from "@/lib/money";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import { aiUsageCsv, aiUsageRows, aiUsageSummary, aiUsers, questionsOn } from "./ai-usage-logic";

const selectClass =
  "min-h-9 rounded-lg border border-input bg-white px-2.5 text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-primary";

const tokens = new Intl.NumberFormat("pt-BR");

/** Daily cap for all AI together, the one set in Settings (A-26). */
const capCents = aiSpend.totalDailyCapCents;

/** Name of a connection as Settings shows it. */
const modelName = (id: string) => aiConnections.find((c) => c.id === id)?.name ?? id;

/** Spend of the connections of one API type («Claude» vs the OpenAI-compatible DeepSeek ones). */
function spendOf(byModel: Partial<Record<string, number>>, claude: boolean): number {
  return sumCents(
    aiConnections.filter((c) => (c.type === "anthropic_messages") === claude).map((c) => byModel[c.id] ?? 0),
  );
}

/**
 * Расход ИИ (S-23): December total against the daily cap, cost per day as
 * bars with the cap line, and the table per person per day
 * (`ai_usage_daily`, docs/BACKEND.md §2, §11). Rows come only from
 * `aiUsageFor(role)`.
 */
export function AiUsageTab({ rows }: { rows: readonly AiUsageDay[] }) {
  const t = useTranslations("reports.aiUsage");
  const tTotal = useTranslations("reports.builder.lines");
  const locale = useLocale();
  const [userId, setUserId] = useState<string>("all");

  const summary = aiUsageSummary(rows, aiUsagePeriod, capCents);
  const table = aiUsageRows(rows, userId);
  const range = shortRange(aiUsagePeriod);
  const userName = (id: string) => people.find((p) => p.id === id)?.displayName[locale] ?? id;
  const day = (iso: string) => {
    const { weekday, date } = formatDayParts(iso, locale);
    return `${weekday} ${date}`;
  };
  const installers = people.filter((p) => p.role === "installer" && rows.some((r) => r.userId === p.id));
  // Bars scale to the cap or the biggest day, whichever is higher, so the cap line always shows.
  const scale = Math.max(capCents, summary.maxDay?.costCents ?? 0);

  const download = () => {
    const csv = aiUsageCsv(table, {
      headers: [
        t("columns.date"),
        t("columns.who"),
        t("columns.model"),
        t("columns.questions"),
        t("columns.tokensIn"),
        t("columns.tokensOut"),
        t("columns.cost"),
        t("columns.refused"),
      ],
      user: userName,
      model: modelName,
      date: formatDate,
    });
    downloadCsv(`casa-prumo-ai-usage-${aiUsagePeriod.from}-${aiUsagePeriod.to}-${userId}.csv`, csv);
    toast(t("downloaded", { range }));
  };

  return (
    <div className="flex flex-col gap-4" data-testid="ai-usage">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile
          label={t("monthTotal")}
          value={formatMoney(summary.totalCents)}
          sub={t("monthSub", {
            range,
            claude: formatMoney(spendOf(summary.byModel, true)),
            deepseek: formatMoney(spendOf(summary.byModel, false)),
          })}
        />
        <KpiTile
          label={t("cap")}
          value={formatMoney(capCents)}
          sub={
            summary.capReachedDays === 0 ? t("capNever") : t("capReached", { count: summary.capReachedDays })
          }
          delta={summary.capReachedDays === 0 ? 1 : -1}
        />
        <KpiTile
          label={t("maxDay")}
          value={summary.maxDay ? formatMoney(summary.maxDay.costCents) : "—"}
          sub={summary.maxDay ? day(summary.maxDay.date) : t("noUsage")}
        />
        <KpiTile
          label={t("refused")}
          value={String(summary.refusedByFilter)}
          sub={t("refusedSub", { questions: summary.questions })}
        />
      </div>

      <Card className="gap-3 p-4" data-testid="ai-usage-days">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardLabel>{t("byDay")}</CardLabel>
          {installers.map((p) => (
            <span key={p.id} className="text-[13px] text-muted-foreground" data-testid="ai-installer-today">
              {t("installerToday", {
                name: p.displayName[locale],
                count: questionsOn(rows, p.id, company.today),
                quota: installerDailyQuestions,
              })}
            </span>
          ))}
        </div>
        <ul className="relative flex h-40 items-end gap-2 border-b border-border pt-5">
          <li
            aria-hidden
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-destructive/70"
            style={{ bottom: `${(capCents / scale) * 100}%` }}
          >
            <span className="absolute -top-4 right-0 text-[11px] text-destructive">
              {t("capLine", { cap: formatMoney(capCents) })}
            </span>
          </li>
          {summary.days.map((d) => (
            <li
              key={d.date}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1"
              aria-label={t("dayBar", { day: day(d.date), cost: formatMoney(d.costCents) })}
              data-testid="ai-day"
            >
              <span className="text-[11px] tabular-nums text-ink-soft">
                {d.costCents > 0 ? formatMoney(d.costCents).replace("R$ ", "") : ""}
              </span>
              <span
                className={cn(
                  "w-full max-w-10 rounded-t",
                  d.capReached
                    ? "bg-destructive"
                    : d.date === summary.maxDay?.date
                      ? "bg-primary"
                      : "bg-primary/45",
                )}
                style={{ height: `${(d.costCents / scale) * 100}%` }}
              />
            </li>
          ))}
        </ul>
        <ul className="flex gap-2" aria-hidden>
          {summary.days.map((d) => (
            <li key={d.date} className="flex-1 text-center text-[11px] text-muted-foreground">
              {formatDayParts(d.date, locale).weekday}
              <br />
              {formatDayParts(d.date, locale).date}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="gap-0 overflow-hidden py-0" data-testid="ai-usage-table">
        <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="font-semibold">{t("table")}</h2>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label={t("person")}
              className={selectClass}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <option value="all">{t("allPeople")}</option>
              {aiUsers(rows).map((id) => (
                <option key={id} value={id}>
                  {userName(id)}
                </option>
              ))}
            </select>
            <Button variant="outline" size="sm" onClick={download}>
              {t("csv")}
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <Table className="text-[13px]">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t("columns.date")}</TableHead>
                <TableHead>{t("columns.who")}</TableHead>
                <TableHead>{t("columns.model")}</TableHead>
                <TableHead className="text-right">{t("columns.questions")}</TableHead>
                <TableHead className="text-right">{t("columns.tokensIn")}</TableHead>
                <TableHead className="text-right">{t("columns.tokensOut")}</TableHead>
                <TableHead className="text-right">{t("columns.cost")}</TableHead>
                <TableHead className="pr-4 text-right">{t("columns.refused")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.map((r) => (
                <TableRow key={`${r.date}-${r.userId}-${r.model}`} data-testid="ai-usage-row">
                  <TableCell className="pl-4 tabular-nums">{day(r.date)}</TableCell>
                  <TableCell className="font-semibold">{userName(r.userId)}</TableCell>
                  <TableCell>{modelName(r.model)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.questions}</TableCell>
                  <TableCell className="text-right tabular-nums">{tokens.format(r.tokensIn)}</TableCell>
                  <TableCell className="text-right tabular-nums">{tokens.format(r.tokensOut)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.costCents)}</TableCell>
                  <TableCell className="pr-4 text-right tabular-nums">{r.refusedByFilter || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow className="font-bold" data-testid="ai-usage-totals">
                <TableCell className="pl-4" colSpan={3}>
                  {tTotal("total")}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {table.reduce((n, r) => n + r.questions, 0)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {tokens.format(table.reduce((n, r) => n + r.tokensIn, 0))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {tokens.format(table.reduce((n, r) => n + r.tokensOut, 0))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(sumCents(table.map((r) => r.costCents)))}
                </TableCell>
                <TableCell className="pr-4 text-right tabular-nums">
                  {table.reduce((n, r) => n + r.refusedByFilter, 0)}
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">{t("footnote")}</p>
      </Card>
    </div>
  );
}
