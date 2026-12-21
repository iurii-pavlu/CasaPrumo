import { describe, expect, it } from "vitest";
import {
  journalFileCsv,
  journalFileKeys,
  journalJsonl,
  saoPauloDay,
  type JournalFileEntry,
} from "./daily-file";

const entry = (over: Partial<JournalFileEntry> = {}): JournalFileEntry => ({
  seq: 41,
  id: "0b7d6c1e-0000-4000-8000-000000000001",
  occurred_at: "2026-12-07T13:05:00.000Z",
  local_time: "2026-12-07T10:05:00.000",
  actor_type: "user",
  actor_id: "0b7d6c1e-0000-4000-8000-0000000000aa",
  actor_role: "owner",
  section: "finance",
  entity_type: "ledger_entry",
  entity_id: "77",
  action: "create",
  channel: "web",
  summary_ru: "Iurii добавил расход: R$ 120,00",
  diff: { amount_cents: [null, 12000] },
  request_id: "r-1",
  ip: "203.0.113.7",
  user_agent: "Mozilla/5.0",
  result: "ok",
  error_code: null,
  prev_hash: "a".repeat(64),
  hash: "b".repeat(64),
  ...over,
});

describe("daily journal file (B-39a)", () => {
  it("names the day by São Paulo time and files it by year and month", () => {
    // 02:30 UTC on the 8th is still 23:30 on the 7th in São Paulo.
    expect(saoPauloDay(new Date("2026-12-08T02:30:00Z"))).toBe("2026-12-07");
    expect(saoPauloDay(new Date("2026-12-08T03:00:00Z"))).toBe("2026-12-08");
    expect(journalFileKeys("2026-12-07")).toEqual({
      jsonl: "journal/2026/12/2026-12-07.jsonl.gz",
      csv: "journal/2026/12/2026-12-07.csv",
    });
    expect(() => journalFileKeys("07/12/2026")).toThrow();
  });

  it("writes one complete JSON object per line, hashes included", () => {
    const text = journalJsonl([entry(), entry({ seq: 42, prev_hash: "b".repeat(64), hash: "c".repeat(64) })]);
    const lines = text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    expect(JSON.parse(lines[0])).toEqual(entry());
    expect(JSON.parse(lines[1]).prev_hash).toBe("b".repeat(64));
    expect(journalJsonl([])).toBe("");
  });

  it("makes a readable CSV with the formula guard and without the diff", () => {
    const csv = journalFileCsv([entry({ summary_ru: "=HYPERLINK(1)" })]);
    expect(csv.startsWith("\uFEFFoccurred_at_utc;local_time;seq;")).toBe(true);
    const [, row] = csv.trimEnd().split("\r\n");
    expect(row).toContain("2026-12-07 10:05:00.000");
    expect(row).toContain(";'=HYPERLINK(1);");
    expect(row).not.toContain("amount_cents");
  });
});
