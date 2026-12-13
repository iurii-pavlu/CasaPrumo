"use client";

import { useLocale, useTranslations } from "next-intl";
import { Check, MessageCircleReply } from "lucide-react";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { followUpText, type FollowUp } from "@/demo/leads";
import type { Client } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatClock, formatDate, formatDayParts } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import type { FollowUpQueue } from "./follow-ups";
import type { BoardOrder } from "./logic";

interface Props {
  queue: FollowUpQueue;
  orders: readonly BoardOrder[];
  clientById: ReadonlyMap<string, Client>;
  today: string;
  onOpenWhatsApp: (item: FollowUp) => void;
  onReplied: (item: FollowUp) => void;
  onOpenOrder: (number: string) => void;
}

/**
 * "К дожиму сегодня" (S-08, docs/BACKEND.md §4.3): quotes without an answer
 * whose +24 h or +72 h reminder is due today, with the PT-BR text ready.
 * "Открыть WhatsApp" marks the item as sent; "Клиент ответил" cancels the rest.
 */
export function FollowUpsTab({
  queue,
  orders,
  clientById,
  today,
  onOpenWhatsApp,
  onReplied,
  onOpenOrder,
}: Props) {
  const t = useTranslations("orders.followUps");
  const locale = useLocale() as Locale;
  const orderByNumber = new Map(orders.map((o) => [o.number, o]));

  const when = (f: FollowUp) => {
    const day = f.dueAt.slice(0, 10);
    const { weekday, date } = formatDayParts(day, locale);
    return day === today
      ? t("dueToday", { time: formatClock(f.dueAt) })
      : t("dueOn", { weekday, date, time: formatClock(f.dueAt) });
  };

  const row = (f: FollowUp, upcoming: boolean) => {
    const order = orderByNumber.get(f.orderNumber);
    const client = order ? clientById.get(order.clientId) : undefined;
    if (!order || !client) return null;
    const done = f.status !== "pending";
    return (
      <Card
        key={f.id}
        role="listitem"
        className="gap-2 p-4 text-[13px]"
        data-testid={`follow-up-${f.id}`}
        data-status={f.status}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => onOpenOrder(order.number)}
              className="self-start text-left text-base font-semibold hover:underline"
            >
              {client.firstName} · {order.number}
            </button>
            <span className="text-ink-soft">
              {order.title[locale]}
              {order.amountCents !== null && (
                <>
                  {" · "}
                  <b className="font-semibold text-ink tabular-nums">{formatMoneyWhole(order.amountCents)}</b>
                </>
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("sent", { date: formatDate(f.quoteSentOn).slice(0, 5) })} · {when(f)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <StatusChip tone={f.kind === "ultimo_72h" ? "amber" : "neutral"}>
              {t(`kind.${f.kind}`)}
            </StatusChip>
            {f.status !== "pending" && (
              <StatusChip tone="green">
                <Check className="size-3" aria-hidden="true" />
                {t(`status.${f.status}`)}
              </StatusChip>
            )}
          </div>
        </div>
        {!upcoming && (
          <>
            <p lang="pt-BR" className="rounded-lg bg-surface px-3 py-2 text-ink">
              {followUpText(f.kind, client.firstName)}
            </p>
            {!done && (
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => onOpenWhatsApp(f)}
                  className="min-h-11 flex-1 bg-whatsapp font-semibold text-whatsapp-ink hover:bg-whatsapp/90 md:flex-none"
                >
                  {t("openWhatsApp")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => onReplied(f)}
                  className="min-h-11 flex-1 font-semibold md:flex-none"
                >
                  <MessageCircleReply aria-hidden="true" />
                  {t("replied")}
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-3" data-testid="follow-ups">
      <p className="text-xs text-muted-foreground">{t("rule")}</p>
      {queue.pendingToday === 0 && (
        <Card className="p-4 text-sm font-semibold" data-testid="follow-ups-done">
          {t("empty")}
        </Card>
      )}
      {queue.today.length > 0 && (
        <div role="list" aria-label={t("todayLabel")} className="flex flex-col gap-2">
          {queue.today.map((f) => row(f, false))}
        </div>
      )}
      {queue.upcoming.length > 0 && (
        <div className="flex flex-col gap-2">
          <CardLabel>{t("upcoming")}</CardLabel>
          <div role="list" aria-label={t("upcoming")} className="flex flex-col gap-2">
            {queue.upcoming.map((f) => row(f, true))}
          </div>
        </div>
      )}
    </div>
  );
}
