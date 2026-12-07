import { describe, expect, it } from "vitest";
import { isLow, topicFor } from "./assistant-topics";

describe("topicFor", () => {
  it("routes work questions in RU and PT", () => {
    expect(topicFor("Какой график на завтра?")).toBe("tomorrow");
    expect(topicFor("Qual a agenda de amanhã?")).toBe("tomorrow");
    expect(topicFor("Какие материалы взять?")).toBe("materials");
    expect(topicFor("Quantas buchas levo?")).toBe("materials");
    expect(topicFor("Сколько осталось до цели?")).toBe("target");
    expect(topicFor("Quanto falta para a meta?")).toBe("target");
  });

  it("refuses anything else", () => {
    expect(topicFor("Поможешь написать сообщение брату?")).toBe("offTopic");
    expect(topicFor("Qual o lucro da empresa?")).toBe("offTopic");
  });
});

describe("isLow", () => {
  it("flags items at or below their threshold, never tools", () => {
    expect(isLow({ qty: 35, lowAt: 50 })).toBe(true);
    expect(isLow({ qty: 50, lowAt: 50 })).toBe(true);
    expect(isLow({ qty: 120, lowAt: 50 })).toBe(false);
    expect(isLow({ qty: 1 })).toBe(false);
  });
});
