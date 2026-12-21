"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AuditEvent } from "@/demo/journal";
import { BackupCards } from "@/features/backups/backup-cards";
import { localDate, localTime } from "@/features/backups/logic";
import type { Locale } from "@/i18n/config";
import { downloadCsv } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { JournalData } from "./journal-data";
import {
  actionGroups,
  filterJournal,
  journalActors,
  journalCsv,
  journalFileName,
  journalSections,
  type ActionGroup,
  type JournalFilter,
} from "./journal-logic";

const selectClass =
  "min-h-9 rounded-lg border border-input bg-white px-2.5 text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-primary";

/** "Понедельник, 07/12/2026" / "Segunda-feira, 07/12/2026". */
function longDay(isoDate: string, locale: Locale): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "America/Sao_Paulo" }).format(
    new Date(Date.UTC(y, m - 1, d, 15)),
  );
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${formatDate(isoDate)}`;
}

/** Starts a browser download of a file the server built (the CSV keeps its BOM). */
function saveBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Журнал и копии (S-21, docs/mockups/Log.dc.html): the four backup cards and
 * the day's activity journal with combined filters, a CSV of the whole day
 * and a read-only record view. There is no edit or delete anywhere: the
 * journal is append-only (docs/BACKEND.md §8.1).
 */
export function JournalTab({ data }: { data: JournalData }) {
  const t = useTranslations("reports");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { events, runs, days } = data;
  const initial: JournalFilter = { day: data.day, actorId: "all", section: "all", group: "all" };
  const [filter, setFilter] = useState<JournalFilter>(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // With the database a new day arrives from the server: show it, with the filters cleared.
  const [shownDay, setShownDay] = useState(data.day);
  if (shownDay !== data.day) {
    setShownDay(data.day);
    setFilter(initial);
  }

  // The database sends one day's entries as its daily file holds them (B-39b); the demo every day.
  const listDay = data.source === "db" ? "all" : filter.day;
  const dayEvents = filterJournal(events, { ...initial, day: listDay });
  const rows = filterJournal(events, { ...filter, day: listDay });
  const filtered = filter.actorId !== "all" || filter.section !== "all" || filter.group !== "all";
  const open = events.find((e) => e.id === openId);
  const set = (patch: Partial<JournalFilter>) => setFilter((f) => ({ ...f, ...patch }));
  const pickDay = (day: string) => {
    if (data.source === "demo") return set({ day });
    // The server reads the day (B-39b): the address carries it, as it carries the tab.
    const sp = new URLSearchParams(params);
    sp.set("tab", "journal");
    sp.set("day", day);
    router.push(`${pathname}?${sp.toString()}`, { scroll: false });
  };

  const sectionLabel = (s: AuditEvent["section"]) => t(`sections.${s}`);
  // The database's journal names more kinds of object than the screen has words for (B-39b).
  const entityLabel = (type: string) => {
    const key = `entities.${type}` as "entities.order";
    return t.has(key) ? t(key) : type;
  };
  const channelLabel = (c: AuditEvent["channel"]) => t(`channels.${c}`);

  const downloaded = () => toast(t("journal.downloaded", { date: formatDate(filter.day).slice(0, 5) }));

  const download = async () => {
    if (data.source === "db") {
      // Built and journalled by the server (export service), from the database itself.
      setBusy(true);
      try {
        const response = await fetch(`/api/exports/journal?day=${filter.day}`);
        if (!response.ok) throw new Error(String(response.status));
        saveBlob(journalFileName(filter.day), await response.blob());
        downloaded();
      } catch {
        toast.error(t("journal.downloadFailed"));
      } finally {
        setBusy(false);
      }
      return;
    }
    const csv = journalCsv(dayEvents, locale, {
      headers: [
        t("csv.when"),
        t("columns.who"),
        t("columns.section"),
        t("columns.action"),
        t("columns.details"),
        t("columns.channel"),
        t("csv.result"),
      ],
      section: sectionLabel,
      channel: channelLabel,
      result: (r) => t(`results.${r}`),
    });
    downloadCsv(journalFileName(filter.day), csv);
    downloaded();
  };

  const openLabel = (e: AuditEvent) =>
    t("journal.open", { action: e.actionLabel[locale], time: localTime(e.occurredAt) });

  return (
    <div className="flex flex-col gap-4">
      <BackupCards runs={runs} now={data.now} />

      <Card className="gap-0 overflow-hidden py-0" data-testid="journal">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-lg font-bold">{t("journal.title")}</h1>
            <p className="text-[13px] text-muted-foreground" data-testid="journal-count">
              {longDay(filter.day, locale)} ·{" "}
              {filtered
                ? t("journal.countFiltered", { shown: rows.length, total: dayEvents.length })
                : t("journal.count", { count: dayEvents.length })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("filters.day")}
              className={selectClass}
              value={filter.day}
              onChange={(e) => pickDay(e.target.value)}
            >
              {days.map((d) => (
                <option key={d} value={d}>
                  {longDay(d, locale)}
                </option>
              ))}
            </select>
            <select
              aria-label={t("filters.person")}
              className={selectClass}
              value={filter.actorId}
              onChange={(e) => set({ actorId: e.target.value })}
            >
              <option value="all">{t("filters.allPeople")}</option>
              {journalActors(events).map((a) => (
                <option key={a.actorId} value={a.actorId}>
                  {a.actorName[locale]}
                </option>
              ))}
            </select>
            <select
              aria-label={t("filters.section")}
              className={selectClass}
              value={filter.section}
              onChange={(e) => set({ section: e.target.value as JournalFilter["section"] })}
            >
              <option value="all">{t("filters.allSections")}</option>
              {journalSections(events).map((s) => (
                <option key={s} value={s}>
                  {sectionLabel(s)}
                </option>
              ))}
            </select>
            <select
              aria-label={t("filters.action")}
              className={selectClass}
              value={filter.group}
              onChange={(e) => set({ group: e.target.value as ActionGroup | "all" })}
            >
              <option value="all">{t("filters.allActions")}</option>
              {actionGroups.map((g) => (
                <option key={g} value={g}>
                  {t(`groups.${g}`)}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              size="sm"
              onClick={download}
              disabled={dayEvents.length === 0 || busy}
              data-testid="journal-download"
            >
              {t("journal.download")}
            </Button>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="flex flex-col items-start gap-2 px-4 py-6 text-sm" data-testid="journal-empty">
            <p className="text-muted-foreground">{t("journal.nothing")}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ actorId: "all", section: "all", group: "all" })}
            >
              {t("journal.reset")}
            </Button>
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <Table data-testid="journal-table" className="text-[13px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">{t("columns.time")}</TableHead>
                    <TableHead>{t("columns.who")}</TableHead>
                    <TableHead>{t("columns.section")}</TableHead>
                    <TableHead>{t("columns.action")}</TableHead>
                    <TableHead>{t("columns.details")}</TableHead>
                    <TableHead className="pr-4">{t("columns.channel")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((e, i) => (
                    <TableRow
                      key={e.id}
                      data-testid="journal-row"
                      className={cn(i % 2 === 1 && "bg-[#FAFBFC]")}
                    >
                      <TableCell className="pl-4 tabular-nums">{localTime(e.occurredAt)}</TableCell>
                      <TableCell className="font-semibold">{e.actorName[locale]}</TableCell>
                      <TableCell>{sectionLabel(e.section)}</TableCell>
                      <TableCell>
                        <button
                          type="button"
                          className="text-left underline-offset-4 hover:text-primary hover:underline"
                          onClick={() => setOpenId(e.id)}
                          aria-label={openLabel(e)}
                        >
                          {e.actionLabel[locale]}
                        </button>
                      </TableCell>
                      <TableCell className="whitespace-normal text-ink-soft">{e.details[locale]}</TableCell>
                      <TableCell className="pr-4">
                        <Badge variant="neutral">{channelLabel(e.channel)}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <ul className="flex flex-col md:hidden" data-testid="journal-cards">
              {rows.map((e) => (
                <li key={e.id} className="border-t border-border first:border-t-0">
                  <button
                    type="button"
                    onClick={() => setOpenId(e.id)}
                    aria-label={openLabel(e)}
                    className="flex w-full flex-col gap-1 px-4 py-3 text-left text-sm"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span>
                        <span className="tabular-nums text-muted-foreground">{localTime(e.occurredAt)}</span>{" "}
                        <span className="font-semibold">{e.actorName[locale]}</span>
                      </span>
                      <Badge variant="neutral">{channelLabel(e.channel)}</Badge>
                    </span>
                    <span className="font-medium">
                      {e.actionLabel[locale]} · {sectionLabel(e.section)}
                    </span>
                    <span className="text-[13px] text-ink-soft">{e.details[locale]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          {t("journal.footnote")}
          {data.source === "db" && <> {t("journal.older")}</>}
        </p>
      </Card>

      <Drawer
        open={open !== undefined}
        onOpenChange={(next) => !next && setOpenId(null)}
        title={open ? `${open.actionLabel[locale]} · ${localTime(open.occurredAt)}` : ""}
        description={open?.details[locale]}
      >
        {open && (
          <div className="flex flex-col gap-3 text-sm" data-testid="journal-entry">
            <dl className="flex flex-col gap-2">
              {(
                [
                  ["when", `${formatDate(localDate(open.occurredAt))} ${localTime(open.occurredAt)}`],
                  ["who", `${open.actorName[locale]} · ${t(`actorTypes.${open.actorType}`)}`],
                  ["section", sectionLabel(open.section)],
                  ["channel", channelLabel(open.channel)],
                  ...(open.entity
                    ? [["object", `${entityLabel(open.entity.type)} ${open.entity.id}`] as const]
                    : []),
                  ["result", t(`results.${open.result}`)],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t(`entry.${key}`)}</dt>
                  <dd className="text-right">{value}</dd>
                </div>
              ))}
            </dl>
            {open.diff && open.diff.length > 0 && (
              <div className="flex flex-col gap-1.5" data-testid="journal-diff">
                <h3 className="font-semibold">{t("entry.changes")}</h3>
                <ul className="flex flex-col gap-1.5">
                  {open.diff.map((d) => (
                    <li key={d.field.ru} className="rounded-lg bg-surface px-3 py-2">
                      <span className="text-muted-foreground">{d.field[locale]}: </span>
                      {d.before && (
                        <>
                          <span className="line-through">{d.before[locale]}</span>
                          <span aria-label={t("entry.becomes")}> → </span>
                        </>
                      )}
                      <span className="font-medium">{d.after[locale]}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{t("entry.immutable")}</p>
          </div>
        )}
      </Drawer>
    </div>
  );
}
