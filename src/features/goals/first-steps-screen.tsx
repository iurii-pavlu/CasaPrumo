"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CheckCircle2, Circle, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { KrProgress } from "@/components/blocks/kr-progress";
import { ScreenState, SkeletonBlock, useForcedState } from "@/components/blocks/screen-state";
import { StatusChip } from "@/components/blocks/status-chip";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { KeyResult } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { canEditOkrs, canSeeFirstSteps } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { checkInAction } from "./actions";
import { CheckInSheet, type CheckIn } from "./checkin-sheet";
import type { FirstStepsData, StepKeyResult, StepObjective, StepSprint } from "./first-steps-data";
import { FirstStepsForms, LaunchPlanCard, type StepsEdit } from "./first-steps-forms";
import {
  doneOf,
  inReadingOrder,
  isDone,
  isLaterObjective,
  percentOf,
  sprintPhase,
  sprintScore,
} from "./first-steps-logic";
import { formatKrValue, krProgress, storedCheckInValue } from "./logic";
import { BackToGoals, OwnerOnly } from "./planner-shared";

const phaseTone = { now: "amber", ahead: "neutral", over: "green" } as const;

interface Handlers {
  /** The owner taps a key result to mark it; absent for a manager. */
  onMark?: (kr: StepKeyResult) => void;
  /** Present while the owner changes the plan. */
  onEdit?: (edit: StepsEdit) => void;
}

/**
 * «Первые шаги» (S-03a, B-51c): every sprint as global objectives and key
 * results only, each with its target, a done mark and the progress. The owner
 * marks and edits; a manager reads.
 */
export function FirstStepsScreen({ data }: { data: FirstStepsData }) {
  const t = useTranslations("goals.steps");
  const tCheckIn = useTranslations("goals.checkIn");
  const [role] = useDemoRole();
  const router = useRouter();
  const forced = useForcedState();
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState<StepsEdit | null>(null);
  const [marking, setMarking] = useState<KeyResult | null>(null);

  if (!canSeeFirstSteps(role)) return <OwnerOnly text={t("noAccess")} />;
  const isOwner = canEditOkrs(role);
  const isEmpty = forced === "empty" || data.sprints.length === 0;

  const saveMark = async (mark: CheckIn) => {
    if (!marking) return;
    const result = await checkInAction({
      krId: mark.krId,
      value: storedCheckInValue(marking, mark.value),
      confidence: mark.confidence,
      comment: mark.comment,
    });
    if (result.status !== "ok") {
      toast.error(tCheckIn(`errors.${result.status}`));
      return;
    }
    setMarking(null);
    toast(tCheckIn("saved"));
    router.refresh();
  };

  const handlers: Handlers = {
    ...(isOwner && { onMark: setMarking }),
    ...(isOwner && editing && { onEdit: setEdit }),
  };

  return (
    <div className="flex flex-col gap-4" data-testid="first-steps">
      <div className="flex flex-col gap-2">
        <BackToGoals />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-bold">{t("title")}</h1>
          {isOwner && !isEmpty && (
            <Button
              variant={editing ? "default" : "outline"}
              className="min-h-11 md:min-h-9"
              aria-pressed={editing}
              onClick={() => setEditing(!editing)}
              data-testid="steps-edit"
            >
              {!editing && <Pencil aria-hidden="true" />}
              {editing ? t("finishEditing") : t("edit")}
            </Button>
          )}
        </div>
      </div>

      {isEmpty && isOwner && forced !== "loading" && forced !== "error" ? (
        <LaunchPlanCard today={data.today} onOwnSprint={() => setEdit({ kind: "sprint", sprint: null })} />
      ) : (
        <ScreenState
          skeleton={<SkeletonBlock className="h-96" />}
          isEmpty={isEmpty}
          empty={{ text: t("emptyManager") }}
        >
          <div className="flex flex-col gap-6">
            {inReadingOrder(data.sprints, data.today).map((sprint) => (
              <SprintSection key={sprint.id} sprint={sprint} today={data.today} {...handlers} />
            ))}
          </div>
          {handlers.onEdit && (
            <Button
              variant="outline"
              className="mt-4 min-h-11 self-start"
              onClick={() => setEdit({ kind: "sprint", sprint: null })}
            >
              <Plus aria-hidden="true" />
              {t("addSprint")}
            </Button>
          )}
        </ScreenState>
      )}

      <CheckInSheet kr={marking} onClose={() => setMarking(null)} onSave={saveMark} />
      <FirstStepsForms edit={edit} onClose={() => setEdit(null)} />
    </div>
  );
}

function SprintSection({ sprint, today, onMark, onEdit }: { sprint: StepSprint; today: string } & Handlers) {
  const t = useTranslations("goals.steps");
  const locale = useLocale() as Locale;
  const phase = sprintPhase(sprint, today);
  const { done, total } = doneOf(sprint.objectives.flatMap((o) => o.keyResults));
  const score = sprintScore(sprint);
  // «Later» objectives stand last: they are not part of the progress above.
  const objectives = [
    ...sprint.objectives.filter((o) => !isLaterObjective(o)),
    ...sprint.objectives.filter(isLaterObjective),
  ];
  const headingId = `sprint-${sprint.id}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3" data-testid={`sprint-${sprint.id}`}>
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={headingId} className="text-lg font-bold">
            {sprint.title[locale]}
          </h2>
          <StatusChip tone={phaseTone[phase]}>{t(`phase.${phase}`)}</StatusChip>
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {formatDate(sprint.startsOn)}–{formatDate(sprint.endsOn)}
          </span>
          {onEdit && (
            <EditButton
              label={t("editSprint", { name: sprint.title[locale] })}
              onClick={() => onEdit({ kind: "sprint", sprint })}
            />
          )}
        </div>
        <KrProgress
          label={t("progress", { done, total })}
          valueText={`${percentOf(score)}%`}
          progress={score}
          tone={total > 0 && done === total ? "success" : "accent"}
        />
      </Card>
      <div className="grid gap-3 md:grid-cols-2">
        {objectives.map((objective) => (
          <ObjectiveSteps
            key={objective.id}
            objective={objective}
            {...(onMark && { onMark })}
            {...(onEdit && { onEdit })}
          />
        ))}
      </div>
      {onEdit && (
        <Button
          variant="outline"
          className="min-h-11 self-start"
          onClick={() => onEdit({ kind: "objective", sprintId: sprint.id, objective: null })}
        >
          <Plus aria-hidden="true" />
          {t("addObjective")}
        </Button>
      )}
    </section>
  );
}

function ObjectiveSteps({ objective, onMark, onEdit }: { objective: StepObjective } & Handlers) {
  const t = useTranslations("goals.steps");
  const locale = useLocale() as Locale;
  const later = isLaterObjective(objective);
  return (
    <Card className="gap-3 p-4" data-testid={`step-objective-${objective.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <CardLabel>{objective.area[locale]}</CardLabel>
          <h3 className="text-[15px] leading-snug font-semibold">{objective.title[locale]}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {later ? (
            <StatusChip tone="neutral">{t("later")}</StatusChip>
          ) : (
            <b className="text-lg font-bold tabular-nums">{percentOf(objective.score)}%</b>
          )}
          {onEdit && (
            <EditButton
              label={t("editObjective", { name: objective.title[locale] })}
              onClick={() => onEdit({ kind: "objective", sprintId: "", objective })}
            />
          )}
        </div>
      </div>
      <ul className="flex flex-col gap-1">
        {objective.keyResults.map((kr) => (
          <li key={kr.id} className="flex items-start gap-1" data-testid={`step-${kr.id}`}>
            <KeyResultRow kr={kr} showLater={!later} {...(onMark && { onMark })} />
            {onEdit && (
              <EditButton
                label={t("editKeyResult", { name: kr.label[locale] })}
                onClick={() => onEdit({ kind: "keyResult", objectiveId: objective.id, keyResult: kr })}
              />
            )}
          </li>
        ))}
      </ul>
      {onEdit && (
        <Button
          variant="ghost"
          className="-ml-2 min-h-11 self-start"
          onClick={() => onEdit({ kind: "keyResult", objectiveId: objective.id, keyResult: null })}
        >
          <Plus aria-hidden="true" />
          {t("addKeyResult")}
        </Button>
      )}
    </Card>
  );
}

function KeyResultRow({
  kr,
  showLater,
  onMark,
}: {
  kr: StepKeyResult;
  showLater: boolean;
  onMark?: (kr: StepKeyResult) => void;
}) {
  const t = useTranslations("goals.steps");
  const tKr = useTranslations("goals.kr");
  const locale = useLocale() as Locale;
  const done = !kr.later && isDone(kr);
  const Mark = done ? CheckCircle2 : Circle;
  const value = formatKrValue(kr, { yes: tKr("yes"), no: tKr("no") });
  const row = (
    <>
      <Mark
        className={cn("mt-0.5 size-5 shrink-0", done ? "text-success" : "text-muted-foreground")}
        role="img"
        aria-label={kr.later ? t("later") : done ? t("done") : t("notDone")}
      />
      <span className="min-w-0 flex-1">
        {kr.later ? (
          <span className="flex items-start justify-between gap-2 text-[13px] text-muted-foreground">
            <span>{kr.label[locale]}</span>
            {showLater && <StatusChip tone="neutral">{t("later")}</StatusChip>}
          </span>
        ) : (
          <KrProgress label={kr.label[locale]} valueText={value} progress={krProgress(kr)} />
        )}
      </span>
    </>
  );
  const className =
    "flex min-h-11 w-full min-w-0 flex-1 items-start gap-2 rounded-md px-1.5 py-1.5 text-left";
  if (!onMark || kr.later) return <div className={className}>{row}</div>;
  return (
    <button
      type="button"
      onClick={() => onMark(kr)}
      aria-label={`${tKr("checkInFor", { kr: kr.label[locale] })}. ${done ? t("done") : t("notDone")}, ${value}`}
      className={cn(className, "hover:bg-surface")}
    >
      {row}
    </button>
  );
}

function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-11 shrink-0 md:size-9"
      aria-label={label}
      onClick={onClick}
    >
      <Pencil aria-hidden="true" />
    </Button>
  );
}
