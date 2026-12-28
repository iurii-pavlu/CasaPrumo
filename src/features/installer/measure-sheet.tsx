"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Camera, Check, LoaderCircle, Ruler, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { InstallerJob } from "@/demo/types";
import { formatClock, formatDayMonth, localDateOf } from "@/lib/dates";
import {
  formatValue,
  MAX_TYPED,
  MEASUREMENT_LIMITS,
  measurementJobTypes,
  measurementUnits,
  parseTyped,
  type MeasurementField,
  type MeasurementJobType,
  type MeasurementUnit,
  type MeasurementValue,
} from "@/lib/measurements";
import { cn } from "@/lib/utils";
import {
  newSetId,
  resumeStep,
  startUnit,
  stepsOf,
  suggestJobType,
  type PhoneMeasurementSet,
  type UnitChoice,
} from "./measure-form";
import { useMeasurements } from "./measurements-context";

/** A tape types a value at once; a gap this long means the next keys are a new value. */
const BURST_MS = 300;

/** The set being measured and the field on screen. */
interface Form {
  setId: string;
  jobType: MeasurementJobType;
  place: string;
  /** Kept by itself, not by its place: the owner may change the template while someone measures. */
  field: MeasurementField;
  typed: string;
  unit: MeasurementUnit;
  note: string;
}

/** The value stored last, shown while the next field is on screen. */
interface LastSaved {
  field: string;
  value: MeasurementValue;
  /** What was typed had parts of a millimetre. */
  rounded: boolean;
}

const fieldClass =
  "min-h-12 w-full rounded-xl border border-input bg-card px-3 text-base text-ink aria-invalid:border-destructive";

/**
 * «Произвести замеры» on the job card (C-08, S-26): the sets of the order, and the form that asks
 * one field at a time. The REEKON tape works as a Bluetooth keyboard: it types the value into the
 * field on screen and presses Enter, which stores the value and opens the next field; a value typed
 * by hand goes the same way. The input stays the same element from field to field, so an iPhone never
 * drops its focus. Each value is stored at once and shown back as it was stored.
 */
export function MeasureSheet({ job, canMeasure }: { job: InstallerJob; canMeasure: boolean }) {
  const t = useTranslations("measurements.phone");
  const tTypes = useTranslations("measurements.templates.jobTypes");
  const { templates, setsOf, save, addPhoto } = useMeasurements();
  const sets = setsOf(job.id);
  const [open, setOpen] = useState(false);
  /** The questions before a new set; null while the list or the form is shown. */
  const [start, setStart] = useState<{ jobType: MeasurementJobType | null; place: string } | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [chosenUnits, setChosenUnits] = useState<UnitChoice>({});
  const [last, setLast] = useState<LastSaved | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<"value" | "photo" | null>(null);
  /** Counts the times the value has to be typed or measured again. */
  const [again, setAgain] = useState(0);
  /** A value arrived before the one before it was stored, and was dropped. */
  const [tooSoon, setTooSoon] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /** Event time of the last keys that no field could take (the value before was still on its way). */
  const ignoredAt = useRef(-Infinity);

  const setOf = (id: string) => sets.find((s) => s.id === id);

  // A new field, a refused or failed value, a photo just added: whatever stands in the input is
  // selected, so the next value from the tape replaces it and is never added to its end. Before the
  // browser paints, so no key can come in between.
  const onScreen = form && `${form.setId} ${form.field.key}`;
  useLayoutEffect(() => {
    if (!onScreen) return;
    input.current?.focus();
    input.current?.select();
  }, [onScreen, again]);

  /** Says why nothing was stored; the value is typed or measured again. */
  const refuse = (message: string) => {
    setProblem(message);
    setAgain((n) => n + 1);
  };

  const showStep = (
    at: Pick<Form, "setId" | "jobType" | "place">,
    set: PhoneMeasurementSet | undefined,
    field: MeasurementField,
  ) => {
    const stored = set?.values.find((v) => v.field === field.key);
    setProblem(null);
    setForm({
      ...at,
      field,
      typed: stored ? formatValue(stored.valueMm, stored.unit) : "",
      unit: stored?.unit ?? startUnit(field, chosenUnits),
      note: stored?.note ?? "",
    });
  };

  const openSet = (set: PhoneMeasurementSet) => {
    const steps = stepsOf(templates[set.jobType], set);
    setLast(null);
    showStep(
      { setId: set.id, jobType: set.jobType, place: set.place ?? "" },
      set,
      steps[resumeStep(steps, set)],
    );
  };

  const showList = () => {
    setForm(null);
    setLast(null);
    setProblem(null);
    setTooSoon(false);
  };

  /** Stores what the field on screen says, if it changed. Null when it could not be stored. */
  const persist = async (current: Form): Promise<{ set: PhoneMeasurementSet | undefined } | null> => {
    const set = setOf(current.setId);
    const { field } = current;
    const stored = set?.values.find((v) => v.field === field.key);
    const sameNote = current.note.trim() === (stored?.note ?? "");
    if (current.typed.trim() === "") {
      // A note lives with its value: it is not dropped without a word.
      if (sameNote || current.note.trim() === "") return { set };
      refuse(t("noteNeedsValue"));
      return null;
    }
    const parsed = parseTyped(current.typed, current.unit);
    if (!parsed.ok) {
      refuse(t(`typed.${parsed.error}`, { max: MEASUREMENT_LIMITS.maxValueMm / 1000 }));
      return null;
    }
    if (stored && stored.valueMm === parsed.valueMm && stored.unit === parsed.unit && sameNote)
      return { set };
    setProblem(null);
    setBusy("value");
    const { setId, jobType, place, typed, unit, note } = current;
    const result = await save(job.id, field, { setId, jobType, place, field: field.key, typed, unit, note });
    setBusy(null);
    if (!result.ok) {
      refuse(result.message);
      return null;
    }
    const value = result.set.values.find((v) => v.field === field.key);
    if (value) setLast({ field: field.key, value, rounded: parsed.rounded });
    // The field shows back what was stored, not what was typed.
    showStep({ setId, jobType, place }, result.set, field);
    return { set: result.set };
  };

  /**
   * Stores the field on screen, then shows the next one, the one before or the one named; past
   * either end, the list.
   */
  const move = async (to: 1 | -1 | { field: string }) => {
    if (!form || busy) return;
    const done = await persist(form);
    if (!done) return;
    const { setId, jobType, place, field } = form;
    const steps = stepsOf(templates[jobType], done.set);
    const at = steps.findIndex((f) => f.key === (typeof to === "object" ? to.field : field.key));
    // A field the owner took away meanwhile has no neighbours: on to the first one not measured.
    const next = typeof to === "object" ? at : at === -1 ? resumeStep(steps, done.set) : at + to;
    if (steps[next]) showStep({ setId, jobType, place }, done.set, steps[next]);
    else showList();
  };

  const choosePhoto = async (file: File) => {
    if (!form || busy || !addPhoto) return;
    if (form.typed.trim() === "") {
      refuse(t("photoNeedsValue"));
      return;
    }
    const done = await persist(form);
    if (!done?.set) return;
    setBusy("photo");
    const result = await addPhoto(job.id, { setId: form.setId, field: form.field.key }, file);
    setBusy(null);
    if (result.ok) setAgain((n) => n + 1);
    else refuse(result.message);
  };

  /** Closing stores the field on screen first; if that fails, says why, and the next try closes. */
  const changeOpen = async (next: boolean) => {
    if (!next && form && !problem) {
      if (busy || !(await persist(form))) return;
    }
    setOpen(next);
  };

  /**
   * Keys that arrive while a value is on its way belong to no field. The whole of that value is
   * dropped, also the part that comes after the answer, so half a number is never stored.
   */
  const dropped = (at: number) => {
    if (!busy && at - ignoredAt.current > BURST_MS) return false;
    ignoredAt.current = at;
    return true;
  };

  const editable = canMeasure ? sets.filter((s) => s.mine) : [];
  if (!canMeasure && sets.length === 0) return null;
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <Button
        variant="outline"
        size="touch"
        className="justify-between"
        onClick={() => setOpen(true)}
        data-testid="measure-open"
      >
        <span className="flex items-center gap-2">
          <Ruler className="size-5" aria-hidden="true" />
          {t(canMeasure ? "open" : "openDone")}
        </span>
        {sets.length > 0 && (
          <span className="text-sm font-semibold">{t("count", { count: sets.length })}</span>
        )}
      </Button>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="inset-y-0 mx-auto h-dvh w-full max-w-[430px] gap-0 border-t-0 bg-page text-ink"
        onOpenAutoFocus={(event) => {
          // Opened again in the middle of a set: back on its field.
          if (!input.current) return;
          event.preventDefault();
          input.current.focus();
          input.current.select();
        }}
        data-testid="measure-sheet"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 bg-shell px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-white">
          <div className="flex min-w-0 flex-col">
            <SheetTitle className="text-[17px] font-bold text-white">
              {t("title", { order: job.orderNumber })}
            </SheetTitle>
            <SheetDescription className="truncate text-xs text-shell-muted">
              {form && canMeasure ? form.place.trim() || t("noPlace") : job.place}
              {form && canMeasure && ` · ${tTypes(form.jobType)}`}
            </SheetDescription>
          </div>
          <SheetClose
            className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-[#5B6874]"
            aria-label={t("close")}
          >
            <X className="size-5" aria-hidden="true" />
          </SheetClose>
        </header>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-3.5 pt-3.5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {form && canMeasure ? (
            <FieldForm
              form={form}
              steps={stepsOf(templates[form.jobType], setOf(form.setId))}
              set={setOf(form.setId)}
              last={last}
              problem={problem ?? (tooSoon ? t("tooSoon") : null)}
              busy={busy}
              input={input}
              onTyped={(typed, at) => {
                if (dropped(at)) {
                  setTooSoon(true);
                  // The old text is back with the caret at its end: select it, so the next value replaces it.
                  setAgain((n) => n + 1);
                  return;
                }
                setTooSoon(false);
                setProblem(null);
                setForm({ ...form, typed });
              }}
              onUnit={(unit) => {
                const { key } = form.field;
                const template = templates[form.jobType].find((f) => f.key === key);
                if (template) setChosenUnits((c) => ({ ...c, [template.unit]: unit }));
                setProblem(null);
                setForm({ ...form, unit });
                setAgain((n) => n + 1);
              }}
              onNote={(note) => {
                setProblem(null);
                setForm({ ...form, note });
              }}
              onSubmit={(at) => {
                if (dropped(at)) return;
                if (form.typed.trim() === "") refuse(t("typed.empty"));
                else void move(1);
              }}
              onMove={(to) => void move(to)}
              onPhoto={addPhoto ? (file) => void choosePhoto(file) : null}
            />
          ) : start ? (
            <StartForm
              value={start}
              onChange={setStart}
              onBack={() => setStart(null)}
              onStart={(jobType) => {
                setStart(null);
                setLast(null);
                showStep(
                  { setId: newSetId(), jobType, place: start.place },
                  undefined,
                  templates[jobType][0],
                );
              }}
            />
          ) : (
            <>
              {canMeasure && (
                <Button
                  size="touch"
                  className="min-h-[52px]"
                  onClick={() =>
                    setStart({
                      jobType: editable.at(-1)?.jobType ?? suggestJobType(job.details.service),
                      place: "",
                    })
                  }
                >
                  {t("add")}
                </Button>
              )}
              {sets.length === 0 && <p className="text-sm text-ink-soft">{t("empty")}</p>}
              {sets.map((set) => (
                <SetCard
                  key={set.id}
                  set={set}
                  total={stepsOf(templates[set.jobType], set).length}
                  onOpen={canMeasure && set.mine ? () => openSet(set) : null}
                />
              ))}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Which work and which window or wall, before the first field. */
function StartForm({
  value,
  onChange,
  onBack,
  onStart,
}: {
  value: { jobType: MeasurementJobType | null; place: string };
  onChange: (value: { jobType: MeasurementJobType | null; place: string }) => void;
  onBack: () => void;
  onStart: (jobType: MeasurementJobType) => void;
}) {
  const t = useTranslations("measurements.phone");
  const tTemplates = useTranslations("measurements.templates");
  const { jobType, place } = value;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (jobType) onStart(jobType);
      }}
      data-testid="measure-start"
    >
      <div role="group" aria-label={tTemplates("typesLabel")} className="flex flex-col gap-2">
        <span className="text-sm font-semibold">{t("whatWork")}</span>
        {measurementJobTypes.map((type) => (
          <Button
            key={type}
            type="button"
            variant={type === jobType ? "default" : "outline"}
            aria-pressed={type === jobType}
            className="min-h-12 justify-start text-base"
            onClick={() => onChange({ ...value, jobType: type })}
          >
            {tTemplates(`jobTypes.${type}`)}
          </Button>
        ))}
      </div>
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("place")}
        <input
          className={cn(fieldClass, "font-normal")}
          value={place}
          maxLength={MEASUREMENT_LIMITS.maxPlace}
          placeholder={t("placeExample")}
          enterKeyHint="go"
          onChange={(event) => onChange({ ...value, place: event.target.value })}
        />
      </label>
      <Button type="submit" size="touch" className="min-h-[52px]" disabled={!jobType}>
        {t("begin")}
      </Button>
      <p className="text-xs text-muted-foreground">{t("tapeHint")}</p>
      <Button type="button" variant="ghost" className="min-h-12" onClick={onBack}>
        {t("toList")}
      </Button>
    </form>
  );
}

/** One field on screen: its name, the value, the unit, a note and a photo. */
function FieldForm({
  form,
  steps,
  set,
  last,
  problem,
  busy,
  input,
  onTyped,
  onUnit,
  onNote,
  onSubmit,
  onMove,
  onPhoto,
}: {
  form: Form;
  steps: MeasurementField[];
  set: PhoneMeasurementSet | undefined;
  last: LastSaved | null;
  problem: string | null;
  busy: "value" | "photo" | null;
  input: React.RefObject<HTMLInputElement | null>;
  /** `at`: the event's own time, to tell a late value from the next one. */
  onTyped: (typed: string, at: number) => void;
  onUnit: (unit: MeasurementUnit) => void;
  onNote: (note: string) => void;
  onSubmit: (at: number) => void;
  onMove: (to: 1 | -1 | { field: string }) => void;
  /** Null in the demo. */
  onPhoto: ((file: File) => void) | null;
}) {
  const t = useTranslations("measurements.phone");
  const tUnits = useTranslations("measurements.templates.units");
  const locale = useLocale();
  const id = useId();
  const photoInput = useRef<HTMLInputElement>(null);
  const nameOf = (f: { labelRu: string; labelPt: string }) => (locale === "ru" ? f.labelRu : f.labelPt);
  const { field } = form;
  const step = steps.findIndex((f) => f.key === field.key);
  const photoFileId = set?.values.find((v) => v.field === field.key)?.photoFileId;
  const parsed = parseTyped(form.typed, form.unit);
  const empty = form.typed.trim() === "";
  /** Tapping a button must not take the focus (and the phone's keyboard) from the value. */
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(event.timeStamp);
      }}
      noValidate
      data-testid="measure-field"
      data-field={field.key}
      data-busy={busy ?? undefined}
    >
      <div role="status">
        {last && (
          <button
            type="button"
            className="flex min-h-12 w-full items-center gap-2 rounded-[10px] bg-success-soft px-3 py-2 text-left text-[13px] text-success-ink"
            onClick={() => onMove({ field: last.field })}
            data-testid="measure-last"
          >
            <Check className="size-4 shrink-0" aria-hidden="true" />
            {t(last.rounded ? "lastRounded" : "last", {
              name: nameOf(last.value),
              value: formatValue(last.value.valueMm, last.value.unit),
              unit: tUnits(last.value.unit),
              mm: String(last.value.valueMm),
            })}
          </button>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">
          {t("step", { n: step + 1, total: steps.length })}
        </span>
        <div className="flex gap-1" aria-hidden="true">
          {steps.map((f, i) => (
            <span
              key={f.key}
              className={cn(
                "h-1.5 flex-1 rounded-full bg-[#D5DCE2]",
                set?.values.some((v) => v.field === f.key) && "bg-success",
                i === step && "bg-primary",
              )}
            />
          ))}
        </div>
      </div>

      <label htmlFor={`${id}-value`} className="text-xl leading-tight font-bold">
        {nameOf(field)}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id={`${id}-value`}
          className={cn(fieldClass, "min-h-16 min-w-0 flex-1 text-3xl font-bold tabular-nums")}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="next"
          maxLength={MAX_TYPED}
          value={form.typed}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-says`}
          // Back from the note: the next value replaces this one too.
          onFocus={(event) => event.target.select()}
          onChange={(event) => onTyped(event.target.value, event.timeStamp)}
          onKeyDown={(event) => {
            // The tape can be set to press Tab after a value: the same as Enter.
            if (event.key !== "Tab" || event.shiftKey || empty) return;
            event.preventDefault();
            onSubmit(event.timeStamp);
          }}
          data-testid="measure-value"
        />
        <div role="group" aria-label={t("unit")} className="flex shrink-0 gap-1">
          {measurementUnits.map((unit) => (
            <Button
              key={unit}
              type="button"
              variant={unit === form.unit ? "default" : "outline"}
              aria-pressed={unit === form.unit}
              className="min-h-16 w-12 px-0 text-base"
              disabled={busy !== null}
              onMouseDown={keepFocus}
              onClick={() => onUnit(unit)}
            >
              {tUnits(unit)}
            </Button>
          ))}
        </div>
      </div>
      <div id={`${id}-says`} className="min-h-5 text-sm">
        {problem ? (
          <p role="alert" className="text-destructive" data-testid="measure-problem">
            {problem}
          </p>
        ) : parsed.ok ? (
          <p className="text-ink-soft" data-testid="measure-preview">
            {t(parsed.rounded ? "previewRounded" : "preview", { mm: String(parsed.valueMm) })}
          </p>
        ) : null}
      </div>

      <Button
        type="submit"
        size="touch"
        className="min-h-[52px]"
        disabled={busy !== null}
        onMouseDown={keepFocus}
      >
        {busy === "value" && <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />}
        {t(step === steps.length - 1 ? "saveLast" : "saveNext")}
      </Button>
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-12"
          disabled={busy !== null}
          onMouseDown={keepFocus}
          onClick={() => onMove(-1)}
        >
          {t(step === 0 ? "toList" : "back")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-12"
          disabled={busy !== null || !empty}
          onMouseDown={keepFocus}
          onClick={() => onMove(1)}
        >
          {t("skip")}
        </Button>
      </div>

      <label className="mt-1 flex flex-col gap-1.5 text-sm font-semibold">
        {t("note")}
        <textarea
          className={cn(fieldClass, "min-h-20 py-2.5 font-normal")}
          value={form.note}
          maxLength={MEASUREMENT_LIMITS.maxNote}
          readOnly={busy !== null}
          onChange={(event) => onNote(event.target.value)}
        />
      </label>
      {onPhoto ? (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            className="min-h-12"
            disabled={busy !== null}
            onClick={() => photoInput.current?.click()}
          >
            {busy === "photo" ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Camera className="size-4" aria-hidden="true" />
            )}
            {t(busy === "photo" ? "photoSending" : photoFileId ? "photoReplace" : "photo")}
          </Button>
          <input
            ref={photoInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            aria-label={t("photo")}
            data-testid="measure-photo-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // The same picture may be chosen again after a refusal.
              event.target.value = "";
              if (file) onPhoto(file);
            }}
          />
          {photoFileId && set && (
            <ValuePhoto orderId={set.orderId} fileId={photoFileId} name={nameOf(field)} />
          )}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">{t("photoDemo")}</span>
      )}
    </form>
  );
}

function ValuePhoto({ orderId, fileId, name }: { orderId: string; fileId: string; name: string }) {
  const t = useTranslations("measurements.phone");
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a private photo from our own route, not a static asset
    <img
      src={`/api/orders/${orderId}/measurements/${fileId}?size=thumb`}
      alt={t("photoAlt", { name })}
      className="size-14 shrink-0 rounded-md bg-surface object-cover"
      data-testid="measure-photo"
    />
  );
}

/** One set as stored: where, by whom, and every value in the unit it was measured in. */
function SetCard({
  set,
  total,
  onOpen,
}: {
  set: PhoneMeasurementSet;
  /** Fields of its form. */
  total: number;
  /** Null for a set that this person or this visit cannot change. */
  onOpen: (() => void) | null;
}) {
  const t = useTranslations("measurements.phone");
  const tTemplates = useTranslations("measurements.templates");
  const locale = useLocale();
  const done = set.values.length;
  return (
    <article
      className="flex flex-col gap-2.5 rounded-[14px] border border-border bg-card p-3.5 text-[13.5px]"
      data-testid="measure-set"
    >
      <div className="flex flex-col">
        <h3 className="text-base font-bold">{set.place ?? t("noPlace")}</h3>
        <span className="text-xs text-muted-foreground">
          {tTemplates(`jobTypes.${set.jobType}`)}
          {" · "}
          {formatDayMonth(localDateOf(set.takenAt))} {formatClock(set.takenAt)}
          {set.takenBy.name && ` · ${set.takenBy.name}`}
        </span>
      </div>
      <dl className="flex flex-col gap-1.5">
        {set.values.map((v) => {
          const name = locale === "ru" ? v.labelRu : v.labelPt;
          return (
            <div key={v.field} className="flex items-center justify-between gap-3">
              <dt className="flex min-w-0 flex-col">
                {name}
                {v.note && <span className="text-xs break-words text-muted-foreground">{v.note}</span>}
              </dt>
              <dd className="flex shrink-0 items-center gap-2 font-semibold tabular-nums">
                {v.photoFileId && <ValuePhoto orderId={set.orderId} fileId={v.photoFileId} name={name} />}
                {formatValue(v.valueMm, v.unit)} {tTemplates(`units.${v.unit}`)}
              </dd>
            </div>
          );
        })}
      </dl>
      {onOpen && (
        <Button variant="outline" className="min-h-12" onClick={onOpen}>
          {done < total ? t("continue", { done, total }) : t("edit")}
        </Button>
      )}
    </article>
  );
}
