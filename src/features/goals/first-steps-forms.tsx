"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { KeyResult } from "@/demo/types";
import { LAUNCH_SPRINT_START } from "@/server/goals/launch-plan";
import { BOUND_METRICS } from "@/server/goals/metric-keys";
import type { StepKeyResult, StepObjective, StepSprint } from "./first-steps-data";
import { targetFromInput, targetToInput, unitOfMetric } from "./first-steps-logic";
import {
  loadLaunchPlanAction,
  removeKeyResultAction,
  removeObjectiveAction,
  saveKeyResultAction,
  saveObjectiveAction,
  saveSprintAction,
  type OkrActionResult,
} from "./okr-actions";

/** What the owner has open for changing; a null row is a new one. */
export type StepsEdit =
  | { kind: "sprint"; sprint: StepSprint | null }
  | { kind: "objective"; sprintId: string; objective: StepObjective | null }
  | { kind: "keyResult"; objectiveId: string; keyResult: StepKeyResult | null };

/** As the server's limit (`MAX_OKR_TEXT`). */
const TEXT_MAX = 200;
const units = ["count", "percent", "moneyCents", "boolean"] as const satisfies readonly KeyResult["unit"][];

const fieldClass = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-base";

/** Runs one change on the server, says how it ended and shows the page as it is there. */
function useOkrChange() {
  const t = useTranslations("goals.steps");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const run = async (change: () => Promise<OkrActionResult>, saved: string): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const result = await change();
      if (result.status !== "ok") {
        toast.error(t(`errors.${result.status}`));
        if (result.status === "not_found" || result.status === "has_sprints") router.refresh();
        return false;
      }
      toast(saved);
      router.refresh();
      return true;
    } catch {
      toast.error(t("errors.error"));
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { saving, run };
}

/** No sprint yet: loads the ready plan (docs/OKR.md) from the owner's start date, or starts an own one. */
export function LaunchPlanCard({ today, onOwnSprint }: { today: string; onOwnSprint: () => void }) {
  const t = useTranslations("goals.steps");
  const { saving, run } = useOkrChange();
  const [startsOn, setStartsOn] = useState(LAUNCH_SPRINT_START > today ? LAUNCH_SPRINT_START : today);
  return (
    <Card className="max-w-xl items-start gap-3 p-4" data-testid="launch-plan" data-state="empty">
      <p className="text-sm">{t("emptyOwner")}</p>
      <form
        className="flex w-full flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => loadLaunchPlanAction({ startsOn }), t("planLoaded"));
        }}
      >
        <label className="flex flex-1 flex-col gap-1 text-sm">
          {t("sprintStart")}
          <input
            type="date"
            required
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
            className={fieldClass}
          />
        </label>
        <Button type="submit" className="min-h-11" disabled={saving} data-testid="load-plan">
          {t("loadPlan")}
        </Button>
      </form>
      <Button variant="ghost" className="-ml-2 min-h-11" onClick={onOwnSprint}>
        {t("ownSprint")}
      </Button>
    </Card>
  );
}

/** The drawer with the form of what is being changed. */
export function FirstStepsForms({ edit, onClose }: { edit: StepsEdit | null; onClose: () => void }) {
  const t = useTranslations("goals.steps");
  const isNew =
    edit !== null &&
    (edit.kind === "sprint" ? !edit.sprint : edit.kind === "objective" ? !edit.objective : !edit.keyResult);
  return (
    <Drawer
      open={edit !== null}
      onOpenChange={(open) => !open && onClose()}
      title={edit ? t(`forms.${edit.kind}.${isNew ? "add" : "edit"}`) : ""}
    >
      {edit?.kind === "sprint" && (
        <SprintForm key={edit.sprint?.id ?? "new"} sprint={edit.sprint} onSaved={onClose} />
      )}
      {edit?.kind === "objective" && (
        <ObjectiveForm
          key={edit.objective?.id ?? "new"}
          sprintId={edit.sprintId}
          objective={edit.objective}
          onSaved={onClose}
        />
      )}
      {edit?.kind === "keyResult" && (
        <KeyResultForm
          key={edit.keyResult?.id ?? "new"}
          objectiveId={edit.objectiveId}
          keyResult={edit.keyResult}
          onSaved={onClose}
        />
      )}
    </Drawer>
  );
}

function SprintForm({ sprint, onSaved }: { sprint: StepSprint | null; onSaved: () => void }) {
  const t = useTranslations("goals.steps");
  const { saving, run } = useOkrChange();
  const [name, setName] = useState(sprint?.name ?? "");
  const [startsOn, setStartsOn] = useState(sprint?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(sprint?.endsOn ?? "");
  const [preparation, setPreparation] = useState(sprint?.preparation ?? false);
  const backwards = startsOn !== "" && endsOn !== "" && endsOn < startsOn;
  return (
    <form
      className="flex flex-col gap-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        if (backwards) return;
        const input = { id: sprint?.id ?? null, name, startsOn, endsOn, preparation };
        if (await run(() => saveSprintAction(input), t("saved"))) onSaved();
      }}
    >
      <label className="flex flex-col gap-1">
        {t("forms.name")}
        <input
          required
          maxLength={TEXT_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t("forms.startsOn")}
        <input
          type="date"
          required
          value={startsOn}
          onChange={(e) => setStartsOn(e.target.value)}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t("forms.endsOn")}
        <input
          type="date"
          required
          value={endsOn}
          onChange={(e) => setEndsOn(e.target.value)}
          aria-invalid={backwards}
          className={fieldClass}
        />
        {backwards && <span className="text-xs text-destructive">{t("forms.backwards")}</span>}
      </label>
      <label className="flex min-h-11 items-start gap-2">
        <input
          type="checkbox"
          checked={preparation}
          onChange={(e) => setPreparation(e.target.checked)}
          className="mt-0.5 size-4 accent-primary"
        />
        {t("forms.preparation")}
      </label>
      <SaveButton saving={saving} />
    </form>
  );
}

function ObjectiveForm({
  sprintId,
  objective,
  onSaved,
}: {
  sprintId: string;
  objective: StepObjective | null;
  onSaved: () => void;
}) {
  const t = useTranslations("goals.steps");
  const { saving, run } = useOkrChange();
  const [ru, setRu] = useState(objective?.texts.ru ?? "");
  const [pt, setPt] = useState(objective?.texts.pt ?? "");
  return (
    <>
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const input = { id: objective?.id ?? null, sprintId, titleRu: ru, titlePt: pt };
          if (await run(() => saveObjectiveAction(input), t("saved"))) onSaved();
        }}
      >
        <BothTexts ru={ru} pt={pt} onRu={setRu} onPt={setPt} />
        <SaveButton saving={saving} disabled={!ru.trim() && !pt.trim()} />
      </form>
      {objective && (
        <RemoveButton
          label={t("forms.objective.remove")}
          note={t("forms.objective.removeNote")}
          saving={saving}
          onRemove={async () => {
            if (await run(() => removeObjectiveAction(objective.id), t("removed"))) onSaved();
          }}
        />
      )}
    </>
  );
}

function KeyResultForm({
  objectiveId,
  keyResult,
  onSaved,
}: {
  objectiveId: string;
  keyResult: StepKeyResult | null;
  onSaved: () => void;
}) {
  const t = useTranslations("goals.steps");
  const { saving, run } = useOkrChange();
  const [ru, setRu] = useState(keyResult?.texts.ru ?? "");
  const [pt, setPt] = useState(keyResult?.texts.pt ?? "");
  const [metric, setMetric] = useState<string | null>(keyResult?.metric ?? null);
  const [ownUnit, setOwnUnit] = useState<KeyResult["unit"]>(keyResult?.unit ?? "count");
  const [target, setTarget] = useState(
    keyResult && keyResult.unit !== "boolean" ? targetToInput(keyResult) : "",
  );
  const [later, setLater] = useState(keyResult?.later ?? false);
  // A metric brings its own unit.
  const unit = unitOfMetric(metric) ?? ownUnit;
  const stored = targetFromInput(unit, target);
  const wrongTarget = target.trim() !== "" && stored === null;
  return (
    <>
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (stored === null) return;
          const input = {
            id: keyResult?.id ?? null,
            objectiveId,
            labelRu: ru,
            labelPt: pt,
            unit,
            target: stored,
            metric,
            later,
          };
          if (await run(() => saveKeyResultAction(input), t("saved"))) onSaved();
        }}
      >
        <BothTexts ru={ru} pt={pt} onRu={setRu} onPt={setPt} />
        <label className="flex flex-col gap-1">
          {t("forms.countedBy")}
          <select
            value={metric ?? ""}
            onChange={(e) => setMetric(e.target.value || null)}
            className={fieldClass}
          >
            <option value="">{t("forms.byOwner")}</option>
            {BOUND_METRICS.map((key) => (
              <option key={key} value={key}>
                {t(`metrics.${key}`)}
              </option>
            ))}
          </select>
        </label>
        {metric === null && (
          <label className="flex flex-col gap-1">
            {t("forms.unit")}
            <select
              value={ownUnit}
              onChange={(e) => setOwnUnit(e.target.value as KeyResult["unit"])}
              className={fieldClass}
            >
              {units.map((u) => (
                <option key={u} value={u}>
                  {t(`units.${u}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        {unit !== "boolean" && (
          <label className="flex flex-col gap-1">
            {t(`forms.target.${unit}`)}
            <input
              inputMode="decimal"
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              aria-invalid={wrongTarget}
              className={`${fieldClass} tabular-nums`}
            />
            {wrongTarget && <span className="text-xs text-destructive">{t("forms.wrongTarget")}</span>}
          </label>
        )}
        <label className="flex min-h-11 items-start gap-2">
          <input
            type="checkbox"
            checked={later}
            onChange={(e) => setLater(e.target.checked)}
            className="mt-0.5 size-4 accent-primary"
          />
          {t("forms.later")}
        </label>
        <SaveButton saving={saving} disabled={stored === null || (!ru.trim() && !pt.trim())} />
      </form>
      {keyResult && (
        <RemoveButton
          label={t("forms.keyResult.remove")}
          note={t("forms.keyResult.removeNote")}
          saving={saving}
          onRemove={async () => {
            if (await run(() => removeKeyResultAction(keyResult.id), t("removed"))) onSaved();
          }}
        />
      )}
    </>
  );
}

/** The text in both languages; one of them is enough, the other then repeats it. */
function BothTexts({
  ru,
  pt,
  onRu,
  onPt,
}: {
  ru: string;
  pt: string;
  onRu: (value: string) => void;
  onPt: (value: string) => void;
}) {
  const t = useTranslations("goals.steps.forms");
  const areaClass = "rounded-md border border-input bg-card p-2 text-base";
  return (
    <>
      <label className="flex flex-col gap-1">
        {t("textRu")}
        <textarea
          rows={2}
          maxLength={TEXT_MAX}
          value={ru}
          onChange={(e) => onRu(e.target.value)}
          className={areaClass}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t("textPt")}
        <textarea
          rows={2}
          maxLength={TEXT_MAX}
          value={pt}
          onChange={(e) => onPt(e.target.value)}
          className={areaClass}
        />
        <span className="text-xs text-muted-foreground">{t("oneIsEnough")}</span>
      </label>
    </>
  );
}

function SaveButton({ saving, disabled = false }: { saving: boolean; disabled?: boolean }) {
  const t = useTranslations("goals.steps.forms");
  return (
    <Button
      type="submit"
      className="min-h-11 font-semibold"
      disabled={saving || disabled}
      data-testid="steps-save"
    >
      {t("save")}
    </Button>
  );
}

/** Asks once more before removing. */
function RemoveButton({
  label,
  note,
  saving,
  onRemove,
}: {
  label: string;
  note: string;
  saving: boolean;
  onRemove: () => void | Promise<void>;
}) {
  const t = useTranslations("goals.steps.forms");
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button variant="ghost" className="min-h-11 text-destructive" onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
      role="group"
      aria-label={label}
    >
      <p>{note}</p>
      <div className="flex gap-2">
        <Button variant="outline" className="min-h-11 flex-1" onClick={() => setAsking(false)}>
          {t("cancel")}
        </Button>
        <Button
          variant="destructive"
          className="min-h-11 flex-1"
          disabled={saving}
          onClick={() => void onRemove()}
          data-testid="steps-remove"
        >
          {t("confirmRemove")}
        </Button>
      </div>
    </div>
  );
}
