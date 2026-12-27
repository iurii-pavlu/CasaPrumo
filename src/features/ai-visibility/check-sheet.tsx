"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import {
  AI_LIMITS,
  aiEngines,
  parseCheckForm,
  questionsLeft,
  type AiCheckErrors,
  type AiCheckForm,
  type AiEngine,
  type AiVisibilityData,
} from "@/lib/ai-visibility";
import { uploadCheck } from "./check-upload";
import { Field, inputClass } from "./field";

/**
 * «Записать проверку» (C-21): what one assistant answered to one question on the phone. After a save
 * the form stays open on the next question not yet asked this month, so a round is one sitting.
 */
export function CheckSheet({ data, onClose }: { data: AiVisibilityData; onClose: () => void }) {
  const t = useTranslations("aiVisibility.check");
  const router = useRouter();
  const [engine, setEngine] = useState<AiEngine>(
    () => aiEngines.find((e) => questionsLeft(data, e).length > 0) ?? aiEngines[0],
  );
  /** Questions saved since the sheet opened: the page's data may still be on its way. */
  const [saved, setSaved] = useState<readonly string[]>([]);
  const leftFor = (e: AiEngine, done: readonly string[]) =>
    questionsLeft(data, e).filter((p) => !done.includes(`${e}:${p.id}`));
  const blank = (e: AiEngine, done: readonly string[]): AiCheckForm => ({
    promptId: (leftFor(e, done)[0] ?? data.prompts[0])?.id ?? "",
    engine: e,
    mentioned: "",
    position: "",
    competitors: "",
    excerpt: "",
  });
  const [form, setForm] = useState<AiCheckForm>(() => blank(engine, []));
  const [errors, setErrors] = useState<AiCheckErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const question = data.prompts.find((p) => p.id === form.promptId);
  const left = leftFor(engine, saved).length;
  const set = (patch: Partial<AiCheckForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors({});
    setFailure(null);
  };
  const startOver = (e: AiEngine, done: readonly string[]) => {
    setEngine(e);
    setForm(blank(e, done));
    setErrors({});
    setFailure(null);
    if (fileInput.current) fileInput.current.value = "";
  };

  const save = async () => {
    const parsed = parseCheckForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = data.onServer
      ? await uploadCheck(form, fileInput.current?.files?.[0] ?? null)
      : { status: "demo" as const };
    setBusy(false);
    if (result.status !== "ok") {
      if ("errors" in result && result.errors) setErrors(result.errors);
      setFailure(t(`status.${result.status}`));
      return;
    }
    const done = [...saved, `${engine}:${form.promptId}`];
    setSaved(done);
    toast.success(t("saved"));
    router.refresh();
    if (leftFor(engine, done).length > 0) startOver(engine, done);
    else onClose();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(question?.text ?? "");
      toast(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  };

  return (
    <Drawer open onOpenChange={(open) => !open && onClose()} title={t("title")} description={t("how")}>
      <form
        className="flex flex-col gap-4"
        data-testid="ai-check-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label={t("engine")}
          hint={t("left", { left, total: data.prompts.length })}
          error={errors.engine}
        >
          <select
            className={inputClass}
            value={engine}
            onChange={(e) => startOver(e.target.value as AiEngine, saved)}
          >
            {aiEngines.map((e) => (
              <option key={e} value={e}>
                {t(`engines.${e}`)}
              </option>
            ))}
          </select>
        </Field>

        <Field label={t("question")} error={errors.promptId}>
          <select
            className={inputClass}
            value={form.promptId}
            onChange={(e) => set({ promptId: e.target.value })}
          >
            {data.prompts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.text}
              </option>
            ))}
          </select>
        </Field>
        {question && (
          <div className="flex items-start justify-between gap-2 rounded-lg bg-surface p-3 text-sm">
            <span lang={question.lang}>{question.text}</span>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 shrink-0 md:min-h-9"
              onClick={() => void copy()}
            >
              <Copy aria-hidden="true" />
              {t("copy")}
            </Button>
          </div>
        )}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-semibold text-ink-soft">{t("mentioned")}</legend>
          <div className="flex gap-2">
            {(["yes", "no"] as const).map((value) => (
              <label
                key={value}
                className="flex min-h-11 flex-1 items-center gap-2 rounded-md border border-input bg-card px-3 text-sm has-checked:border-primary has-checked:bg-accent-soft"
              >
                <input
                  type="radio"
                  name="mentioned"
                  value={value}
                  checked={form.mentioned === value}
                  onChange={() => set({ mentioned: value })}
                />
                {t(value)}
              </label>
            ))}
          </div>
          {errors.mentioned && (
            <span className="text-sm text-destructive" role="alert">
              {t("mentionedMissing")}
            </span>
          )}
        </fieldset>

        {form.mentioned === "yes" && (
          <Field
            label={t("position")}
            hint={t("positionHint")}
            error={errors.position}
            max={AI_LIMITS.maxPosition}
          >
            <input
              className={inputClass}
              inputMode="numeric"
              value={form.position}
              aria-invalid={errors.position ? true : undefined}
              onChange={(e) => set({ position: e.target.value })}
            />
          </Field>
        )}
        <Field label={t("competitors")} hint={t("competitorsHint")} error={errors.competitors}>
          <textarea
            className={inputClass}
            rows={3}
            value={form.competitors}
            aria-invalid={errors.competitors ? true : undefined}
            onChange={(e) => set({ competitors: e.target.value })}
          />
        </Field>
        <Field
          label={t("excerpt")}
          hint={t("excerptHint", { max: AI_LIMITS.maxExcerpt })}
          error={errors.excerpt}
          max={AI_LIMITS.maxExcerpt}
        >
          <textarea
            className={inputClass}
            rows={3}
            value={form.excerpt}
            aria-invalid={errors.excerpt ? true : undefined}
            onChange={(e) => set({ excerpt: e.target.value })}
          />
        </Field>
        <Field label={t("screenshot")} hint={t("screenshotHint")}>
          <input ref={fileInput} type="file" accept="image/*" className="text-sm font-normal" />
        </Field>

        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
        <Button type="submit" size="touch" disabled={busy}>
          {t("save")}
        </Button>
      </form>
    </Drawer>
  );
}
