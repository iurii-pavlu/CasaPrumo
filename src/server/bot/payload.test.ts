import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { humanRequestedText } from "./human-alert";
import { cityOf, eventTime, MAX_BOT_BODY_BYTES, parseBotDelivery } from "./payload";
import { bearerSecret } from "./webhook";

const NOW = new Date("2026-12-21T13:05:00Z");
const FIXTURES = join(process.cwd(), "src/server/bot/fixtures");

const parse = (patch: Record<string, unknown>) =>
  parseBotDelivery(JSON.stringify({ event: "step", step: "city", contact_id: "1000000001", ...patch }), NOW);
const value = (patch: Record<string, unknown>) => {
  const parsed = parse(patch);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
};

describe("the bot's payload (C-09)", () => {
  it("reads every recorded payload", () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
    expect(files).toHaveLength(8);
    for (const file of files)
      expect([file, parseBotDelivery(readFileSync(join(FIXTURES, file), "utf8"), NOW).ok]).toEqual([
        file,
        true,
      ]);
    const service = parseBotDelivery(readFileSync(join(FIXTURES, "04-service.json"), "utf8"), NOW);
    expect(service).toEqual({
      ok: true,
      value: {
        event: "step",
        step: "service",
        contactId: "1000000001",
        igUsername: "cliente.exemplo",
        firstName: "Marina",
        city: "Blumenau",
        district: "Velha",
        service: "Cortinas e persianas",
        photoUrl: null,
        at: new Date("2026-12-21T13:01:10Z"),
      },
    });
  });

  it("refuses a body without a known event, a contact or a step's name", () => {
    expect(parseBotDelivery("{", NOW)).toEqual({ ok: false, reason: "not_json" });
    expect(parseBotDelivery("[]", NOW)).toEqual({ ok: false, reason: "not_an_object" });
    expect(parse({ event: "paid" })).toEqual({ ok: false, reason: "event" });
    expect(parse({ contact_id: "" })).toEqual({ ok: false, reason: "contact_id" });
    expect(parse({ contact_id: "{{user_id}}" })).toEqual({ ok: false, reason: "contact_id" });
    expect(parse({ contact_id: "1 or 1=1" })).toEqual({ ok: false, reason: "contact_id" });
    expect(parse({ step: "" })).toEqual({ ok: false, reason: "step" });
    expect(parse({ step: "a step" })).toEqual({ ok: false, reason: "step" });
    expect(parseBotDelivery(`"${"x".repeat(MAX_BOT_BODY_BYTES)}"`, NOW)).toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("names the step after the event when the bot sent none, and takes a numeric contact id", () => {
    expect(value({ event: "human_requested", step: "", contact_id: 1000000001 })).toMatchObject({
      event: "human_requested",
      step: "human_requested",
      contactId: "1000000001",
    });
  });

  it("drops empty, unfilled and odd optional values, and cleans the text it keeps", () => {
    expect(
      value({ city: "{{city}}", district: "  ", service: { a: 1 }, first_name: null, ig_username: "@ana.b" }),
    ).toMatchObject({ city: null, district: null, service: null, firstName: null, igUsername: "ana.b" });
    expect(value({ district: "Vila\u0000\n Nova \ud800" }).district).toBe("Vila Nova \ufffd");
    expect(value({ service: "x".repeat(500) }).service).toHaveLength(120);
  });

  it("keeps only an https photo link, never a cut one", () => {
    expect(value({ photo_url: "https://media.example/a.jpg?x=1" }).photoUrl).toBe(
      "https://media.example/a.jpg?x=1",
    );
    for (const photo_url of [
      "http://media.example/a.jpg",
      "javascript:alert(1)",
      "https://",
      `https://media.example/${"a".repeat(2048)}`,
    ])
      expect(value({ photo_url }).photoUrl).toBeNull();
  });

  it("takes ManyChat's time with a zone, without one as UTC, or in Unix seconds", () => {
    const at = new Date("2026-12-21T13:00:00Z");
    for (const time of [
      "2026-12-21T10:00:00-03:00",
      "2026-12-21T13:00:00+0000",
      "2026-12-21 13:00:00",
      "2026-12-21 13:00",
      "1797858000",
      1797858000,
    ])
      expect(eventTime(time, NOW)).toEqual(at);
  });

  it("uses the time of receipt for a missing, odd, future or old time", () => {
    for (const time of [
      undefined,
      "",
      "ontem",
      "2026-13-40 10:00",
      "2026-12-21T13:06:00Z",
      "2026-12-01 10:00",
    ])
      expect(eventTime(time, NOW)).toEqual(NOW);
  });

  it("finds our city by its name, slug or code, whatever the accents and case", () => {
    const cities = [
      { code: "BLU", slug: "blumenau", name: "Blumenau" },
      { code: "BC", slug: "balneario-camboriu", name: "Balneário Camboriú" },
    ];
    expect(cityOf("BLUMENAU ", cities)?.code).toBe("BLU");
    expect(cityOf("Balneario Camboriu", cities)?.code).toBe("BC");
    expect(cityOf("Balneário Camboriú", cities)?.code).toBe("BC");
    expect(cityOf("bc", cities)?.code).toBe("BC");
    for (const other of ["Outra", "Joinville", "—", null]) expect(cityOf(other, cities)).toBeNull();
  });
});

describe("the bot's secret and alert (C-09)", () => {
  it("takes the secret from Authorization: Bearer only", () => {
    expect(bearerSecret("Bearer abc")).toBe("abc");
    expect(bearerSecret("bearer  abc ")).toBe("abc");
    for (const header of [null, "", "abc", "Basic abc", "Bearer", "Bearer a b"])
      expect(bearerSecret(header)).toBeNull();
  });

  it("says when and where, in both languages", () => {
    const at = new Date("2026-12-22T01:40:00Z");
    expect(humanRequestedText({ at, city: { slug: "blumenau", name: "Blumenau" } }, "ru")).toBe(
      "Casa Prumo: в Instagram Direct клиент просит человека (21/12 22:40, Blumenau). Ответьте ему в Instagram.",
    );
    expect(humanRequestedText({ at, city: null }, "pt-BR")).toBe(
      "Casa Prumo: no Instagram Direct um cliente pede atendimento humano (21/12 22:40). Responda no Instagram.",
    );
  });
});
