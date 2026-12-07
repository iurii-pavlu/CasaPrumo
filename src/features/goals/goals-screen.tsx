"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { usePlainView } from "@/components/shell/plain-view";
import { people } from "@/demo/company";
import { objectives as seedObjectives } from "@/demo/goals";
import { weekTasks, type WeekTask } from "@/demo/goals-week";
import type { KeyResult, Objective } from "@/demo/types";
import { canSeeCash } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { CheckInSheet, type CheckIn } from "./checkin-sheet";
import { CitiesSheet } from "./cities-sheet";
import { FinanceWeekCard } from "./finance-week-card";
import { averageScore, nextTaskStatus, visibleTasks } from "./logic";
import { ObjectiveCard } from "./objective-card";
import { SprintCard } from "./sprint-card";
import { WeekTasks } from "./week-tasks";

/** Goals, the owner's home (S-01, docs/mockups/Main.dc.html). */
export function GoalsScreen() {
  const t = useTranslations("goals");
  const [role] = useDemoRole();
  const [plainView] = usePlainView();
  const [objectives, setObjectives] = useState<Objective[]>(() => structuredClone([...seedObjectives]));
  const [tasks, setTasks] = useState<WeekTask[]>(() => [...weekTasks]);
  const [checkInKr, setCheckInKr] = useState<KeyResult | null>(null);
  const [citiesOpen, setCitiesOpen] = useState(false);

  const showFinance = canSeeCash(role);
  const score = averageScore(objectives.map((o) => o.score));
  const keyResults = objectives.flatMap((o) => o.keyResults);

  const saveCheckIn = (c: CheckIn) => {
    setObjectives((list) =>
      list.map((o) => ({
        ...o,
        keyResults: o.keyResults.map((kr) => (kr.id === c.krId ? { ...kr, current: c.value } : kr)),
      })),
    );
    setCheckInKr(null);
    toast(t("checkIn.saved"));
  };

  const toggleTask = (id: string) =>
    setTasks((list) =>
      list.map((task) => (task.id === id ? { ...task, status: nextTaskStatus(task.status) } : task)),
    );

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
        {showFinance && (
          <div className="[grid-area:finance]">
            <FinanceWeekCard />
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
            tasks={visibleTasks(tasks, role, people)}
            keyResults={keyResults}
            onToggle={toggleTask}
            onAdd={addTask}
            onPlanner={() => toast(t("tasks.plannerSoon"))}
          />
        </div>
      </div>

      <CheckInSheet kr={checkInKr} onClose={() => setCheckInKr(null)} onSave={saveCheckIn} />
      <CitiesSheet open={citiesOpen} onOpenChange={setCitiesOpen} score={score} showProfit={showFinance} />
    </ScreenState>
  );
}
