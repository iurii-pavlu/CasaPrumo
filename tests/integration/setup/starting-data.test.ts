import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/db/client";
import * as schema from "@/db/schema";
import { verifyAuditChain } from "@/server/audit";
import { assertAppRole } from "@/server/db";
import { loadQuoteSettings, loadTravelByCity, loadTravelFeeCents } from "@/server/quotes/rules";
import { loadStartingData } from "@/server/setup/starting-data";
import { appDatabaseUrl, databaseUrl } from "../db/helpers";

// B-47 blocker B3: the starting data of a new installation (`starting-data`), on a fresh database
// as the app's own login, as on a new server. A scratch database, because it must start empty.

const scratch = `casaprumo_start_${randomBytes(4).toString("hex")}`;
const withDb = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const admin = new pg.Pool({ connectionString: databaseUrl(), max: 1 });
let ownerDb: Database;
let appDb: Database;

const committed = () => JSON.parse(readFileSync("deploy/starting-data.json", "utf8"));
/** The committed file as the owner fills and confirms it (test values where the docs left null). */
function filled() {
  const file = committed();
  file.confirmedByOwner = true;
  for (const s of file.services) {
    s.b2bPrice ??= Math.round(s.basePrice * 0.85);
    s.consumablesEstimate ??= 10;
  }
  file.travelByCity.blumenau = { fee: 0, cost: 20 };
  file.templates = [
    {
      code: "INDICA",
      nameRu: "Приведи друга",
      namePt: "Indicação",
      body: "Olá, {nome}! Indique um amigo e ganhe {promo}.",
      promo: "10% no próximo serviço",
    },
  ];
  return file;
}

const TABLES = [
  schema.cities,
  schema.stageCities,
  schema.stages,
  schema.priceSteps,
  schema.services,
  schema.messageTemplates,
  schema.settings,
] as const;

async function counts() {
  const out: number[] = [];
  for (const table of TABLES) out.push((await ownerDb.select().from(table)).length);
  return out;
}

beforeAll(async () => {
  await admin.query(`create database ${scratch}`);
  ownerDb = createDb(withDb(databaseUrl(), scratch), 2);
  await migrate(ownerDb, { migrationsFolder: "drizzle" });
  appDb = createDb(withDb(appDatabaseUrl(), scratch), 3);
  await assertAppRole(appDb);
}, 60_000);

beforeEach(async () => {
  await ownerDb.delete(schema.stageCities);
  for (const table of [
    schema.stages,
    schema.cities,
    schema.priceSteps,
    schema.services,
    schema.messageTemplates,
  ])
    await ownerDb.delete(table);
  await ownerDb.delete(schema.settings);
});

afterAll(async () => {
  for (const pool of [appDb?.$client, ownerDb?.$client]) pool?.on("error", () => {});
  await appDb?.$client.end();
  await ownerDb?.$client.end();
  await admin.query(`drop database if exists ${scratch} with (force)`);
  await admin.end();
});

describe("loadStartingData", () => {
  it("refuses the committed file as it is and writes nothing", async () => {
    const result = await loadStartingData(appDb, committed());
    expect(result.status).toBe("invalid");
    expect(await counts()).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("loads the filled file once, journalled, and the quote reads it", async () => {
    const at = new Date("2027-01-04T12:00:00Z");
    const result = await loadStartingData(appDb, filled(), at);
    expect(result).toEqual({
      status: "ok",
      counts: { cities: 5, stages: 3, priceSteps: 5, services: 7, templates: 1 },
      keptSettings: [],
    });

    const cities = await ownerDb.select().from(schema.cities).orderBy(asc(schema.cities.code));
    expect(cities.map((c) => [c.code, c.slug, c.launched, c.launchedAt?.toISOString() ?? null])).toEqual([
      ["BC", "balneario-camboriu", true, at.toISOString()],
      ["BLU", "blumenau", true, at.toISOString()],
      ["FLN", "florianopolis", false, null],
      ["ITJ", "itajai", false, null],
      ["ITP", "itapema", false, null],
    ]);
    const stages = await ownerDb
      .select({ name: schema.stages.name, rule: schema.stages.launchRule, city: schema.cities.slug })
      .from(schema.stageCities)
      .innerJoin(schema.stages, eq(schema.stages.id, schema.stageCities.stageId))
      .innerJoin(schema.cities, eq(schema.cities.id, schema.stageCities.cityId))
      .orderBy(asc(schema.stages.name), asc(schema.cities.slug));
    expect(stages.map((s) => `${s.name} ${(s.rule as { rule: string }).rule} ${s.city}`)).toEqual([
      "Stage 1 launched balneario-camboriu",
      "Stage 1 launched blumenau",
      "Stage 2 okrAndProfit itajai",
      "Stage 2 okrAndProfit itapema",
      "Stage 3 later florianopolis",
    ]);
    const steps = await ownerDb.select().from(schema.priceSteps);
    expect(steps.every((s) => s.activeFrom.getTime() === at.getTime() && s.activeTo === null)).toBe(true);
    const [tv] = await ownerDb
      .select()
      .from(schema.services)
      .where(eq(schema.services.code, "tv-hidden-cable"));
    expect(tv).toMatchObject({
      basePriceCents: 38_000,
      b2bPriceCents: 28_500,
      consumablesEstCents: 0,
      namePt: "Instalação de TV com cabos embutidos",
      active: true,
    });
    expect(tv).toMatchObject({ unit: "piece", work: "installation" });
    const [facade] = await ownerDb
      .select()
      .from(schema.services)
      .where(eq(schema.services.code, "house-facade-wash"));
    expect(facade).toMatchObject({ unit: "square_meter", work: "washing", basePriceCents: 1_200 });
    const [template] = await ownerDb.select().from(schema.messageTemplates);
    expect(template).toMatchObject({
      code: "INDICA",
      lang: "pt-BR",
      kind: "marketing",
      variables: ["nome", "promo"],
    });

    // The quote engine's own readers parse what was written.
    expect(await loadQuoteSettings(appDb, at)).toEqual({
      targetTicketCents: 75_000,
      highCeilingBp: 3_000,
      porcelainPerPointCents: 8_000,
      urgentBp: 2_500,
      washingMinimumCents: 25_000,
      validityDays: 7,
    });
    expect(Object.keys(await loadTravelByCity(appDb, at)).sort()).toEqual(["balneario-camboriu", "blumenau"]);
    expect(await loadTravelFeeCents(appDb, "balneario-camboriu", at)).toBe(0);

    const journal = await ownerDb.select().from(schema.auditEvents).orderBy(asc(schema.auditEvents.seq));
    const mine = journal.filter((e) => e.action === "starting_data_loaded" || e.entityType === "setting");
    expect(mine.map((e) => `${e.section} ${e.action} ${e.entityId}`)).toEqual([
      "settings create quote.rules",
      "settings create quote.washing",
      "settings create quote.travel_by_city",
      "settings starting_data_loaded starting-data",
    ]);
    expect((await verifyAuditChain(ownerDb)).ok).toBe(true);

    // Once is enough: a second run is refused and writes nothing.
    const before = await counts();
    expect(await loadStartingData(appDb, filled())).toEqual({
      status: "already_loaded",
      tables: ["cities", "services", "price_steps", "stages", "message_templates"],
    });
    expect(await counts()).toEqual(before);
    expect((await ownerDb.select().from(schema.auditEvents)).length).toBe(journal.length);
  });

  it("keeps a quote setting already saved in Settings", async () => {
    await ownerDb.insert(schema.settings).values({
      key: "quote.rules",
      value: {
        targetTicketCents: 80_000,
        highCeilingBp: 3_000,
        porcelainPerPointCents: 8_000,
        urgentBp: 2_500,
        validityDays: 7,
      },
    });
    const result = await loadStartingData(appDb, filled());
    expect(result).toMatchObject({ status: "ok", keptSettings: ["quote.rules"] });
    const rows = await ownerDb.select().from(schema.settings).where(eq(schema.settings.key, "quote.rules"));
    expect(rows).toHaveLength(1);
    expect((rows[0].value as { targetTicketCents: number }).targetTicketCents).toBe(80_000);
  });

  it("lets only one of two consoles at the same moment load it", async () => {
    const results = await Promise.all([loadStartingData(appDb, filled()), loadStartingData(appDb, filled())]);
    expect(results.map((r) => r.status).sort()).toEqual(["already_loaded", "ok"]);
    expect((await ownerDb.select().from(schema.cities)).length).toBe(5);
  });
});
