"use client";

import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CaseStatus, ServiceCase } from "@/demo/cases";
import type { Client, Person } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatClock, formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { openCaseCount, slaState, sortCases, type SlaState } from "./cases";
import { useOrdersLookups } from "./orders-context";

interface Props {
  /** Cases after the city tab and the search. */
  cases: readonly ServiceCase[];
  clientById: ReadonlyMap<string, Client>;
  now: string;
  /** Table instead of cards on phones. */
  table: boolean;
  onOpen: (id: string) => void;
  /** Owner and manager: «+ Кейс» (B-20). */
  onNew?: () => void;
}

const statusTone: Record<CaseStatus, StatusTone> = { open: "red", in_progress: "amber", resolved: "green" };

/** "06/12 18:00" */
export function shortDateTime(iso: string): string {
  return `${formatDate(iso).slice(0, 5)} ${formatClock(iso)}`;
}

export function ownerName(people: readonly Person[], ownerId: string, locale: Locale): string {
  return people.find((p) => p.id === ownerId)?.displayName[locale] ?? "—";
}

/** Answer-by cell: red when overdue, amber when close (docs/03_screens.md S-06). */
export function SlaCell({ c, now }: { c: ServiceCase; now: string }) {
  const t = useTranslations("orders.cases.sla");
  const state: SlaState = slaState(c, now);
  return (
    <span
      className={cn(
        "inline-flex flex-wrap items-center gap-1.5 tabular-nums",
        state === "overdue" && "font-semibold text-destructive",
        (state === "answered" || state === "resolved") && "text-muted-foreground",
      )}
      data-sla={state}
    >
      {shortDateTime(c.slaDueAt)}
      {state === "overdue" && <StatusChip tone="red">{t("overdue")}</StatusChip>}
      {state === "dueSoon" && <StatusChip tone="amber">{t("dueSoon")}</StatusChip>}
    </span>
  );
}

/**
 * Orders → Кейсы (S-06): complaints and warranty cases, open first, with the
 * answer-by time in red once it has passed. A row or card opens the case sheet.
 */
export function CasesTab({ cases, clientById, now, table, onOpen, onNew }: Props) {
  const t = useTranslations("orders.cases");
  const locale = useLocale() as Locale;
  const { people } = useOrdersLookups();
  const rows = sortCases(cases);
  const open = openCaseCount(cases);

  const name = (c: ServiceCase) => clientById.get(c.clientId)?.firstName ?? "—";
  const status = (c: ServiceCase) => (
    <StatusChip tone={statusTone[c.status]}>{t(`status.${c.status}`)}</StatusChip>
  );

  const columns: Column<ServiceCase>[] = [
    {
      id: "client",
      header: t("col.client"),
      cell: (c) => (
        <button
          type="button"
          onClick={() => onOpen(c.id)}
          className="text-left font-semibold hover:underline"
        >
          {name(c)}
        </button>
      ),
    },
    { id: "order", header: t("col.order"), cell: (c) => c.orderNumber },
    { id: "type", header: t("col.type"), cell: (c) => t(`type.${c.type}`) },
    {
      id: "opened",
      header: t("col.opened"),
      sortValue: (c) => c.openedAt,
      cell: (c) => <span className="tabular-nums">{shortDateTime(c.openedAt)}</span>,
    },
    {
      id: "sla",
      header: t("col.sla"),
      sortValue: (c) => c.slaDueAt,
      cell: (c) => <SlaCell c={c} now={now} />,
    },
    { id: "owner", header: t("col.owner"), cell: (c) => ownerName(people, c.ownerId, locale) },
    { id: "status", header: t("col.status"), cell: status },
  ];

  return (
    <div className="flex flex-col gap-3" data-testid="cases-tab">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">{t("rule")}</p>
        {onNew && (
          <Button size="sm" onClick={onNew} className="min-h-11 shrink-0" data-testid="new-case">
            {t("new.button")}
          </Button>
        )}
      </div>
      {open === 0 && (
        <Card className="p-4 text-sm font-semibold" data-testid="cases-none-open">
          {t("empty")}
        </Card>
      )}
      {rows.length > 0 &&
        (table ? (
          <div className="overflow-x-auto" data-testid="cases-table">
            <DataTable columns={columns} rows={rows} rowKey={(c) => c.id} />
          </div>
        ) : (
          <div
            role="list"
            aria-label={t("listLabel")}
            className="flex flex-col gap-2"
            data-testid="cases-list"
          >
            {rows.map((c) => (
              <Card key={c.id} role="listitem" className="gap-0 p-0" data-testid={`case-${c.id}`}>
                <button
                  type="button"
                  onClick={() => onOpen(c.id)}
                  className="flex min-h-11 flex-col gap-1.5 p-3 text-left text-[13px]"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="flex flex-col">
                      <b className="text-[15px] font-semibold">
                        {name(c)} · {c.orderNumber}
                      </b>
                      <span className="text-ink-soft">
                        {t(`type.${c.type}`)} · {ownerName(people, c.ownerId, locale)}
                      </span>
                    </span>
                    {status(c)}
                  </span>
                  <span className="line-clamp-2 text-ink-soft">{c.description[locale]}</span>
                  <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    {t("col.sla")}: <SlaCell c={c} now={now} />
                  </span>
                </button>
              </Card>
            ))}
          </div>
        ))}
    </div>
  );
}
