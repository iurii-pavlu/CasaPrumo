"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole, useDemoViewer } from "@/components/shell/demo-role";
import { usePlainView } from "@/components/shell/plain-view";
import type { TaskStatus, WeekTask } from "@/demo/goals-week";
import type { KeyResult, Objective } from "@/demo/types";
import { canApprovePlannerDrafts, canSeeCash, canSeeFridayReview } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { checkInAction } from "./actions";
import { CheckInSheet, type CheckIn } from "./checkin-sheet";
import { CitiesSheet } from "./cities-sheet";
import type { GoalsData } from "./data";
import { FinanceWeekCard } from "./finance-week-card";
import { GoalsDataProvider } from "./goals-context";
import { averageScore, nextTaskStatus, visibleTasks } from "./logic";
import { ObjectiveCard } from "./objective-card";
import { approvedTasks, pendingCount } from "./planner-logic";
import { SprintCard } from "./sprint-card";
import { usePlannerDecisions } from "./use-planner-decisions";
import { WeekTasks } from "./week-tasks";

/** Goals, the owner's home (S-01, docs/mockups/Main.dc.html). */
export function GoalsScreen({ data }: { data: GoalsData }) {
  return (
    <GoalsDataProvider data={data}>
      <GoalsBoard data={data} />
    </GoalsDataProvider>
  );
}

function GoalsBoard({ data }: { data: GoalsData }) {
  const { people } = data;
  const drafts = data.planner?.drafts ?? [];
  const t = useTranslations("goals");
  const [role] = useDemoRole();
  const viewer = useDemoViewer();
  const [plainView] = usePlainView();
  const router = useRouter();
  const onServer = data.source === "db";
  const [objectives, setObjectives] = useState<Objective[]>(() => structuredClone([...data.objectives]));
  // A new answer from the server (after a check-in, another device) replaces the values on the page.
  const [loaded, setLoaded] = useState(data.objectives);
  if (loaded !== data.objectives) {
    setLoaded(data.objectives);
    setObjectives(structuredClone([...data.objectives]));
  }
  const [tasks, setTasks] = useState<WeekTask[]>(() => [...data.weekTasks]);
  const [checkInKr, setCheckInKr] = useState<KeyResult | null>(null);
  const [citiesOpen, setCitiesOpen] = useState(false);
  // Status clicks on approved Planner tasks (their list comes from the plan screen, S-02).
  const [plannerStatus, setPlannerStatus] = useState<Record<string, TaskStatus>>({});
  const { decisions } = usePlannerDecisions();
  const allTasks = [
    ...tasks,
    ...approvedTasks(drafts, decisions).map((task) => ({
      ...task,
      status: plannerStatus[task.id] ?? task.status,
    })),
  ];

  const showFinance = canSeeCash(role);
  const score = averageScore(objectives.map((o) => o.score));
  const keyResults = objectives.flatMap((o) => o.keyResults);

  const saveCheckIn = async (c: CheckIn) => {
    if (onServer) {
      const kr = keyResults.find((k) => k.id === c.krId);
      // The server keeps percents in basis points (31% = 3100); a bound KR's value is counted there.
      const value = !kr || kr.bound ? null : kr.unit === "percent" ? Math.round(c.value * 100) : c.value;
      const result = await checkInAction({
        krId: c.krId,
        value,
        confidence: c.confidence,
        comment: c.comment,
      });
      if (result.status !== "ok") {
        toast.error(t(`checkIn.errors.${result.status}`));
        return;
      }
      setCheckInKr(null);
      toast(t("checkIn.saved"));
      router.refresh();
      return;
    }
    setObjectives((list) =>
      list.map((o) => ({
        ...o,
        keyResults: o.keyResults.map((kr) => (kr.id === c.krId ? { ...kr, current: c.value } : kr)),
      })),
    );
    setCheckInKr(null);
    toast(t("checkIn.saved"));
  };

  const toggleTask = (id: string) => {
    const planner = allTasks.find((task) => task.id === id && task.source === "planner");
    if (planner) {
      setPlannerStatus((s) => ({ ...s, [id]: nextTaskStatus(planner.status) }));
      return;
    }
    setTasks((list) =>
      list.map((task) => (task.id === id ? { ...task, status: nextTaskStatus(task.status) } : task)),
    );
  };

  const addTask = (assigneeId: string, title: string, krId: string) => {
    setTasks((list) => [
      ...list,
      {
        id: `new-${list.length + 1}`,
        assigneeId,
        krId,
        status: "todo",
        title: { ru: title, "pt-BR": title },
      },
    ]);
    toast(t("tasks.added"));
  };

  const skeleton = (
    <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
      <SkeletonBlock className="h-80" />
      <div className="grid gap-4 md:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <SkeletonBlock key={i} className="h-44" />
        ))}
      </div>
    </div>
  );

  const sprint = (
    <SprintCard score={score} showProfit={showFinance} onCitiesMap={() => setCitiesOpen(true)} />
  );

  return (
    <ScreenState
      skeleton={skeleton}
      empty={{
        text: t("empty"),
        action: { label: t("createSprint"), onClick: () => toast(t("createSprintSoon")) },
      }}
    >
      {/* Phones and plain view: sprint → objectives → tasks → finance (03 §S-01). */}
      <div
        className={cn(
          "grid gap-4 [grid-template-areas:'sprint'_'okr'_'tasks'_'finance']",
          !plainView &&
            "lg:grid-cols-[280px_1fr] lg:grid-rows-[auto_1fr_auto] lg:[grid-template-areas:'sprint_okr'_'finance_okr'_'tasks_tasks']",
        )}
        data-testid="goals-screen"
      >
        <div className="[grid-area:sprint]">{sprint}</div>
        {showFinance && data.overview.financeWeek && (
          <div className="[grid-area:finance]">
            <FinanceWeekCard week={data.overview.financeWeek} />
          </div>
        )}

        <section aria-labelledby="okr-title" className="flex flex-col gap-3 [grid-area:okr]">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 id="okr-title" className="text-xl font-bold">
              {t("okrTitle")}
            </h2>
            <span className="text-xs text-muted-foreground">{t("okrSubtitle")}</span>
          </div>
          <div className={cn("grid gap-3", !plainView && "md:grid-cols-2")}>
            {objectives.map((o) => (
              <ObjectiveCard key={o.id} objective={o} onCheckIn={setCheckInKr} />
            ))}
          </div>
        </section>

        <div className="[grid-area:tasks]">
          <WeekTasks
            tasks={visibleTasks(allTasks, role, people, viewer.personId)}
            keyResults={keyResults}
            onToggle={toggleTask}
            onAdd={addTask}
            planner={
              data.planner && canApprovePlannerDrafts(role)
                ? { pending: pendingCount(drafts, decisions), review: canSeeFridayReview(role) }
                : null
            }
          />
        </div>
      </div>

      <CheckInSheet kr={checkInKr} onClose={() => setCheckInKr(null)} onSave={saveCheckIn} />
      <CitiesSheet open={citiesOpen} onOpenChange={setCitiesOpen} score={score} showProfit={showFinance} />
    </ScreenState>
  );
}
