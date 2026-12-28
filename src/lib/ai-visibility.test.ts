import { describe, expect, it } from "vitest";
import {
  AI_LIMITS,
  emptyReadiness,
  formatUsd,
  keyProblem,
  parseCapUsd,
  parseCheckForm,
  parseCompetitors,
  parsePromptForm,
  questionsLeft,
  readinessRows,
  roundOf,
  roundTotals,
  type AiAnswer,
  type AiCheckForm,
  type AiPrompt,
  type AiPromptForm,
} from "./ai-visibility";

const prompt = (patch: Partial<AiPromptForm> = {}): AiPromptForm => ({
  text: "Quem instala cortineiro em Blumenau?",
  lang: "pt",
  citySlug: "blumenau",
  service: "Cortineiro",
  segment: "B2C",
  ...patch,
});

const check = (patch: Partial<AiCheckForm> = {}): AiCheckForm => ({
  promptId: "p1",
  engine: "chatgpt",
  mentioned: "no",
  position: "",
  competitors: "",
  excerpt: "",
  ...patch,
});

const answer = (patch: Partial<AiAnswer>): AiAnswer => ({
  id: "a",
  promptId: "p1",
  engine: "chatgpt",
  question: "Quem instala cortineiro em Blumenau?",
  mentioned: false,
  position: null,
  competitors: [],
  excerpt: null,
  checkedAt: "2027-01-05T12:00:00.000Z",
  hasScreenshot: false,
  ...patch,
});

describe("parsePromptForm", () => {
  it("cleans the text and keeps an empty city as «both cities»", () => {
    expect(parsePromptForm(prompt({ text: "  Quem instala\n cortina?  ", citySlug: "" }))).toEqual({
      ok: true,
      value: {
        text: "Quem instala cortina?",
        lang: "pt",
        citySlug: null,
        service: "Cortineiro",
        segment: "B2C",
      },
    });
  });

  it("names each wrong field", () => {
    expect(
      parsePromptForm(prompt({ text: "TV?", service: " ", lang: "ru", segment: "b2c", citySlug: "" })),
    ).toEqual({
      ok: false,
      errors: { text: "tooShort", service: "required", lang: "invalid", segment: "invalid" },
    });
    expect(parsePromptForm(prompt({ text: "a".repeat(AI_LIMITS.maxQuestion + 1) }))).toEqual({
      ok: false,
      errors: { text: "tooLong" },
    });
  });
});

describe("parseCheckForm", () => {
  it("takes an answer that names us with our place", () => {
    expect(
      parseCheckForm(
        check({ mentioned: "yes", position: " 3 ", competitors: "Loja A, loja  a\nLoja B;", excerpt: " x " }),
      ),
    ).toEqual({
      ok: true,
      value: {
        promptId: "p1",
        engine: "chatgpt",
        mentioned: true,
        position: 3,
        competitors: ["Loja A", "Loja B"],
        excerpt: "x",
      },
    });
  });

  it("drops a place left over when we are not named", () => {
    const parsed = parseCheckForm(check({ mentioned: "no", position: "abc" }));
    expect(parsed.ok && parsed.value.position).toBeNull();
  });

  it("names each wrong field", () => {
    expect(
      parseCheckForm(
        check({
          promptId: "",
          engine: "copilot",
          mentioned: "",
          competitors: Array.from({ length: 11 }, (_, i) => `Loja ${i}`).join(","),
          excerpt: "a".repeat(301),
        }),
      ),
    ).toEqual({
      ok: false,
      errors: {
        promptId: "required",
        engine: "required",
        mentioned: "required",
        competitors: "tooMany",
        excerpt: "tooLong",
      },
    });
    for (const position of ["0", "51", "1.5", "-1", "dois"])
      expect(parseCheckForm(check({ mentioned: "yes", position })), position).toEqual({
        ok: false,
        errors: { position: "invalid" },
      });
  });

  it("splits names on lines, commas and semicolons", () => {
    expect(parseCompetitors(" \n,;")).toEqual([]);
    expect(parseCompetitors("A; B\nC,D")).toEqual(["A", "B", "C", "D"]);
  });
});

describe("roundOf", () => {
  it("is null without answers", () => {
    expect(roundOf([])).toBeNull();
  });

  it("counts the newest answer per question and assistant, and each company once an answer", () => {
    const round = roundOf([
      answer({ id: "4", mentioned: true, position: 2, competitors: ["Loja B"] }),
      answer({ id: "3", engine: "gemini", competitors: ["loja b", "Loja A"] }),
      answer({ id: "2", promptId: "p2", competitors: ["Loja A", "Loja C"] }),
      // The same question to the same assistant earlier in the month: replaced by answer 4.
      answer({ id: "1", competitors: ["Loja C"], checkedAt: "2027-01-02T12:00:00.000Z" }),
    ])!;
    expect(round.answers.map((a) => a.id)).toEqual(["4", "3", "2"]);
    expect(round.engines).toEqual([
      { engine: "chatgpt", mentions: 1, answers: 2 },
      { engine: "gemini", mentions: 0, answers: 1 },
      { engine: "perplexity", mentions: 0, answers: 0 },
      { engine: "claude", mentions: 0, answers: 0 },
    ]);
    expect(round.competitors).toEqual([
      { name: "Loja A", mentions: 2 },
      { name: "Loja B", mentions: 2 },
      { name: "Loja C", mentions: 1 },
    ]);
    expect(roundTotals(round)).toEqual({ mentions: 1, answers: 3 });
  });
});

describe("questionsLeft", () => {
  const prompts = ["p1", "p2"].map((id): AiPrompt => ({
    id,
    text: "Quem instala cortineiro em Blumenau?",
    lang: "pt",
    citySlug: null,
    service: "Cortineiro",
    segment: "B2C",
    active: true,
    version: "",
  }));
  // The last minute of January in São Paulo is already February in UTC.
  const round = roundOf([answer({ checkedAt: "2027-02-01T02:59:00.000Z" })]);
  const left = (today: string, engine: "chatgpt" | "gemini") =>
    questionsLeft({ prompts, round, today }, engine).map((p) => p.id);

  it("leaves out what the assistant was asked this month", () => {
    expect(left("2027-01-31", "chatgpt")).toEqual(["p2"]);
    expect(left("2027-01-31", "gemini")).toEqual(["p1", "p2"]);
    expect(left("2027-02-01", "chatgpt")).toEqual(["p1", "p2"]);
  });
});

describe("readinessRows", () => {
  it("counts reviews against the target and never as done without one", () => {
    const reviews = (count: number, target: number | null) =>
      readinessRows({ marks: { ...emptyReadiness, site: "2027-01-10" }, reviews: { count, target } });
    expect(reviews(15, 15).map((r) => r.done)).toEqual([null, "2027-01-10", true, null, null, null]);
    expect(reviews(14, 15)[2]).toEqual({ id: "reviews", done: false });
    expect(reviews(99, null)[2]).toEqual({ id: "reviews", done: false });
  });
});

describe("the weekly check's settings (C-25)", () => {
  it("reads the budget with a comma or a point, and nothing outside US$ 0,01 to 100", () => {
    expect(["3", " 2,50 ", "2.5", "0,01", "100"].map(parseCapUsd)).toEqual([300, 250, 250, 1, 10_000]);
    expect(["", "0", "100,01", "-3", "2,555", "1e2", "US$ 3"].map(parseCapUsd)).toEqual(Array(7).fill(null));
    expect(formatUsd(250)).toBe("US$ 2,50");
  });

  it("refuses what cannot be a key and a key of another company", () => {
    expect(keyProblem("chatgpt", "example-key-not-real-abcd")).toBeNull();
    expect(keyProblem("chatgpt", "short")).toBe("invalid");
    expect(keyProblem("chatgpt", "example key not real abcd")).toBe("invalid");
    expect(keyProblem("chatgpt", "example-key-not-real-abcd\nX: y")).toBe("invalid");
    expect(keyProblem("chatgpt", "sk-ant-example-not-real")).toBe("otherAssistant");
    expect(keyProblem("claude", "sk-ant-example-not-real")).toBeNull();
    expect(keyProblem("claude", "pplx-example-not-real")).toBe("otherAssistant");
    expect(keyProblem("perplexity", "sk-example-not-real-0000")).toBe("otherAssistant");
  });
});
