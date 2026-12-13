"use client";

import { useLocale, useTranslations } from "next-intl";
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
  onUse: (code: string) => void;
}

/**
 * Шаблоны (S-20): code, PT-BR body with `{nome}` / `{promo}` and a preview.
 * Client-facing text is always PT-BR; labels follow the UI language.
 * Editing templates comes with Phase B (`settings` / WhatsApp Cloud API).
 */
export function TemplatesTab({ templates, onUse }: Props) {
  const t = useTranslations("mailing.templates");
  const locale = useLocale() as Locale;

  return (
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
            <p lang="pt-BR" className="rounded-lg border border-dashed px-3 py-2 text-ink-soft">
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
          <Button
            variant="outline"
            className="min-h-11 self-start font-semibold"
            onClick={() => onUse(tpl.code)}
          >
            {t("use")}
          </Button>
        </Card>
      ))}
    </div>
  );
}
