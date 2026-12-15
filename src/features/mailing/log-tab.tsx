"use client";

import { useTranslations } from "next-intl";
import { Check, MessageCircle } from "lucide-react";
import { StatusChip } from "@/components/blocks/status-chip";
import { Card } from "@/components/ui/card";
import type { MailingLogEntry } from "@/demo/mailing";
import type { Client } from "@/demo/types";
import { formatClock, formatDate } from "@/lib/dates";
import { sortedLog } from "./logic";

/**
 * Журнал отправок (S-20): every chat opened and every message marked as sent,
 * newest first. WhatsApp does not report delivery for wa.me links, so "sent"
 * is the owner's own mark. Phase B writes the same actions to the audit
 * journal (`send_prepared`, docs/BACKEND.md §3.7).
 */
export function LogTab({
  entries,
  clients,
}: {
  entries: readonly MailingLogEntry[];
  clients: readonly Client[];
}) {
  const t = useTranslations("mailing.log");
  const nameOf = new Map(clients.map((c) => [c.id, c.firstName]));
  const rows = sortedLog(entries);

  return (
    <div className="flex flex-col gap-2" data-testid="mailing-log">
      <p className="text-xs text-muted-foreground">{t("note")}</p>
      <Card className="gap-0 p-0">
        <div className="hidden grid-cols-[9rem_minmax(0,1fr)_7rem_12rem] gap-3 border-b px-4 py-2 text-xs font-semibold text-ink-soft md:grid">
          <span>{t("col.time")}</span>
          <span>{t("col.client")}</span>
          <span>{t("col.template")}</span>
          <span>{t("col.action")}</span>
        </div>
        <ul aria-label={t("label")}>
          {rows.map((e) => (
            <li
              key={e.id}
              data-testid="log-row"
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-b px-4 py-2.5 text-[13px] last:border-b-0 md:grid-cols-[9rem_minmax(0,1fr)_7rem_12rem] md:items-center"
            >
              <span className="text-xs text-muted-foreground tabular-nums md:order-none md:text-[13px]">
                {formatDate(e.at)} {formatClock(e.at)}
              </span>
              <span className="row-span-2 self-center justify-self-end md:order-last md:row-span-1 md:justify-self-start">
                {e.status === "sent_marked" ? (
                  <StatusChip tone="green">
                    <Check className="size-3" aria-hidden="true" />
                    {t("action.sent_marked")}
                  </StatusChip>
                ) : (
                  <StatusChip tone="neutral">
                    <MessageCircle className="size-3" aria-hidden="true" />
                    {t("action.opened")}
                  </StatusChip>
                )}
              </span>
              <span className="font-semibold">
                {nameOf.get(e.clientId) ?? "—"}
                <span className="font-mono text-xs font-normal text-ink-soft md:hidden">
                  {" "}
                  · {e.templateCode}
                </span>
              </span>
              <span className="hidden font-mono text-xs md:block">{e.templateCode}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
