import { describe, expect, it } from "vitest";
import type { JournalFileEntry } from "@/server/audit/daily-file";
import { actionLabel, diffLines, toAuditEvent } from "./journal";

const entry = (over: Partial<JournalFileEntry> = {}): JournalFileEntry => ({
  seq: 7,
  id: "0b7d6c1e-0000-4000-8000-000000000007",
  occurred_at: "2026-12-07T13:05:00.000Z",
  local_time: "2026-12-07T10:05:00.000",
  actor_type: "user",
  actor_id: "0b7d6c1e-0000-4000-8000-0000000000aa",
  actor_role: "owner",
  section: "orders",
  entity_type: "order",
  entity_id: "151",
  action: "update",
  channel: "web",
  summary_ru: "Iurii перевёл заказ #0151 в «Смета отправлена»",
  diff: { status: { before: "new_lead", after: "quote_sent" } },
  request_id: null,
  ip: null,
  user_agent: null,
  result: "ok",
  error_code: null,
  prev_hash: null,
  hash: "a".repeat(64),
  ...over,
});

describe("journal from the database (B-39b)", () => {
  it("labels known actions in both languages and shows an unknown code as it is", () => {
    expect(actionLabel("update")).toEqual({ ru: "Изменение", "pt-BR": "Alteração" });
    expect(actionLabel("payout_marked")).toEqual({ ru: "payout_marked", "pt-BR": "payout_marked" });
    expect(actionLabel("toString")).toEqual({ ru: "toString", "pt-BR": "toString" });
  });

  it("turns the stored diff into the drawer's lines", () => {
    expect(
      diffLines({ status: { before: "new_lead", after: "quote_sent" }, total: { after: 1080 } }),
    ).toEqual([
      {
        field: { ru: "status", "pt-BR": "status" },
        before: { ru: "new_lead", "pt-BR": "new_lead" },
        after: { ru: "quote_sent", "pt-BR": "quote_sent" },
      },
      { field: { ru: "total", "pt-BR": "total" }, after: { ru: "1080", "pt-BR": "1080" } },
    ]);
    expect(diffLines({ entries: 3, files: ["a", "b"] })).toEqual([
      { field: { ru: "entries", "pt-BR": "entries" }, after: { ru: "3", "pt-BR": "3" } },
      { field: { ru: "files", "pt-BR": "files" }, after: { ru: '["a","b"]', "pt-BR": '["a","b"]' } },
    ]);
    expect(diffLines([1, 2])).toHaveLength(1);
    expect(diffLines(null)).toBeUndefined();
  });

  it("names people from the users table, the system in words, and a person no longer there", () => {
    const names = new Map([["0b7d6c1e-0000-4000-8000-0000000000aa", "Iurii"]]);
    const event = toAuditEvent(entry(), names);
    expect(event).toMatchObject({
      actorName: { ru: "Iurii", "pt-BR": "Iurii" },
      actionLabel: { ru: "Изменение" },
      details: { ru: "Iurii перевёл заказ #0151 в «Смета отправлена»" },
      entity: { type: "order", id: "151" },
      result: "ok",
    });
    expect(toAuditEvent(entry({ actor_type: "job", actor_id: null }), names).actorName).toEqual({
      ru: "Система",
      "pt-BR": "Sistema",
    });
    expect(
      toAuditEvent(entry({ actor_id: "0b7d6c1e-0000-4000-8000-0000000000bb" }), names).actorName.ru,
    ).toBe("Удалённый пользователь");
    expect(toAuditEvent(entry({ entity_type: null, entity_id: null }), names).entity).toBeUndefined();
  });
});
