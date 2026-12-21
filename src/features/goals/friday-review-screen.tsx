"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDown, ArrowRight, ArrowUp, FlaskConical } from "lucide-react";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { krShortLabels } from "@/demo/goals-week";
import { experimentOfWeek } from "@/demo/metrics";
import type { KeyResult } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { canSeeFridayReview } from "@/lib/permissions";
import { reviewCheckInsAction } from "./actions";
import type { FridayReviewData, ReviewKrValues } from "./friday-review-data";
import { parseCheckInValue } from "./logic";
import {
  deltaTone,
  formatKrAmount,
  formatKrChange,
  reviewCheckInAudit,
  type DeltaTone,
} from "./planner-logic";
import { BackToGoals, OwnerOnly, RunModelLine, useRunDay } from "./planner-shared";

const toneChip: Record<DeltaTone, StatusTone> = { up: "green", down: "red", flat: "neutral" };
const toneIcon = { up: ArrowUp, down: ArrowDown, flat: ArrowRight } as const;

/**
 * Friday review (S-03, GUESS): KR changes over the week, the week's tasks, the
 * Planner's 3 insights (Phase E), one experiment, check-ins in one list. Owner only.
 */
export function FridayReviewScreen({ data }: { data: FridayReviewData }) {
  const t = useTranslations("goals.review");
  const [role] = useDemoRole();
  const runDay = useRunDay();

  if (!canSeeFridayReview(role)) return <OwnerOnly text={t("ownerOnly")} />;

  const { week, planner } = data;
  const range = `${formatDate(week.from).slice(0, 5)}–${formatDate(week.to).slice(0, 5)}`;

  return (
    <ScreenState
      skeleton={<SkeletonBlock className="h-96" />}
      empty={{ text: planner ? t("empty", { next: runDay(planner.run.nextRunAt) }) : t("emptyLive") }}
    >
      <div className="flex flex-col gap-4" data-testid="friday-review">
        <div className="flex flex-col gap-2">
          <BackToGoals />
          <h1 className="text-xl font-bold">{t("title", { range })}</h1>
          {planner ? (
            <p className="flex flex-wrap gap-x-1.5 text-sm text-ink-soft">
              <span>{t("preparedAt", { when: runDay(planner.run.ranAt) })}</span>
              <span aria-hidden="true">·</span>
              <RunModelLine run={planner.run} />
              <span aria-hidden="true">·</span>
              <span>{t("next", { when: runDay(planner.run.nextRunAt) })}</span>
            </p>
          ) : (
            <p className="text-sm text-ink-soft" data-testid="review-live">
              {t("live")}
            </p>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <KrDeltas keyResults={data.keyResults} values={data.values} />
          <Insights insights={planner?.insights ?? null} />
        </div>
        <WeekTasksCard tasks={data.tasks} />
        <ExperimentCard />
        <CheckInList keyResults={data.keyResults} onServer={data.source === "db"} />
      </div>
    </ScreenState>
  );
}

function useYesNo() {
  const tKr = useTranslations("goals.kr");
  return { yes: tKr("yes"), no: tKr("no") };
}

function KrDeltas({
  keyResults,
  values,
}: {
  keyResults: readonly KeyResult[];
  values: Readonly<Record<string, ReviewKrValues>>;
}) {
  const t = useTranslations("goals.review");
  const locale = useLocale() as Locale;
  const yesNo = useYesNo();
  return (
    <Card className="gap-3 p-4" data-testid="review-deltas">
      <CardLabel>{t("deltasLabel")}</CardLabel>
      <ul className="flex flex-col divide-y divide-border text-[13px]">
        {keyResults.map((kr) => {
          const known = values[kr.id];
          if (!known) return null;
          if (known.start === null)
            return (
              <li
                key={kr.id}
                className="flex items-center justify-between gap-3 py-2"
                data-testid={`delta-${kr.id}`}
              >
                <span className="flex min-w-0 flex-col">
                  <span>{kr.label[locale]}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t("nowOf", {
                      to: formatKrAmount(kr.unit, known.end, yesNo),
                      target: formatKrAmount(kr.unit, kr.target, yesNo),
                    })}
                  </span>
                </span>
                <StatusChip tone="neutral">{t("noStart")}</StatusChip>
              </li>
            );
          const v = { start: known.start, end: known.end };
          const tone = deltaTone(v);
          const Icon = toneIcon[tone];
          const change = formatKrChange(kr.unit, v);
          return (
            <li
              key={kr.id}
              className="flex items-center justify-between gap-3 py-2"
              data-testid={`delta-${kr.id}`}
            >
              <span className="flex min-w-0 flex-col">
                <span>{kr.label[locale]}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("fromTo", {
                    from: formatKrAmount(kr.unit, v.start, yesNo),
                    to: formatKrAmount(kr.unit, v.end, yesNo),
                    target: formatKrAmount(kr.unit, kr.target, yesNo),
                  })}
                </span>
              </span>
              <StatusChip tone={toneChip[tone]}>
                <Icon className="size-3" aria-hidden="true" />
                {change === ""
                  ? t(`bool.${tone}`)
                  : kr.unit === "percent"
                    ? t("points", { value: change })
                    : change}
              </StatusChip>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Insights({ insights }: { insights: NonNullable<FridayReviewData["planner"]>["insights"] | null }) {
  const t = useTranslations("goals.review");
  const locale = useLocale() as Locale;
  return (
    <Card className="gap-3 p-4" data-testid="review-insights">
      <CardLabel>{t("insightsLabel")}</CardLabel>
      {insights === null && <p className="text-[13px] text-muted-foreground">{t("insightsOff")}</p>}
      <ol className="flex flex-col gap-3 text-[13px]">
        {(insights ?? []).map((insight, i) => (
          <li key={insight.id} className="flex flex-col gap-1" data-testid={`insight-${insight.id}`}>
            <span className="font-semibold">
              {i + 1}. {insight.fact[locale]}
            </span>
            <span className="text-ink-soft">{t("cause", { text: insight.cause[locale] })}</span>
            <span>{t("action", { text: insight.action[locale] })}</span>
            <span className="text-xs text-muted-foreground">
              {t("kr", { kr: krShortLabels[insight.krId]?.[locale] ?? insight.krId })}
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** The week's tasks: done of all, per person (the same tasks as the Goals board). */
function WeekTasksCard({ tasks }: { tasks: FridayReviewData["tasks"] }) {
  const t = useTranslations("goals.review");
  const locale = useLocale() as Locale;
  return (
    <Card className="gap-3 p-4" data-testid="review-tasks">
      <CardLabel>{t("tasksLabel")}</CardLabel>
      {tasks.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t("tasksNone")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border text-[13px]">
          {tasks.map((p) => (
            <li
              key={p.assigneeId}
              className="flex items-center justify-between gap-3 py-2"
              data-testid={`review-tasks-${p.assigneeId}`}
            >
              <span>{p.line[locale]}</span>
              <StatusChip tone={p.total > 0 && p.done === p.total ? "green" : "neutral"}>
                {t("tasksDone", { done: p.done, total: p.total })}
              </StatusChip>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The proposed experiment is the Metrics "experiment of the week" (S-17), one record. */
function ExperimentCard() {
  const t = useTranslations("goals.review");
  const locale = useLocale() as Locale;
  const e = experimentOfWeek;
  return (
    <Card className="gap-3 p-4" data-testid="review-experiment">
      <CardLabel>{t("experimentLabel")}</CardLabel>
      <div className="flex flex-col gap-1 text-[13px]">
        <span className="flex items-center gap-2 font-semibold">
          <FlaskConical className="size-4 text-primary" aria-hidden="true" />
          {e.title[locale]}
        </span>
        <span>{e.hypothesis[locale]}</span>
        <span className="text-ink-soft">{t("metric", { text: e.metric[locale] })}</span>
        <span className="text-ink-soft">{t("guardrail", { text: e.guardrail[locale] })}</span>
        <span className="text-muted-foreground">{e.dates[locale]}</span>
      </div>
      <Button asChild variant="outline" className="min-h-11 self-start">
        <Link href="/metrics?tab=experiments">{t("openExperiment")}</Link>
      </Button>
    </Card>
  );
}

interface RowState {
  value: string;
  confidence: number;
}

function initialValue(kr: KeyResult): string {
  return kr.unit === "moneyCents" ? String(kr.current / 100) : String(kr.current);
}

/**
 * Check-in for every KR in one form (`create_okr_checkin_draft`, PLANNER_AGENT §4.2).
 * With the database all of them are saved on the server in one go (B-29b); a
 * KR counted from the data shows that value and saves only its confidence.
 */
function CheckInList({ keyResults, onServer }: { keyResults: readonly KeyResult[]; onServer: boolean }) {
  const t = useTranslations("goals.review");
  const [role] = useDemoRole();
  const router = useRouter();
  const tCheck = useTranslations("goals.checkIn");
  const locale = useLocale() as Locale;
  const yesNo = useYesNo();
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(
      keyResults.map((kr) => [kr.id, { value: initialValue(kr), confidence: kr.confidence ?? 7 }]),
    ),
  );
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const invalid = keyResults.some((kr) => !kr.bound && parseCheckInValue(kr, rows[kr.id].value) === null);

  const save = async () => {
    if (!onServer) {
      // Owner-only check and journal entries, as in Phase A; the demo keeps nothing.
      const audit = reviewCheckInAudit(
        role,
        keyResults.map((kr) => kr.id),
      );
      toast(t("checkInsSaved", { count: audit.length }));
      return;
    }
    setSaving(true);
    try {
      const result = await reviewCheckInsAction({
        rows: keyResults.map((kr) => {
          const typed = kr.bound ? null : parseCheckInValue(kr, rows[kr.id].value);
          // The server keeps percents in basis points (31% = 3100).
          const value = typed === null ? null : kr.unit === "percent" ? Math.round(typed * 100) : typed;
          return { krId: kr.id, value, confidence: rows[kr.id].confidence };
        }),
        comment,
      });
      if (result.status !== "ok") {
        toast.error(tCheck(`errors.${result.status}`));
        return;
      }
      toast(t("checkInsSaved", { count: result.count }));
      setComment("");
      router.refresh();
    } finally {
      setSaving(false);
    }
  };
  const update = (id: string, patch: Partial<RowState>) =>
    setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));

  return (
    <Card className="gap-3 p-4" data-testid="review-checkins">
      <CardLabel>{t("checkInsLabel")}</CardLabel>
      <p className="text-[13px] text-muted-foreground">
        {onServer ? t("checkInsNoteLive") : t("checkInsNote")}
      </p>
      <form
        className="flex flex-col gap-3 text-[13px]"
        onSubmit={(e) => {
          e.preventDefault();
          if (invalid || saving) return;
          void save();
        }}
      >
        <ul className="flex flex-col divide-y divide-border">
          {keyResults.map((kr) => {
            const row = rows[kr.id];
            const bad = !kr.bound && parseCheckInValue(kr, row.value) === null;
            return (
              <li
                key={kr.id}
                className="grid gap-2 py-2 md:grid-cols-[1fr_160px_200px] md:items-center"
                data-testid={`checkin-${kr.id}`}
              >
                <span>{kr.label[locale]}</span>
                {kr.bound ? (
                  <span
                    className="flex min-h-11 flex-col justify-center"
                    data-testid={`checkin-bound-${kr.id}`}
                  >
                    <span className="tabular-nums">{formatKrAmount(kr.unit, kr.current, yesNo)}</span>
                    <span className="text-xs text-muted-foreground">{t("boundValue")}</span>
                  </span>
                ) : kr.unit === "boolean" ? (
                  <label className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={row.value === "1"}
                      onChange={(e) => update(kr.id, { value: e.target.checked ? "1" : "0" })}
                      className="size-4 accent-primary"
                    />
                    {tCheck("done")}
                  </label>
                ) : (
                  <label className="flex flex-col gap-0.5">
                    <span className="sr-only">{t("valueFor", { kr: kr.label[locale] })}</span>
                    <input
                      inputMode="decimal"
                      value={row.value}
                      onChange={(e) => update(kr.id, { value: e.target.value })}
                      aria-invalid={bad}
                      className="min-h-11 rounded-md border border-input bg-card px-2 text-base tabular-nums"
                    />
                    {bad && <span className="text-destructive">{tCheck("invalid")}</span>}
                  </label>
                )}
                <label className="flex items-center gap-2">
                  <span className="shrink-0">{t("confidenceShort")}</span>
                  <select
                    value={row.confidence}
                    onChange={(e) => update(kr.id, { confidence: Number(e.target.value) })}
                    aria-label={t("confidenceFor", { kr: kr.label[locale] })}
                    className="min-h-11 flex-1 rounded-md border border-input bg-card px-2"
                  >
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {t("confidenceValue", { value: n })}
                      </option>
                    ))}
                  </select>
                </label>
              </li>
            );
          })}
        </ul>
        <label className="flex flex-col gap-1">
          <span>{t("weekComment")}</span>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            placeholder={tCheck("commentPlaceholder")}
            className="rounded-md border border-input bg-card p-2"
          />
        </label>
        <Button
          type="submit"
          disabled={invalid || saving}
          className="min-h-11 self-start font-semibold"
          data-testid="review-save"
        >
          {t("saveCheckIns")}
        </Button>
      </form>
    </Card>
  );
}
