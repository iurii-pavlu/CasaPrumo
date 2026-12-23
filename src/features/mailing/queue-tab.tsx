"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Check, MessageCircle, Send } from "lucide-react";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import type { MailingTemplate } from "@/demo/mailing";
import type { Locale } from "@/i18n/config";
import { segmentSummary, type ClientRow, type SegmentFilters } from "@/features/orders/segments";
import { nextToOpen, queueCounters, type QueueItem } from "./logic";

interface Props {
  /** Clients of the segment (consented or not), after the city tab. */
  rows: readonly ClientRow[];
  segment: SegmentFilters;
  /** The segment came from Orders → Клиенты. */
  fromClients: boolean;
  templates: readonly MailingTemplate[];
  templateCode: string;
  onTemplateChange: (code: string) => void;
  queue: readonly QueueItem[];
  onPrepare: () => void;
  /** False when the person may only look at Mailing: no prepare, open or mark buttons. */
  canEdit?: boolean;
  /** The server is preparing the chats. */
  preparing?: boolean;
  onOpen: (item: QueueItem) => void;
  onOpenNext: () => void;
  onSent: (item: QueueItem) => void;
}

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

function monthName(month: number, locale: Locale, year?: number): string {
  return new Date(Date.UTC(year ?? 2026, month - 1, 1)).toLocaleDateString(locale, {
    month: "long",
    year: year ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

/**
 * Очередь (S-20): segment → prepared chats. Bulk mode opens the next chat one
 * by one; the owner sends it in WhatsApp and marks it here. Counters: prepared /
 * opened / marked as sent. Non-consented clients are named as a count only.
 */
export function QueueTab({
  rows,
  segment,
  fromClients,
  templates,
  templateCode,
  onTemplateChange,
  queue,
  onPrepare,
  canEdit = true,
  preparing = false,
  onOpen,
  onOpenNext,
  onSent,
}: Props) {
  const t = useTranslations("mailing.queue");
  const tClients = useTranslations("orders.clients");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const summary = segmentSummary(rows);
  const counters = queueCounters(queue);
  const next = nextToOpen(queue);

  const chips: string[] = [];
  if (segment.city !== "all") chips.push(tCities(segment.city));
  if (segment.lastOrder === "none") chips.push(`${tClients("f.lastOrder")}: ${tClients("neverPaid")}`);
  else if (segment.lastOrder !== "any")
    chips.push(
      `${tClients("f.lastOrder")}: ${monthName(Number(segment.lastOrder.slice(5)), locale, Number(segment.lastOrder.slice(0, 4)))}`,
    );
  if (segment.birthMonth !== null)
    chips.push(`${tClients("f.birthMonth")}: ${monthName(segment.birthMonth, locale)}`);
  if (segment.service !== "any")
    chips.push(`${tClients("f.service")}: ${tClients(`service.${segment.service}`)}`);
  if (segment.spend !== "any") chips.push(`${tClients("f.spend")}: ${tClients(`spend.${segment.spend}`)}`);
  for (const tag of segment.tags) chips.push(tClients(`tag.${tag}`));

  const statusChip = (item: QueueItem) =>
    item.status === "sent_marked" ? (
      <StatusChip tone="green">
        <Check className="size-3" aria-hidden="true" />
        {t("status.sent_marked")}
      </StatusChip>
    ) : (
      <StatusChip tone={item.status === "opened" ? "amber" : "neutral"}>
        {t(`status.${item.status}`)}
      </StatusChip>
    );

  return (
    <div className="flex flex-col gap-3" data-testid="mailing-queue">
      <Card className="gap-3 p-4" data-testid="queue-segment">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardLabel>{fromClients ? t("segmentFromClients") : t("segmentAll")}</CardLabel>
          <Link href="/orders?tab=clients" className="text-[13px] font-semibold text-primary hover:underline">
            {t("changeSegment")}
          </Link>
        </div>
        {chips.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("filtersLabel")}>
            {chips.map((chip) => (
              <li key={chip} className="rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-ink-soft">
                {chip}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[13px]" data-testid="queue-summary">
          {t("summary", { total: summary.total, recipients: summary.recipients })}
          {summary.withoutConsent > 0 && (
            <>
              {" · "}
              <b className="rounded bg-warning-soft px-1.5 font-semibold" data-testid="queue-excluded">
                {t("excluded", { count: summary.withoutConsent })}
              </b>
            </>
          )}
        </p>
        <div className="flex flex-col gap-2 md:flex-row md:items-end">
          <label className="flex flex-col gap-1 text-[13px] md:w-72">
            <span className="text-ink-soft">{t("template")}</span>
            <select value={templateCode} onChange={(e) => onTemplateChange(e.target.value)} className={field}>
              {templates.map((tpl) => (
                <option key={tpl.code} value={tpl.code}>
                  {tpl.code} · {tpl.name[locale]}
                </option>
              ))}
            </select>
          </label>
          {canEdit && (
            <Button
              onClick={onPrepare}
              disabled={summary.recipients === 0 || preparing}
              className="min-h-11 font-semibold md:min-h-9"
            >
              <Send aria-hidden="true" />
              {t("prepare", { count: summary.recipients })}
            </Button>
          )}
        </div>
        {summary.recipients === 0 && (
          <p className="text-[13px] text-muted-foreground" data-testid="queue-nobody">
            {t("nobody")}
          </p>
        )}
      </Card>

      {queue.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2" data-testid="queue-counters">
            <KpiTile label={t("counters.prepared")} value={String(counters.prepared)} />
            <KpiTile label={t("counters.opened")} value={String(counters.opened)} />
            <KpiTile label={t("counters.sent")} value={String(counters.sent)} />
          </div>

          {canEdit && (
            <Button
              variant="whatsapp"
              onClick={onOpenNext}
              disabled={!next}
              className="min-h-11 font-semibold md:self-start"
            >
              <MessageCircle aria-hidden="true" />
              {next ? t("openNext", { name: next.firstName }) : t("allOpened")}
            </Button>
          )}

          <div role="list" aria-label={t("listLabel")} className="flex flex-col gap-2">
            {queue.map((item) => (
              <Card
                key={item.clientId}
                role="listitem"
                className="gap-2 p-4 text-[13px]"
                data-testid={`queue-item-${item.clientId}`}
                data-status={item.status}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-base font-semibold">{item.firstName}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{item.phoneMasked}</span>
                  </div>
                  {statusChip(item)}
                </div>
                <p lang="pt-BR" className="rounded-lg bg-surface px-3 py-2 text-ink">
                  {item.text}
                </p>
                {canEdit && item.status === "prepared" && (
                  <Button
                    variant="outline"
                    onClick={() => onOpen(item)}
                    className="min-h-11 self-start font-semibold"
                  >
                    {t("openChat")}
                  </Button>
                )}
                {canEdit && item.status === "opened" && (
                  <Button
                    variant="success"
                    onClick={() => onSent(item)}
                    className="min-h-11 self-start font-semibold"
                  >
                    <Check aria-hidden="true" />
                    {t("markSent")}
                  </Button>
                )}
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
