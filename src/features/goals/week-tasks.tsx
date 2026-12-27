"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { TaskStatus, WeekTask } from "@/demo/goals-week";
import type { KeyResult } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { useGoalsData } from "./goals-context";
import { groupByAssignee } from "./logic";

const statusTone: Record<TaskStatus, StatusTone> = {
  todo: "neutral",
  in_progress: "amber",
  scheduled: "neutral",
  done: "green",
};

interface Props {
  tasks: WeekTask[];
  keyResults: KeyResult[];
  onToggle: (id: string) => void;
  onAdd: (assigneeId: string, title: string, krId: string) => void | Promise<boolean>;
  /** Planner links for the owner (S-02, S-03); null hides them. */
  planner: { pending: number; review: boolean } | null;
  /** The person looking: their own list shows even with no task yet, so they can add the first one. */
  selfId?: string;
  /** The owner left Goals view only for this person: no toggling, no adding. */
  readOnly?: boolean;
}

/** "ЗАДАЧИ НЕДЕЛИ · 07–13/12": tasks per person with the KR they move. */
export function WeekTasks({ tasks, keyResults, onToggle, onAdd, planner, selfId, readOnly = false }: Props) {
  const t = useTranslations("goals.tasks");
  const { week: planningWeek } = useGoalsData();
  const range = `${formatDate(planningWeek.from).slice(0, 2)}–${formatDate(planningWeek.to).slice(0, 5)}`;
  const groups = groupByAssignee(tasks);
  if (selfId && !groups.some((g) => g.assigneeId === selfId)) groups.push({ assigneeId: selfId, tasks: [] });

  return (
    <Card className="gap-4 p-4" data-testid="week-tasks">
      <CardLabel>{t("label", { range })}</CardLabel>
      {tasks.length === 0 && <p className="text-[13px] text-muted-foreground">{t("none")}</p>}
      <div className="grid gap-5 md:grid-cols-2">
        {groups.map((g) => (
          <PersonTasks
            key={g.assigneeId}
            assigneeId={g.assigneeId}
            tasks={g.tasks}
            keyResults={keyResults}
            onToggle={onToggle}
            onAdd={onAdd}
            readOnly={readOnly}
          />
        ))}
      </div>
      {planner && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
          <Button asChild variant="outline" className="min-h-11 font-semibold">
            <Link href="/goals/plan" data-testid="planner-link">
              {t("planner")}
              {planner.pending > 0 && (
                <span className="rounded-full bg-accent-soft px-1.5 text-xs text-primary tabular-nums">
                  {t("plannerPending", { count: planner.pending })}
                </span>
              )}
            </Link>
          </Button>
          {planner.review && (
            <Button asChild variant="ghost" className="min-h-11">
              <Link href="/goals/review" data-testid="review-link">
                {t("review")}
              </Link>
            </Button>
          )}
          <span className="text-xs text-muted-foreground">{t("plannerNote")}</span>
        </div>
      )}
    </Card>
  );
}

function PersonTasks({
  assigneeId,
  tasks,
  keyResults,
  onToggle,
  onAdd,
  readOnly,
}: {
  assigneeId: string;
  tasks: WeekTask[];
  keyResults: KeyResult[];
  onToggle: (id: string) => void;
  onAdd: (assigneeId: string, title: string, krId: string) => void | Promise<boolean>;
  readOnly: boolean;
}) {
  const t = useTranslations("goals.tasks");
  const locale = useLocale() as Locale;
  const { assigneeLines, assigneeInitials, krShortLabels } = useGoalsData();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [krId, setKrId] = useState(keyResults[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const person = assigneeLines[assigneeId]?.[locale] ?? assigneeId;

  return (
    <section aria-label={person} className="flex flex-col gap-2 text-[13px]">
      <h3 className="flex items-center gap-2 font-semibold">
        <span
          aria-hidden="true"
          className="flex size-8 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-primary"
        >
          {assigneeInitials[assigneeId] ?? "?"}
        </span>
        {person}
      </h3>
      <ul className="flex flex-col divide-y divide-border">
        {tasks.map((task) => (
          <li key={task.id}>
            <button
              type="button"
              onClick={() => onToggle(task.id)}
              disabled={readOnly}
              aria-label={t("toggle", { task: task.title[locale], status: t(`status.${task.status}`) })}
              className="flex min-h-11 w-full items-center justify-between gap-3 py-1.5 text-left hover:bg-surface"
              data-testid={`task-${task.id}`}
            >
              <span className="flex flex-col">
                <span className={task.status === "done" ? "text-ink-soft line-through" : undefined}>
                  {task.title[locale]}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t("kr", { kr: krShortLabels[task.krId]?.[locale] ?? task.krId })}
                </span>
              </span>
              <span className="flex shrink-0 flex-wrap justify-end gap-1">
                {task.source === "planner" && <StatusChip tone="neutral">{t("fromPlanner")}</StatusChip>}
                <StatusChip tone={statusTone[task.status]}>{t(`status.${task.status}`)}</StatusChip>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {readOnly ? null : adding ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!title.trim() || saving) return;
            setSaving(true);
            let saved: boolean | void;
            try {
              saved = await onAdd(assigneeId, title.trim(), krId);
            } finally {
              setSaving(false);
            }
            // A failed save keeps the form, so nothing typed is lost.
            if (saved === false) return;
            setTitle("");
            setAdding(false);
          }}
        >
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("newPlaceholder")}
            maxLength={200}
            aria-label={t("newTitle")}
            className="min-h-11 rounded-md border border-input bg-card px-2"
          />
          <select
            value={krId}
            onChange={(e) => setKrId(e.target.value)}
            aria-label={t("newKr")}
            className="min-h-11 rounded-md border border-input bg-card px-2"
          >
            {keyResults.map((kr) => (
              <option key={kr.id} value={kr.id}>
                {kr.label[locale]}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <Button
              type="submit"
              disabled={!title.trim() || saving}
              className="min-h-11"
              data-testid="task-add-save"
            >
              {t("add")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAdding(false)} className="min-h-11">
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          data-testid={`task-add-${assigneeId}`}
          className="flex min-h-11 items-center gap-1.5 self-start text-primary hover:underline"
        >
          <Plus className="size-4" aria-hidden="true" />
          {t("addTask")}
        </button>
      )}
    </section>
  );
}
