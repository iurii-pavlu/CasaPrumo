"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Camera, CheckCheck } from "lucide-react";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import type { ServiceCase } from "@/demo/cases";
import type { Client } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { CASE_TEXT_MAX, CASE_TEXT_MIN } from "./case-form";
import { caseWhatsAppText } from "./cases";
import { ownerName, shortDateTime, SlaCell } from "./cases-tab";
import { useOrdersLookups } from "./orders-context";

interface Props {
  serviceCase: ServiceCase;
  client: Client;
  now: string;
  onWhatsApp: () => void | Promise<void>;
  onResolve: (resolution: string) => void | Promise<void>;
  onOpenOrder: () => void;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2 text-[13px] last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

/**
 * Case sheet (S-06): description, client photos, history, resolution, and the
 * one-tap WhatsApp message in Portuguese. Closing asks what was done.
 */
export function CaseSheet({ serviceCase: c, client, now, onWhatsApp, onResolve, onOpenOrder }: Props) {
  const t = useTranslations("orders.cases");
  const locale = useLocale() as Locale;
  const { people } = useOrdersLookups();
  const [resolution, setResolution] = useState("");
  const [closing, setClosing] = useState(false);
  const resolved = c.status === "resolved";

  return (
    <div className="flex flex-col gap-4 text-[13px]" data-testid="case-sheet">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip tone={c.type === "complaint" ? "red" : "neutral"}>{t(`type.${c.type}`)}</StatusChip>
        <StatusChip tone={c.status === "open" ? "red" : c.status === "in_progress" ? "amber" : "green"}>
          {t(`status.${c.status}`)}
        </StatusChip>
      </div>

      <dl className="flex flex-col gap-2">
        <Row label={t("col.order")}>
          <button type="button" onClick={onOpenOrder} className="font-semibold text-primary hover:underline">
            {c.orderNumber}
          </button>
        </Row>
        <Row label={t("col.opened")}>{shortDateTime(c.openedAt)}</Row>
        <Row label={t("col.sla")}>
          <SlaCell c={c} now={now} />
        </Row>
        <Row label={t("col.owner")}>{ownerName(people, c.ownerId, locale)}</Row>
        <Row label={t("sheet.phone")}>{client.phoneMasked}</Row>
      </dl>

      <section className="flex flex-col gap-1.5">
        <CardLabel>{t("sheet.description")}</CardLabel>
        <p>{c.description[locale]}</p>
        <div className="flex flex-wrap gap-1.5" data-testid="case-photos">
          {Array.from({ length: c.photos }, (_, i) => (
            <span
              key={i}
              role="img"
              aria-label={t("sheet.photoAlt", { index: i + 1 })}
              className="flex size-14 items-center justify-center rounded-md bg-surface text-muted-foreground"
            >
              <Camera className="size-4" aria-hidden="true" />
            </span>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-1.5">
        <CardLabel>{t("sheet.timeline")}</CardLabel>
        <ol className="flex flex-col gap-1.5" data-testid="case-timeline">
          {c.timeline.map((e, i) => (
            <li key={i} className="flex gap-2">
              <span className="shrink-0 text-muted-foreground tabular-nums">{shortDateTime(e.at)}</span>
              <span>{e.text[locale]}</span>
            </li>
          ))}
        </ol>
      </section>

      {resolved ? (
        <section className="flex flex-col gap-1.5" data-testid="case-resolution">
          <CardLabel>{t("sheet.resolution")}</CardLabel>
          <p>{c.resolution?.[locale]}</p>
        </section>
      ) : (
        <>
          <section className="flex flex-col gap-1.5">
            <CardLabel>{t("sheet.message")}</CardLabel>
            <p lang="pt-BR" className="rounded-lg bg-surface px-3 py-2 text-ink" data-testid="case-message">
              {caseWhatsAppText(c.type, client.firstName)}
            </p>
            <Button variant="whatsapp" onClick={() => void onWhatsApp()} className="min-h-11 font-semibold">
              {t("sheet.whatsapp")}
            </Button>
          </section>

          {closing ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (resolution.trim().length < CASE_TEXT_MIN) return;
                void onResolve(resolution);
                setClosing(false);
                setResolution("");
              }}
            >
              <label className="flex flex-col gap-1">
                <span className="text-ink-soft">{t("sheet.resolution")}</span>
                <textarea
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                  placeholder={t("sheet.resolutionPlaceholder")}
                  rows={3}
                  required
                  minLength={CASE_TEXT_MIN}
                  maxLength={CASE_TEXT_MAX}
                  className="rounded-md border border-input bg-card px-2 py-1.5"
                />
              </label>
              <div className="flex gap-2">
                <Button
                  type="submit"
                  disabled={resolution.trim().length < CASE_TEXT_MIN}
                  className="min-h-11 flex-1 font-semibold"
                >
                  <CheckCheck aria-hidden="true" />
                  {t("sheet.confirmResolve")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setClosing(false)}
                  className="min-h-11"
                >
                  {t("sheet.cancel")}
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="outline" onClick={() => setClosing(true)} className="min-h-11 font-semibold">
              {t("sheet.resolve")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
