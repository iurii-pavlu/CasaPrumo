"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { MailingTemplate } from "@/demo/mailing";
import { renderTemplate } from "./logic";
import {
  LIMITS,
  parseTemplateDraft,
  unknownVariables,
  type TemplateDraft,
  type TemplateField,
} from "./template-rules";

/** Name used in the preview, as on the cards. */
const PREVIEW_NAME = "Ana";

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

/** The longest text a field takes. */
const limitOf = (key: TemplateField): number =>
  key === "body" || key === "promo"
    ? LIMITS[key]
    : key === "purposeRu" || key === "purposePt"
      ? LIMITS.purpose
      : key === "code"
        ? 20
        : LIMITS.name;

export const draftOf = (tpl: MailingTemplate | null): TemplateDraft => ({
  code: tpl?.code ?? "",
  nameRu: tpl?.name.ru ?? "",
  namePt: tpl?.name["pt-BR"] ?? "",
  purposeRu: tpl?.purpose.ru ?? "",
  purposePt: tpl?.purpose["pt-BR"] ?? "",
  body: tpl?.body ?? "",
  promo: tpl?.promo ?? "",
});

interface Props {
  /** The template being changed, `"new"` for a new one, null = closed. */
  editing: MailingTemplate | "new" | null;
  saving: boolean;
  onCancel: () => void;
  onSave: (draft: TemplateDraft) => void;
}

/**
 * Add or change a marketing template (B-35b, A-31): RU and PT-BR names, the
 * PT-BR text with `{nome}` / `{promo}`, the offer, and a live preview. The
 * code is fixed once the template exists. The server checks the same rules.
 */
export function TemplateDialog({ editing, saving, onCancel, onSave }: Props) {
  const open = editing !== null;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      {open && (
        <TemplateForm
          key={editing === "new" ? "new" : editing.code}
          template={editing === "new" ? null : editing}
          saving={saving}
          onCancel={onCancel}
          onSave={onSave}
        />
      )}
    </Dialog>
  );
}

function TemplateForm({
  template,
  saving,
  onCancel,
  onSave,
}: {
  template: MailingTemplate | null;
  saving: boolean;
  onCancel: () => void;
  onSave: (draft: TemplateDraft) => void;
}) {
  const t = useTranslations("mailing.edit");
  const [draft, setDraft] = useState<TemplateDraft>(() => draftOf(template));
  const [tried, setTried] = useState(false);
  const parsed = parseTemplateDraft(draft);
  const problems = parsed.ok ? {} : parsed.problems;
  const usesPromo = /\{promo\}/.test(draft.body);
  const set = (key: TemplateField) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }));

  const problem = (key: TemplateField) => {
    const p = problems[key];
    if (!p || !tried) return null;
    return (
      <span className="text-xs text-destructive" role="alert">
        {p === "unknownVariable"
          ? t("problem.unknownVariable", {
              names: unknownVariables(draft.body)
                .map((v) => `{${v}}`)
                .join(", "),
            })
          : t(`problem.${p}`, { max: limitOf(key) })}
      </span>
    );
  };
  const submit = () => {
    setTried(true);
    if (parsed.ok) onSave(draft);
  };

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto" data-testid="template-dialog">
      <DialogHeader>
        <DialogTitle>{template ? t("titleEdit", { code: template.code }) : t("titleNew")}</DialogTitle>
        <DialogDescription>{t("lead")}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3 text-[13px]">
        {!template && (
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("code")}</span>
            <input
              value={draft.code}
              onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value.toUpperCase() }))}
              className={`${field} font-mono`}
              maxLength={20}
              autoCapitalize="characters"
              name="code"
            />
            <span className="text-xs text-muted-foreground">{t("codeHint")}</span>
            {problem("code")}
          </label>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("nameRu")}</span>
            <input value={draft.nameRu} onChange={set("nameRu")} className={field} name="nameRu" />
            {problem("nameRu")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("namePt")}</span>
            <input
              value={draft.namePt}
              onChange={set("namePt")}
              className={field}
              lang="pt-BR"
              name="namePt"
            />
            {problem("namePt")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("purposeRu")}</span>
            <input value={draft.purposeRu} onChange={set("purposeRu")} className={field} name="purposeRu" />
            {problem("purposeRu")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("purposePt")}</span>
            <input
              value={draft.purposePt}
              onChange={set("purposePt")}
              className={field}
              lang="pt-BR"
              name="purposePt"
            />
            {problem("purposePt")}
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("body")}</span>
          <textarea
            value={draft.body}
            onChange={set("body")}
            rows={5}
            lang="pt-BR"
            name="body"
            className="w-full rounded-md border border-input bg-card px-2 py-1.5 text-[13px]"
          />
          <span className="text-xs text-muted-foreground">{t("bodyHint")}</span>
          {problem("body")}
        </label>
        {usesPromo && (
          <label className="flex flex-col gap-1">
            <span className="text-ink-soft">{t("promo")}</span>
            <input value={draft.promo} onChange={set("promo")} className={field} lang="pt-BR" name="promo" />
            {problem("promo")}
          </label>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("preview", { name: PREVIEW_NAME })}</span>
          <p
            lang="pt-BR"
            className="whitespace-pre-line rounded-lg bg-surface px-3 py-2 text-ink"
            data-testid="template-dialog-preview"
          >
            {draft.body.trim()
              ? renderTemplate(draft.body, { nome: PREVIEW_NAME, ...(usesPromo && { promo: draft.promo }) })
              : "—"}
          </p>
        </div>
        {template && <p className="text-xs text-muted-foreground">{t("preparedKeep")}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" className="min-h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button className="min-h-11 font-semibold" onClick={submit} disabled={saving}>
          {t("save")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
