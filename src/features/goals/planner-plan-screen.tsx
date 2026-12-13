"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Check, Pencil, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip } from "@/components/blocks/status-chip";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { objectives } from "@/demo/goals";
import { plannerPlan } from "@/demo/goals-planner";
import { assigneeLines, krShortLabels } from "@/demo/goals-week";
import type { Locale } from "@/i18n/config";
import { formatDate, formatDayParts } from "@/lib/dates";
import { canApprovePlannerDrafts } from "@/lib/permissions";
import {
  approveAll,
  decideDraft,
  draftRows,
  pendingCount,
  type DraftEdit,
  type DraftRow,
} from "./planner-logic";
import { BackToGoals, OwnerOnly, RunModelLine, useRunDay } from "./planner-shared";
import { usePlannerDecisions } from "./use-planner-decisions";

const keyResults = objectives.flatMap((o) => o.keyResults);
const krIds = new Set(keyResults.map((kr) => kr.id));

/** Days of the planning week, Monday first. */
function weekDays(from: string, to: string): string[] {
  const days: string[] = [];
  const [y, m, d] = from.split("-").map(Number);
  for (let i = 0; ; i++) {
    const day = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    if (day > to) break;
    days.push(day);
  }
  return days;
}

/** Planner plan draft (S-02, GUESS): approve, edit or reject each task the Planner proposes. */
export function PlannerPlanScreen() {
  const t = useTranslations("goals.planner");
  const [role] = useDemoRole();
  const runDay = useRunDay();
  const { decisions, replace } = usePlannerDecisions();
  const [editing, setEditing] = useState<string | null>(null);

  if (!canApprovePlannerDrafts(role)) return <OwnerOnly text={t("ownerOnlyPlan")} />;

  const { drafts, run, week } = plannerPlan;
  const rows = draftRows(drafts, decisions);
  const pending = pendingCount(drafts, decisions);
  const approved = rows.filter((r) => r.status === "approved").length;
  const rejected = rows.filter((r) => r.status === "rejected").length;
  const range = `${formatDate(week.from).slice(0, 2)}–${formatDate(week.to).slice(0, 5)}`;

  // The journal entry each change returns is written by the Phase B drafts service.
  const decide = (row: DraftRow, status: DraftRow["status"]) => {
    replace(
      decideDraft(role, drafts, decisions, row.id, { status, edit: decisions[row.id]?.edit }, krIds)
        .decisions,
    );
    if (status === "approved") toast(t("approvedToast"));
    if (status === "rejected") toast(t("rejectedToast"));
  };

  const saveEdit = (row: DraftRow, edit: DraftEdit) => {
    const status = decisions[row.id]?.status ?? "pending";
    replace(decideDraft(role, drafts, decisions, row.id, { status, edit }, krIds).decisions);
    setEditing(null);
    toast(t("editedToast"));
  };

  return (
    <ScreenState
      skeleton={<SkeletonBlock className="h-96" />}
      isEmpty={drafts.length === 0}
      empty={{ text: t("empty", { next: runDay(run.nextRunAt) }) }}
    >
      <div className="flex flex-col gap-4" data-testid="planner-plan">
        <div className="flex flex-col gap-2">
          <BackToGoals />
          <h1 className="text-xl font-bold">{t("planTitle", { range })}</h1>
          <p className="flex flex-wrap gap-x-1.5 text-sm text-ink-soft">
            <span>{t("preparedAt", { when: runDay(run.ranAt) })}</span>
            <span aria-hidden="true">·</span>
            <RunModelLine run={run} />
          </p>
          <p className="text-[13px] text-muted-foreground">{t("draftNote")}</p>
        </div>

        <Card className="gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardLabel>{t("draftsLabel", { count: drafts.length })}</CardLabel>
            <Button
              onClick={() => {
                replace(approveAll(role, drafts, decisions).decisions);
                toast(t("approvedAllToast", { count: pending }));
              }}
              disabled={pending === 0}
              className="min-h-11 font-semibold"
              data-testid="approve-all"
            >
              <Check aria-hidden="true" />
              {t("approveAll", { count: pending })}
            </Button>
          </div>
          <p className="text-[13px] text-ink-soft" data-testid="planner-summary">
            {t("summary", { pending, approved, rejected })}
          </p>
          <ul className="flex flex-col divide-y divide-border">
            {rows.map((row) => (
              <li key={row.id} className="py-3" data-testid={`draft-${row.id}`}>
                {editing === row.id ? (
                  <DraftEditForm
                    row={row}
                    days={weekDays(week.from, week.to)}
                    onSave={(edit) => saveEdit(row, edit)}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <DraftRowView
                    row={row}
                    onApprove={() => decide(row, "approved")}
                    onReject={() => decide(row, "rejected")}
                    onUndo={() => decide(row, "pending")}
                    onEdit={() => setEditing(row.id)}
                  />
                )}
              </li>
            ))}
          </ul>
          {approved > 0 && (
            <Button asChild variant="outline" className="min-h-11 self-start">
              <Link href="/goals">{t("openGoals")}</Link>
            </Button>
          )}
        </Card>
      </div>
    </ScreenState>
  );
}

function DraftRowView({
  row,
  onApprove,
  onReject,
  onUndo,
  onEdit,
}: {
  row: DraftRow;
  onApprove: () => void;
  onReject: () => void;
  onUndo: () => void;
  onEdit: () => void;
}) {
  const t = useTranslations("goals.planner");
  const locale = useLocale() as Locale;
  const title = row.title[locale];
  const { weekday, date } = formatDayParts(row.dueDate, locale);
  const person = assigneeLines[row.assigneeId]?.[locale] ?? row.assigneeId;
  const kr = krShortLabels[row.krId]?.[locale] ?? row.krId;

  return (
    <div className="flex flex-col gap-2 text-[13px] md:flex-row md:items-start md:justify-between md:gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <span
          className={row.status === "rejected" ? "font-semibold text-ink-soft line-through" : "font-semibold"}
        >
          {title}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("meta", { person, kr, day: `${weekday} ${date}`, city: row.city, hours: row.effortHours })}
        </span>
        <span className="text-xs text-ink-soft">{t("why", { why: row.why[locale] })}</span>
        <span className="flex flex-wrap gap-1.5">
          {row.edited && <StatusChip tone="neutral">{t("edited")}</StatusChip>}
          {row.status === "approved" && <StatusChip tone="green">{t("status.approved")}</StatusChip>}
          {row.status === "rejected" && <StatusChip tone="red">{t("status.rejected")}</StatusChip>}
        </span>
      </div>
      <div className="flex shrink-0 gap-2">
        {row.status === "pending" ? (
          <>
            <Button
              variant="success"
              size="icon"
              className="size-11"
              onClick={onApprove}
              aria-label={t("approve", { task: title })}
            >
              <Check aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              onClick={onEdit}
              aria-label={t("edit", { task: title })}
            >
              <Pencil aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-11 text-destructive"
              onClick={onReject}
              aria-label={t("reject", { task: title })}
            >
              <X aria-hidden="true" />
            </Button>
          </>
        ) : (
          <Button
            variant="ghost"
            className="min-h-11"
            onClick={onUndo}
            aria-label={t("undo", { task: title })}
          >
            <RotateCcw aria-hidden="true" />
            {t("undoShort")}
          </Button>
        )}
      </div>
    </div>
  );
}

function DraftEditForm({
  row,
  days,
  onSave,
  onCancel,
}: {
  row: DraftRow;
  days: string[];
  onSave: (edit: DraftEdit) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("goals.planner");
  const locale = useLocale() as Locale;
  const [title, setTitle] = useState(row.title[locale]);
  const [krId, setKrId] = useState(row.krId);
  const [dueDate, setDueDate] = useState(row.dueDate);

  return (
    <form
      className="flex flex-col gap-2 text-[13px]"
      aria-label={t("editForm")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        onSave({ title: title.trim(), krId, dueDate });
      }}
    >
      <label className="flex flex-col gap-1">
        <span>{t("fieldTitle")}</span>
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="min-h-11 rounded-md border border-input bg-card px-2"
        />
      </label>
      <div className="grid gap-2 md:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span>{t("fieldKr")}</span>
          <select
            value={krId}
            onChange={(e) => setKrId(e.target.value)}
            className="min-h-11 rounded-md border border-input bg-card px-2"
          >
            {keyResults.map((kr) => (
              <option key={kr.id} value={kr.id}>
                {kr.label[locale]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span>{t("fieldDue")}</span>
          <select
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="min-h-11 rounded-md border border-input bg-card px-2"
          >
            {days.map((day) => {
              const { weekday, date } = formatDayParts(day, locale);
              return (
                <option key={day} value={day}>
                  {weekday} {date}
                </option>
              );
            })}
          </select>
        </label>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={!title.trim()} className="min-h-11">
          {t("saveEdit")}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} className="min-h-11">
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
