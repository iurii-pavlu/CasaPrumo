import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkStartingData } from "./starting-data";

// B-47 blocker B3: the whole file is checked before anything is written.

const committed = () => JSON.parse(readFileSync("deploy/starting-data.json", "utf8"));

/** The committed file with test values where the docs left null, as the owner would fill it. */
function filled() {
  const file = committed();
  file.confirmedByOwner = true;
  for (const s of file.services) {
    s.b2bPrice ??= 300;
    s.consumablesEstimate ??= 12.5;
  }
  file.travelByCity.blumenau = { fee: 0, cost: 20 };
  return file;
}

function problemsOf(file: unknown): string[] {
  const result = checkStartingData(file);
  return result.ok ? [] : result.problems;
}

describe("checkStartingData", () => {
  it("refuses the committed file until the owner confirms it, and names every value left null", () => {
    expect(problemsOf(committed())).toEqual([
      "confirmedByOwner: the owner has not confirmed the prices and texts yet (set it to true)",
    ]);
    const gaps = committed();
    gaps.services[0].b2bPrice = null;
    gaps.travelByCity.blumenau.cost = null;
    expect(problemsOf(gaps)).toEqual([
      "services[tv-hidden-cable].b2bPrice: still empty (null), fill it in",
      "travelByCity.blumenau.cost: still empty (null), fill it in",
      "confirmedByOwner: the owner has not confirmed the prices and texts yet (set it to true)",
    ]);
  });

  it("marks every value the docs do not fix as a placeholder in its source", () => {
    const file = committed();
    for (const s of file.services)
      expect(s.source).toMatch(/B2B price: placeholder.*consumables 0: placeholder/);
    for (const t of Object.values(file.travelByCity) as { source: string }[])
      expect(t.source).toMatch(/^placeholder/);
  });

  it("sells washing by m² at placeholder prices; the rest stays an installation per piece (B-50)", () => {
    const file = committed();
    const washing = file.services.filter((s: { work?: string }) => s.work === "washing");
    expect(washing.map((s: { source: string }) => /retail price: placeholder/.test(s.source))).toEqual([
      true,
      true,
      true,
    ]);
    const result = checkStartingData(filled());
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(
      result.data.services
        .filter((s) => s.work === "washing")
        .map((s) => [s.code, s.unit, s.basePriceCents, s.b2bPriceCents, s.consumablesEstCents]),
    ).toEqual([
      ["house-facade-wash", "square_meter", 1_200, 1_200, 0],
      ["fence-wall-wash", "square_meter", 600, 600, 0],
      ["driveway-yard-wash", "square_meter", 1_500, 1_500, 0],
    ]);
    // The service is sold for a wall or a fence, so the client's message names both.
    expect(result.data.services.find((s) => s.code === "fence-wall-wash")?.ptPhrase).toBe(
      "o muro ou a cerca",
    );
    expect(
      result.data.services.filter((s) => s.work === "installation").every((s) => s.unit === "piece"),
    ).toBe(true);
  });

  it("turns reais and percents into centavos and basis points", () => {
    const result = checkStartingData(filled());
    if (!result.ok) throw new Error(result.problems.join("\n"));
    const { data } = result;
    expect(data.services.find((s) => s.code === "combo-apartamento-novo")).toMatchObject({
      basePriceCents: 119_000,
      b2bPriceCents: 119_000,
      consumablesEstCents: 0,
      upsell: true,
      combo: true,
    });
    expect(data.priceSteps.map((s) => [s.code, s.multiplierBp])).toEqual([
      ["base", 10_000],
      ["plus20", 12_000],
      ["plus40", 14_000],
      ["plus60", 16_000],
      ["b2b", 10_000],
    ]);
    expect(data.quoteRules).toEqual({
      targetTicketCents: 75_000,
      highCeilingBp: 3_000,
      porcelainPerPointCents: 8_000,
      urgentBp: 2_500,
      validityDays: 7,
    });
    expect(data.washing).toEqual({ minimumCents: 25_000 });
    expect(data.travelByCity).toEqual({
      blumenau: { feeCents: 0, costCents: 2_000 },
      "balneario-camboriu": { feeCents: 0, costCents: 8_106 },
    });
    expect(data.cities.filter((c) => c.launched).map((c) => c.code)).toEqual(["BLU", "BC"]);
  });

  it("lists every problem of a wrong file at once", () => {
    const file = filled();
    file.services[1].code = file.services[0].code;
    file.services[2].basePrice = 10.005;
    file.stages[1].cities.push("sao-paulo");
    file.priceSteps = file.priceSteps.filter((s: { code: string }) => s.code !== "plus60");
    delete file.travelByCity["balneario-camboriu"];
    file.templates.push({ code: "ANIV", nameRu: "ДР", namePt: "Aniversário", body: "Olá, {Nome}! {promo}" });
    const problems = problemsOf(file);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^services\[shelves-mirrors\]\.basePrice: at most 2 decimal/),
      ]),
    );
    // Shape problems come first; once the shape is right the rest are listed together.
    file.services[2].basePrice = 250;
    expect(problemsOf(file)).toEqual([
      "services.code: tv-hidden-cable appears twice",
      "stages[Stage 2].cities: no city sao-paulo",
      "travelByCity.balneario-camboriu: a launched city needs its travel fee and cost",
      "priceSteps: the step plus60 is missing",
      "templates[ANIV].body: variables are written {nome}, lower case in braces",
      "templates[ANIV].promo: the body uses {promo}",
    ]);
  });

  it("refuses a price of R$ 0 and takes consumables of R$ 0", () => {
    const file = filled();
    file.services[0].basePrice = 0;
    file.services[1].b2bPrice = 0;
    file.services[2].consumablesEstimate = 0;
    expect(problemsOf(file)).toEqual([
      "services[tv-hidden-cable].basePrice: a price above R$ 0",
      "services[roller-blind].b2bPrice: a price above R$ 0",
    ]);
  });

  it("refuses a base step that is not the list price itself", () => {
    const file = filled();
    file.priceSteps.find((s: { code: string }) => s.code === "base").percentOfList = 110;
    expect(problemsOf(file)).toEqual(["priceSteps[base].percentOfList: must be 100 (the list price itself)"]);
  });

  it("refuses a B2B step that is not the list price, extra fields and a file that is not an object", () => {
    const file = filled();
    file.priceSteps.find((s: { code: string }) => s.code === "b2b").percentOfList = 90;
    expect(problemsOf(file)).toEqual([
      "priceSteps[b2b].percentOfList: must be 100 (B2B clients pay the B2B column as it is)",
    ]);
    const extra = filled();
    extra.services[0].cnpj = "x";
    expect(problemsOf(extra)[0]).toMatch(/^services\[tv-hidden-cable\]/);
    expect(problemsOf([])).not.toEqual([]);
    expect(problemsOf(null)).not.toEqual([]);
  });
});
