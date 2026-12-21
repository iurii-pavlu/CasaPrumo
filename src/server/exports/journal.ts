/**
 * Reports → «Скачать журнал за день (.csv)» (S-21, B-39b, docs/BACKEND.md
 * §8.3): the day's whole journal as CSV in the reader's language, built on
 * the server from the database through the export service, so the file is
 * what the database holds and its download is itself journalled.
 */
import { createTranslator } from "next-intl";
import type { JournalData } from "@/features/reports/journal-data";
import { filterJournal, journalCsv, journalFileName } from "@/features/reports/journal-logic";
import type { Locale } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import type { ExportFile } from "@/server/audit/export";

export function journalFile(data: JournalData, locale: Locale): ExportFile<string> & { fileName: string } {
  const t = createTranslator({ locale, messages: messages[locale], namespace: "reports" });
  // The database sends the day's entries as its daily file holds them (B-39a, `dayView`).
  const day = data.source === "db" ? "all" : data.day;
  const events = filterJournal(data.events, { day, actorId: "all", section: "all", group: "all" });
  return {
    content: journalCsv(events, locale, {
      headers: [
        t("csv.when"),
        t("columns.who"),
        t("columns.section"),
        t("columns.action"),
        t("columns.details"),
        t("columns.channel"),
        t("csv.result"),
      ],
      section: (s) => t(`sections.${s}`),
      channel: (c) => t(`channels.${c}`),
      result: (r) => t(`results.${r}`),
    }),
    rowCount: events.length,
    fileName: journalFileName(data.day),
  };
}
