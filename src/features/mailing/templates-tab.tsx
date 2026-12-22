"use client";

import { useLocale, useTranslations } from "next-intl";
import { Archive, Pencil, Plus, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { MailingTemplate } from "@/demo/mailing";
import type { Locale } from "@/i18n/config";
import { renderTemplate } from "./logic";

/** Name used in the preview of every template. */
const PREVIEW_NAME = "Ana";

interface Props {
  templates: readonly MailingTemplate[];
  /** Templates in the archive (B-35b). */
  archived: readonly MailingTemplate[];
  onUse: (code: string) => void;
  /** Absent when the person may not change Mailing: the buttons go. */
  onNew?: () => void;
  onEdit?: (template: MailingTemplate) => void;
  onArchive?: (template: MailingTemplate) => void;
  onRestore?: (template: MailingTemplate) => void;
}

/**
 * Шаблоны (S-20): code, PT-BR body with `{nome}` / `{promo}` and a preview.
 * Client-facing text is always PT-BR; labels follow the UI language.
 * The owner or a manager adds, changes and archives templates (B-35b).
 */
export function TemplatesTab({ templates, archived, onUse, onNew, onEdit, onArchive, onRestore }: Props) {
  const t = useTranslations("mailing.templates");
  const locale = useLocale() as Locale;

  return (
    <div className="flex flex-col gap-3">
      {onNew && (
        <Button variant="outline" className="min-h-11 self-start font-semibold" onClick={onNew}>
          <Plus aria-hidden="true" />
          {t("new")}
        </Button>
      )}
      {templates.length === 0 && (
        <p className="text-[13px] text-muted-foreground" data-testid="templates-empty">
          {t("empty")}
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2" role="list" aria-label={t("label")}>
        {templates.map((tpl) => (
          <Card
            key={tpl.code}
            role="listitem"
            className="gap-3 p-4 text-[13px]"
            data-testid={`template-${tpl.code}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-base font-semibold">{tpl.name[locale]}</span>
                <span className="text-ink-soft">{tpl.purpose[locale]}</span>
              </div>
              <Badge variant="neutral" className="font-mono">
                {tpl.code}
              </Badge>
            </div>
            <div className="flex flex-col gap-1">
              <CardLabel>{t("body")}</CardLabel>
              <p
                lang="pt-BR"
                className="whitespace-pre-line rounded-lg border border-dashed px-3 py-2 text-ink-soft"
              >
                {tpl.body}
              </p>
              <span className="text-xs text-muted-foreground">
                {tpl.promo ? t("vars", { promo: tpl.promo }) : t("varsNoPromo")}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <CardLabel>{t("preview", { name: PREVIEW_NAME })}</CardLabel>
              <p
                lang="pt-BR"
                className="rounded-lg bg-surface px-3 py-2 text-ink"
                data-testid="template-preview"
              >
                {renderTemplate(tpl.body, { nome: PREVIEW_NAME, promo: tpl.promo })}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="min-h-11 font-semibold" onClick={() => onUse(tpl.code)}>
                {t("use")}
              </Button>
              {onEdit && (
                <Button variant="ghost" className="min-h-11" onClick={() => onEdit(tpl)}>
                  <Pencil aria-hidden="true" />
                  {t("edit")}
                </Button>
              )}
              {onArchive && (
                <Button variant="ghost" className="min-h-11" onClick={() => onArchive(tpl)}>
                  <Archive aria-hidden="true" />
                  {t("archive")}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>
      {archived.length > 0 && (
        <Card className="gap-2 p-4 text-[13px]" data-testid="templates-archived">
          <CardLabel>{t("archivedLabel")}</CardLabel>
          <ul className="flex flex-col gap-1">
            {archived.map((tpl) => (
              <li key={tpl.code} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-mono">{tpl.code}</span> · {tpl.name[locale]}
                </span>
                {onRestore && (
                  <Button variant="ghost" className="min-h-11" onClick={() => onRestore(tpl)}>
                    <Undo2 aria-hidden="true" />
                    {t("restore")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
