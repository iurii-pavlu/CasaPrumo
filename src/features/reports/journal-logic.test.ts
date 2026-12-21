import { describe, expect, it } from "vitest";
import { parseJournalDay } from "./journal-data";
import { backupRuns } from "@/demo/backups";
import { auditEvents } from "@/demo/journal";
import { scheduledJobs } from "@/demo/jobs";
import { localDate, localTime, toMegabytes } from "@/features/backups/logic";
import {
  actionGroup,
  filterJournal,
  journalActors,
  journalCsv,
  journalDays,
  journalFileName,
  type CsvLabels,
  type JournalFilter,
} from "./journal-logic";

const today: JournalFilter = { day: "2026-12-07", actorId: "all", section: "all", group: "all" };

describe("journal filters (S-21: filters combine)", () => {
  it("lists the day newest first", () => {
    const rows = filterJournal(auditEvents, today);
    expect(rows).toHaveLength(13);
    expect(localTime(rows[0].occurredAt)).toBe("17:20");
    expect(localTime(rows.at(-1)!.occurredAt)).toBe("03:00");
  });

  it("filters by person, section and action type, and combines them", () => {
    expect(filterJournal(auditEvents, { ...today, actorId: "installer-1" })).toHaveLength(5);
    expect(filterJournal(auditEvents, { ...today, section: "orders" })).toHaveLength(2);
    expect(filterJournal(auditEvents, { ...today, group: "changes" })).toHaveLength(7);
    const combined = filterJournal(auditEvents, { ...today, actorId: "owner", group: "changes" });
    expect(combined.map((e) => e.id)).toEqual(["ae-0712"]);
    expect(filterJournal(auditEvents, { ...today, actorId: "installer-1", section: "finance" })).toEqual([]);
  });

  it("keeps other days apart", () => {
    expect(journalDays(auditEvents)).toEqual(["2026-12-07", "2026-12-06"]);
    expect(filterJournal(auditEvents, { ...today, day: "2026-12-06" })).toHaveLength(4);
  });

  it("groups every action of the mockup filter", () => {
    expect(actionGroup("payment_received")).toBe("payments");
    expect(actionGroup("login_failed")).toBe("logins");
    expect(actionGroup("ai_draft")).toBe("ai");
    expect(actionGroup("backup")).toBe("system");
  });

  it("offers each person or service once", () => {
    const ids = journalActors(auditEvents).map((a) => a.actorId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["owner", "installer-1", "assistant", "planner", "banco-inter", "system"]),
    );
  });
});

describe("journal CSV (docs/BACKEND.md §8.3)", () => {
  const labels: CsvLabels = {
    headers: ["Дата и время", "Кто", "Раздел", "Действие", "Подробности", "Канал", "Результат"],
    section: (s) => s,
    channel: (c) => c,
    result: (r) => r,
  };

  it("writes a BOM, a header and one line per event, oldest first", () => {
    const csv = journalCsv(filterJournal(auditEvents, today), "ru", labels);
    expect(csv.startsWith("﻿Дата и время;Кто;")).toBe(true);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines).toHaveLength(14);
    expect(lines[1]).toBe(
      "2026-12-07 03:00;Система;reports;Резервная копия;142 МБ · контрольная сумма OK;schedule;ok",
    );
    expect(lines[13]).toContain("Patrícia · R$ 530, ниже цели R$ 750");
  });

  it("neutralises formulas through the shared CSV writer", () => {
    const [event] = filterJournal(auditEvents, today);
    const hostile = { ...event, details: { ...event.details, ru: "=HYPERLINK(1);x" } };
    const line = journalCsv([hostile], "ru", labels).trimEnd().split("\r\n")[1];
    expect(line).toContain(';"\'=HYPERLINK(1);x";');
  });

  it("names the file after the day", () => {
    expect(journalFileName("2026-12-07")).toBe("casa-prumo-journal-2026-12-07.csv");
  });
});

describe("journal agrees with the rest of the seed", () => {
  it("logs each backup run with its size and time", () => {
    for (const e of auditEvents.filter((x) => x.action === "backup")) {
      const run = backupRuns.find((r) => r.id === e.entity?.id);
      expect(run, e.id).toBeDefined();
      expect(e.occurredAt).toBe(run!.startedAt);
      expect(e.details.ru).toContain(`${toMegabytes(run!.sizeBytes!)} МБ`);
    }
    const restore = auditEvents.find((e) => e.action === "restore_test")!;
    expect(backupRuns.find((r) => r.id === restore.entity?.id)?.kind).toBe("restore_test");
  });

  it("logs the installer's start and finish times from the schedule", () => {
    for (const job of scheduledJobs.filter((j) => j.date === "2026-12-07" && j.startedAt)) {
      const events = auditEvents.filter((e) => e.entity?.id === job.id);
      const times = events.map((e) => localTime(e.occurredAt));
      expect(times, job.id).toEqual([job.startedAt, job.finishedAt].filter(Boolean));
      expect(events.every((e) => localDate(e.occurredAt) === job.date)).toBe(true);
    }
  });

  it("never stores a full phone, CPF or IP address", () => {
    const text = JSON.stringify(auditEvents);
    expect(text).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
    expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(text).not.toMatch(/\(\d{2}\)\s?9?\d{4}-\d{4}/);
  });
});

describe("journal codes from the database (B-39b)", () => {
  it("files an action the screen has no group for under changes", () => {
    expect(actionGroup("logout")).toBe("logins");
    expect(actionGroup("audit_chain_check")).toBe("system");
    expect(actionGroup("payout_marked")).toBe("changes");
  });

  it("takes only a real calendar day from the address", () => {
    expect(parseJournalDay("2026-12-07")).toBe("2026-12-07");
    expect(parseJournalDay("2026-02-30")).toBeNull();
    expect(parseJournalDay("07/12/2026")).toBeNull();
    expect(parseJournalDay(undefined)).toBeNull();
  });
});
