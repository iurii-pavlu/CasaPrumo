"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { cities } from "@/demo/company";
import type { CityId } from "@/demo/types";
import {
  AI_LIMITS,
  aiPromptLangs,
  aiPromptSegments,
  parsePromptForm,
  type AiPrompt,
  type AiPromptErrors,
  type AiPromptForm,
} from "@/lib/ai-visibility";
import { cn } from "@/lib/utils";
import {
  addStartingPromptsAction,
  savePromptAction,
  setPromptActiveAction,
  type AiActionResult,
} from "./actions";
import { Field, inputClass } from "./field";

/**
 * Settings → «Маркетинг» → «Вопросы для ИИ-ассистентов» (C-21, owner): what we ask the assistants.
 * In the demo the list is only shown.
 */
export function PromptsCard({ prompts, onServer }: { prompts: readonly AiPrompt[]; onServer: boolean }) {
  const t = useTranslations("aiVisibility.prompts");
  const tCity = useTranslations("cities");
  const tStatus = useTranslations("aiVisibility.status");
  const router = useRouter();
  /** The question in the form; "new" for a new one. */
  const [editing, setEditing] = useState<AiPrompt | "new" | null>(null);
  const [pending, start] = useTransition();
  const active = prompts.filter((p) => p.active).length;

  const run = (action: () => Promise<AiActionResult>) =>
    start(async () => {
      const { status } = await action();
      if (status !== "ok") toast.error(tStatus(status));
      // Changed elsewhere: the form holds an old version, so it closes and the list reloads.
      if (status === "ok" || status === "stale") {
        setEditing(null);
        router.refresh();
      }
    });

  return (
    <Card className="gap-4 p-4" data-testid="ai-prompts">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("title")}</CardLabel>
        <p className="text-[13px] text-ink-soft">{t("note")}</p>
        {!onServer && <p className="text-[13px] text-warning">{t("demo")}</p>}
      </div>

      {prompts.length === 0 ? (
        <p className="text-sm">{t("empty")}</p>
      ) : (
        <>
          <p className="text-[13px] text-muted-foreground">{t("count", { active, total: prompts.length })}</p>
          <ol className="flex flex-col">
            {prompts.map((p) => (
              <li
                key={p.id}
                className="flex items-start justify-between gap-3 border-t border-border py-2.5"
                data-testid="ai-prompt"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span
                    lang={p.lang}
                    className={cn("text-sm break-words", !p.active && "text-muted-foreground")}
                  >
                    {p.text}
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant="neutral">
                      {p.citySlug ? tCity(p.citySlug as CityId) : t("bothCities")}
                    </Badge>
                    <Badge variant="neutral">{p.service}</Badge>
                    {p.lang !== "pt" && <Badge variant="info">{t(`langs.${p.lang}`)}</Badge>}
                    {p.segment === "B2B" && <Badge variant="info">B2B</Badge>}
                    {!p.active && <Badge variant="warning">{t("off")}</Badge>}
                  </span>
                </div>
                {onServer && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11 shrink-0 md:size-9"
                    aria-label={t("edit", { text: p.text })}
                    onClick={() => setEditing(p)}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      {onServer && (
        <div className="flex flex-wrap gap-2">
          {prompts.length === 0 && (
            <Button
              className="min-h-11 md:min-h-9"
              disabled={pending}
              onClick={() => run(addStartingPromptsAction)}
            >
              {t("loadStarting")}
            </Button>
          )}
          <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => setEditing("new")}>
            {t("add")}
          </Button>
        </div>
      )}

      {editing && (
        <PromptDrawer
          key={editing === "new" ? "new" : editing.id}
          prompt={editing === "new" ? null : editing}
          pending={pending}
          onClose={() => setEditing(null)}
          onSave={(form) =>
            run(() =>
              savePromptAction(form, editing === "new" ? null : { id: editing.id, version: editing.version }),
            )
          }
          onToggle={(p) => run(() => setPromptActiveAction({ id: p.id, version: p.version }, !p.active))}
        />
      )}
    </Card>
  );
}

function PromptDrawer({
  prompt,
  pending,
  onClose,
  onSave,
  onToggle,
}: {
  prompt: AiPrompt | null;
  pending: boolean;
  onClose: () => void;
  onSave: (form: AiPromptForm) => void;
  onToggle: (prompt: AiPrompt) => void;
}) {
  const t = useTranslations("aiVisibility.prompts");
  const tCity = useTranslations("cities");
  const [form, setForm] = useState<AiPromptForm>({
    text: prompt?.text ?? "",
    lang: prompt?.lang ?? "pt",
    citySlug: prompt?.citySlug ?? "",
    service: prompt?.service ?? "",
    segment: prompt?.segment ?? "B2C",
  });
  const [errors, setErrors] = useState<AiPromptErrors>({});
  const set = (patch: Partial<AiPromptForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors({});
  };
  // The launched cities, and the question's own one if it is not among them.
  const slugs = cities.filter((c) => c.status === "active" || c.id === form.citySlug).map((c) => c.id);

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title={prompt ? t("editTitle") : t("addTitle")}
      description={t("formNote")}
    >
      <form
        className="flex flex-col gap-4"
        data-testid="ai-prompt-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const parsed = parsePromptForm(form);
          if (parsed.ok) onSave(form);
          else setErrors(parsed.errors);
        }}
      >
        <Field label={t("text")} error={errors.text} max={AI_LIMITS.maxQuestion}>
          <textarea
            className={inputClass}
            rows={3}
            value={form.text}
            aria-invalid={errors.text ? true : undefined}
            onChange={(e) => set({ text: e.target.value })}
          />
        </Field>
        <Field label={t("service")} error={errors.service} max={AI_LIMITS.maxService}>
          <input
            className={inputClass}
            value={form.service}
            aria-invalid={errors.service ? true : undefined}
            onChange={(e) => set({ service: e.target.value })}
          />
        </Field>
        <Field label={t("city")} error={errors.citySlug}>
          <select
            className={inputClass}
            value={form.citySlug}
            onChange={(e) => set({ citySlug: e.target.value })}
          >
            <option value="">{t("bothCities")}</option>
            {slugs.map((slug) => (
              <option key={slug} value={slug}>
                {tCity(slug)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("lang")} error={errors.lang}>
          <select className={inputClass} value={form.lang} onChange={(e) => set({ lang: e.target.value })}>
            {aiPromptLangs.map((lang) => (
              <option key={lang} value={lang}>
                {t(`langs.${lang}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("segment")} error={errors.segment}>
          <select
            className={inputClass}
            value={form.segment}
            onChange={(e) => set({ segment: e.target.value })}
          >
            {aiPromptSegments.map((segment) => (
              <option key={segment} value={segment}>
                {t(`segments.${segment}`)}
              </option>
            ))}
          </select>
        </Field>
        <Button type="submit" size="touch" disabled={pending}>
          {t("save")}
        </Button>
        {prompt && (
          <Button
            type="button"
            variant="outline"
            size="touch"
            disabled={pending}
            onClick={() => onToggle(prompt)}
          >
            {prompt.active ? t("turnOff") : t("turnOn")}
          </Button>
        )}
      </form>
    </Drawer>
  );
}
