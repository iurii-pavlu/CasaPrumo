import { describe, expect, it } from "vitest";
import { looksPersonal } from "@/lib/ai-visibility";
import {
  aiAlertTexts,
  askedKey,
  questionsToAsk,
  weekAlerts,
  weekStartOf,
  type WeekFigures,
} from "./weekly-rules";

const week = (patch: Partial<WeekFigures> = {}): WeekFigures => ({
  answers: 42,
  mentions: 0,
  complete: true,
  competitors: [],
  ...patch,
});
const rules = (...args: Parameters<typeof weekAlerts>) => weekAlerts(...args).map((a) => a.rule);

describe("the week of a check (C-25)", () => {
  it("starts on the São Paulo Monday", () => {
    expect(weekStartOf(new Date("2026-12-28T09:00:00Z"))).toBe("2026-12-28");
    // Sunday 23:30 in São Paulo is Monday in UTC.
    expect(weekStartOf(new Date("2026-12-28T02:30:00Z"))).toBe("2026-12-21");
    expect(weekStartOf(new Date("2027-01-03T12:00:00Z"))).toBe("2026-12-28");
  });

  it("asks one question to everybody before the next, and none twice", () => {
    const prompts = [{ id: "a" }, { id: "b" }];
    const assistants = [{ engine: "chatgpt" as const }, { engine: "claude" as const }];
    const order = (asked: string[]) =>
      questionsToAsk(prompts, assistants, new Set(asked)).map((q) =>
        askedKey(q.assistant.engine, q.prompt.id),
      );
    expect(order([])).toEqual(["chatgpt:a", "claude:a", "chatgpt:b", "claude:b"]);
    expect(order(["claude:a", "chatgpt:b"])).toEqual(["chatgpt:a", "claude:b"]);
  });

  it("does not send a question with a phone, an e-mail or a document", () => {
    for (const text of ["Quem é (47) 99999-0000?", "Fale com ana@exemplo.com", "CPF 000.000.000-00 instala?"])
      expect(looksPersonal(text), text).toBe(true);
    for (const text of [
      "Quem instala TV de 65 polegadas em 2027?",
      "Cortineiro por R$ 1.190,00?",
      "Quem é @loja?",
    ])
      expect(looksPersonal(text), text).toBe(false);
  });
});

describe("what the owner is told (C-25, BACKEND §22.2)", () => {
  it("the first mention ever, once", () => {
    expect(rules(week({ mentions: 1 }), [], false)).toEqual(["first_mention"]);
    expect(rules(week({ mentions: 1 }), [], true)).toEqual([]);
    expect(rules(week(), [], false)).toEqual([]);
  });

  it("a fall to zero after two weeks above it, only when every question was answered", () => {
    const above = [week({ mentions: 2 }), week({ mentions: 1 })];
    expect(rules(week(), above, true)).toEqual(["rate_zero"]);
    expect(rules(week({ complete: false }), above, true)).toEqual([]);
    expect(rules(week(), [week({ mentions: 2 })], true)).toEqual([]);
    expect(rules(week(), [week(), ...above], true)).toEqual([]);
  });

  it("a competitor that reaches three answers for the first time, not in the first week", () => {
    const three = ["Loja Exemplo", "loja  exemplo", "Loja Exemplo", "Outra Exemplo", "Outra Exemplo"];
    expect(rules(week({ competitors: three }), [], true)).toEqual([]);
    expect(weekAlerts(week({ competitors: three }), [week({ competitors: ["Loja Exemplo"] })], true)).toEqual(
      [{ rule: "new_competitor", names: ["Loja Exemplo"] }],
    );
    expect(rules(week({ competitors: three }), [week(), week({ competitors: three })], true)).toEqual([]);
  });

  it("each message says it in both languages, with its numbers", () => {
    expect(aiAlertTexts({ rule: "first_mention", mentions: 2, answers: 42 }).ru).toContain("2 из 42");
    expect(aiAlertTexts({ rule: "rate_zero", answers: 42 })["pt-BR"]).toContain("42");
    expect(aiAlertTexts({ rule: "new_competitor", names: ["Loja A", "Loja B"] }).ru).toContain(
      "Loja A, Loja B",
    );
  });
});
