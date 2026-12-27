/**
 * The starting data of a new installation (B-47 blocker B3, docs/RUNBOOK_INSTALL.md
 * `starting-data`): cities, expansion stages, price steps, the price list, the quote rules and the
 * travel fee per city, read from `deploy/starting-data.json` after the owner checked it. The
 * migrations fill only `role_permissions`, and the demo seed must never run on a real server, so
 * without this a clean server has no city to take a lead in and nothing to quote.
 *
 * The whole file is checked before anything is written: a value still `null` (the docs did not
 * fix it, the owner fills it in), a file the owner has not marked confirmed, a duplicate code or a
 * stage naming an unknown city are refused with the list of every problem, and nothing changes.
 * Refused as well once cities, services, price steps, stages or message templates exist (it runs
 * once; later changes go through Settings). One run at a time (an advisory lock), in one
 * transaction with its journal entries. Prices in the file are in reais (`380` = R$ 380,00);
 * the database keeps centavos.
 */
import { count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { systemContext, withAudit, type DbExecutor } from "../audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import {
  QUOTE_RULES_KEY,
  rulesValue,
  TRAVEL_KEY,
  travelValue,
  WASHING_KEY,
  washingValue,
} from "../quotes/rules";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Up to R$ 1.000.000, like a quote (BACKEND §4.2). */
const MAX_REAIS = 1_000_000;

const reais = z
  .number()
  .min(0)
  .max(MAX_REAIS)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "at most 2 decimal places (centavos)");
/** A price the client pays: at least R$ 0,01 (a free service is not a price list entry). */
const price = reais.refine((v) => v >= 0.01, "a price above R$ 0");
const percent = z.number().min(0).max(100).refine(Number.isInteger, "a whole percent");
const text = (max: number) => z.string().trim().min(1).max(max);
const source = z.string().trim().max(600).optional();

const citySchema = z
  .object({
    slug: z.string().regex(SLUG),
    code: z.string().regex(/^[A-Z]{2,4}$/, "2 to 4 capital letters"),
    name: text(80),
    launched: z.boolean(),
    source,
  })
  .strict();

const stageSchema = z
  .object({
    name: text(80),
    /** How its cities open: `launched` (open now), `okrAndProfit` (next), `later`. */
    rule: z.enum(["launched", "okrAndProfit", "later"]),
    cities: z.array(z.string().regex(SLUG)).min(1),
    source,
  })
  .strict();

const stepSchema = z
  .object({
    code: z.enum(schema.priceStepCode.enumValues),
    name: text(40),
    /** 120 = list price +20 %. */
    percentOfList: z.number().int().min(1).max(1000),
    source,
  })
  .strict();

const serviceSchema = z
  .object({
    code: z.string().regex(SLUG).max(60),
    nameRu: text(120),
    namePt: text(120),
    /** "para instalar <ptPhrase>", or "lavar <ptPhrase> com alta pressão", in the PT-BR client message. */
    ptPhrase: text(200).nullable().optional(),
    unit: z.enum(schema.serviceUnit.enumValues).default("piece"),
    work: z.enum(schema.serviceWork.enumValues).default("installation"),
    basePrice: price,
    b2bPrice: price,
    consumablesEstimate: reais,
    upsell: z.boolean().default(false),
    combo: z.boolean().default(false),
    source,
  })
  .strict();

const quoteRulesSchema = z
  .object({
    targetTicket: reais,
    highCeilingPercent: percent,
    porcelainPerPoint: reais,
    urgentPercent: percent,
    /** Smallest order with washing in it, before the travel fee; 0 = none. */
    washingMinimum: reais,
    validityDays: z.number().int().min(1).max(60),
    source,
  })
  .strict();

const travelSchema = z.object({ fee: reais, cost: reais, source }).strict();

const templateSchema = z
  .object({
    code: z.string().regex(/^[A-Z0-9_]{2,20}$/),
    nameRu: text(120),
    namePt: text(120),
    purposeRu: text(300).optional(),
    purposePt: text(300).optional(),
    /** PT-BR text; `{nome}` and the other variables in braces. */
    body: z.string().trim().min(1).max(2000),
    promo: text(200).optional(),
    source,
  })
  .strict();

export const startingDataFile = z
  .object({
    $comment: z.union([z.string(), z.array(z.string())]).optional(),
    /** The owner sets it to true after checking every price and text (docs/RUNBOOK_INSTALL.md). */
    confirmedByOwner: z.boolean(),
    cities: z.array(citySchema).min(1).max(50),
    stages: z.array(stageSchema).max(20),
    priceSteps: z.array(stepSchema),
    services: z.array(serviceSchema).min(1).max(500),
    quoteRules: quoteRulesSchema,
    travelByCity: z.record(z.string().regex(SLUG), travelSchema),
    templates: z.array(templateSchema).max(100),
  })
  .strict();

export type StartingDataFile = z.infer<typeof startingDataFile>;

/** Where the value sits, readable: `services[tv-hidden-cable].b2bPrice`. */
function pathOf(root: unknown, path: readonly PropertyKey[]): string {
  let node: unknown = root;
  let out = "";
  for (const key of path) {
    if (typeof key === "number") {
      const item = Array.isArray(node) ? (node[key] as Record<string, unknown> | undefined) : undefined;
      const label = item && typeof item === "object" ? (item.code ?? item.slug ?? item.name) : undefined;
      out += `[${typeof label === "string" ? label : key}]`;
    } else out += out ? `.${String(key)}` : String(key);
    node = node && typeof node === "object" ? (node as Record<PropertyKey, unknown>)[key] : undefined;
  }
  return out || "(file)";
}

/** Every `null` in the file: the values the docs did not fix and the owner still has to fill in. */
function nullsOf(value: unknown, path: PropertyKey[] = []): PropertyKey[][] {
  if (value === null) return [path];
  if (Array.isArray(value)) return value.flatMap((v, i) => nullsOf(v, [...path, i]));
  if (typeof value === "object" && value)
    return Object.entries(value).flatMap(([k, v]) => (k === "ptPhrase" ? [] : nullsOf(v, [...path, k])));
  return [];
}

export interface StartingData {
  cities: { slug: string; code: string; name: string; launched: boolean }[];
  stages: { name: string; rule: "launched" | "okrAndProfit" | "later"; cities: string[] }[];
  priceSteps: {
    code: (typeof schema.priceStepCode.enumValues)[number];
    name: string;
    multiplierBp: number;
  }[];
  services: {
    code: string;
    nameRu: string;
    namePt: string;
    ptPhrase: string | null;
    unit: (typeof schema.serviceUnit.enumValues)[number];
    work: (typeof schema.serviceWork.enumValues)[number];
    basePriceCents: number;
    b2bPriceCents: number;
    consumablesEstCents: number;
    upsell: boolean;
    combo: boolean;
  }[];
  quoteRules: z.infer<typeof rulesValue>;
  washing: z.infer<typeof washingValue>;
  travelByCity: z.infer<typeof travelValue>;
  templates: {
    code: string;
    nameRu: string;
    namePt: string;
    purposeRu: string | null;
    purposePt: string | null;
    body: string;
    variables: string[];
    promo: string | null;
  }[];
}

export type CheckResult = { ok: true; data: StartingData } | { ok: false; problems: string[] };

const cents = (reaisValue: number) => Math.round(reaisValue * 100);
const bp = (percentValue: number) => Math.round(percentValue * 100);

/**
 * Checks the whole file and turns it into rows. Reports every problem at once (up to 100), so the
 * owner fixes the file in one go.
 */
export function checkStartingData(input: unknown): CheckResult {
  const problems: string[] = [];
  for (const path of nullsOf(input)) problems.push(`${pathOf(input, path)}: still empty (null), fill it in`);
  const notConfirmed =
    "confirmedByOwner: the owner has not confirmed the prices and texts yet (set it to true)";
  if (problems.length) {
    if ((input as { confirmedByOwner?: unknown } | null)?.confirmedByOwner !== true)
      problems.push(notConfirmed);
    return { ok: false, problems: problems.slice(0, 100) };
  }

  const parsed = startingDataFile.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.slice(0, 100).map((i) => `${pathOf(input, i.path)}: ${i.message}`),
    };
  const file = parsed.data;

  if (!file.confirmedByOwner) problems.push(notConfirmed);
  const dupes = (label: string, values: string[]) => {
    const seen = new Set<string>();
    for (const v of values) {
      if (seen.has(v)) problems.push(`${label}: ${v} appears twice`);
      seen.add(v);
    }
  };
  dupes(
    "cities.slug",
    file.cities.map((c) => c.slug),
  );
  dupes(
    "cities.code",
    file.cities.map((c) => c.code),
  );
  dupes(
    "stages.name",
    file.stages.map((s) => s.name),
  );
  dupes(
    "priceSteps.code",
    file.priceSteps.map((s) => s.code),
  );
  dupes(
    "services.code",
    file.services.map((s) => s.code),
  );
  dupes(
    "templates.code",
    file.templates.map((t) => t.code),
  );

  const slugs = new Set(file.cities.map((c) => c.slug));
  for (const stage of file.stages)
    for (const slug of stage.cities)
      if (!slugs.has(slug)) problems.push(`stages[${stage.name}].cities: no city ${slug}`);
  if (!file.cities.some((c) => c.launched)) problems.push("cities: at least one city must be launched");
  for (const city of file.cities)
    if (city.launched && !file.travelByCity[city.slug])
      problems.push(`travelByCity.${city.slug}: a launched city needs its travel fee and cost`);
  for (const slug of Object.keys(file.travelByCity))
    if (!slugs.has(slug)) problems.push(`travelByCity.${slug}: no such city`);
  for (const code of schema.priceStepCode.enumValues)
    if (!file.priceSteps.some((s) => s.code === code))
      problems.push(`priceSteps: the step ${code} is missing`);
  const base = file.priceSteps.find((s) => s.code === "base");
  if (base && base.percentOfList !== 100)
    problems.push("priceSteps[base].percentOfList: must be 100 (the list price itself)");
  const b2b = file.priceSteps.find((s) => s.code === "b2b");
  if (b2b && b2b.percentOfList !== 100)
    problems.push("priceSteps[b2b].percentOfList: must be 100 (B2B clients pay the B2B column as it is)");
  if (!file.services.some((s) => !s.combo))
    problems.push("services: at least one service that is not a combo");
  for (const t of file.templates) {
    const open = (t.body.match(/\{/g) ?? []).length;
    const close = (t.body.match(/\}/g) ?? []).length;
    if (open !== close || /\{(?![a-z_]+\})/.test(t.body))
      problems.push(`templates[${t.code}].body: variables are written {nome}, lower case in braces`);
    if (/\{promo\}/.test(t.body) && !t.promo)
      problems.push(`templates[${t.code}].promo: the body uses {promo}`);
  }
  if (problems.length) return { ok: false, problems: problems.slice(0, 100) };

  const quoteRules = rulesValue.parse({
    targetTicketCents: cents(file.quoteRules.targetTicket),
    highCeilingBp: bp(file.quoteRules.highCeilingPercent),
    porcelainPerPointCents: cents(file.quoteRules.porcelainPerPoint),
    urgentBp: bp(file.quoteRules.urgentPercent),
    validityDays: file.quoteRules.validityDays,
  });
  const washing = washingValue.parse({ minimumCents: cents(file.quoteRules.washingMinimum) });
  const travelByCity = travelValue.parse(
    Object.fromEntries(
      Object.entries(file.travelByCity).map(([slug, t]) => [
        slug,
        { feeCents: cents(t.fee), costCents: cents(t.cost) },
      ]),
    ),
  );
  return {
    ok: true,
    data: {
      cities: file.cities.map(({ slug, code, name, launched }) => ({ slug, code, name, launched })),
      stages: file.stages.map(({ name, rule, cities }) => ({ name, rule, cities })),
      priceSteps: file.priceSteps.map((s) => ({
        code: s.code,
        name: s.name,
        multiplierBp: bp(s.percentOfList),
      })),
      services: file.services.map((s) => ({
        code: s.code,
        nameRu: s.nameRu,
        namePt: s.namePt,
        ptPhrase: s.ptPhrase ?? null,
        unit: s.unit,
        work: s.work,
        basePriceCents: cents(s.basePrice),
        b2bPriceCents: cents(s.b2bPrice),
        consumablesEstCents: cents(s.consumablesEstimate),
        upsell: s.upsell,
        combo: s.combo,
      })),
      quoteRules,
      washing,
      travelByCity,
      templates: file.templates.map((t) => ({
        code: t.code,
        nameRu: t.nameRu,
        namePt: t.namePt,
        purposeRu: t.purposeRu ?? null,
        purposePt: t.purposePt ?? null,
        body: t.body,
        variables: [...new Set([...t.body.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]))],
        promo: t.promo ?? null,
      })),
    },
  };
}

export type LoadResult =
  | {
      status: "ok";
      counts: { cities: number; stages: number; priceSteps: number; services: number; templates: number };
      /** Settings that a save in Settings → Компания made before this run: kept, not overwritten. */
      keptSettings: string[];
    }
  | { status: "invalid"; problems: string[] }
  | { status: "already_loaded"; tables: string[] };

const FILLED = [
  ["cities", schema.cities],
  ["services", schema.services],
  ["price_steps", schema.priceSteps],
  ["stages", schema.stages],
  ["message_templates", schema.messageTemplates],
] as const;

/**
 * Loads the starting data once, as the system, in one transaction with its journal: one
 * `starting_data_loaded` entry with the counts and codes, and one `create` per setting written.
 * Every row starts in force now (`at`); the price steps all start now as well, and the owner picks
 * the week's step on the quote screen (BACKEND §4.2).
 */
export async function loadStartingData(db: DbExecutor, input: unknown, at = new Date()): Promise<LoadResult> {
  const checked = checkStartingData(input);
  if (!checked.ok) return { status: "invalid", problems: checked.problems };
  const data = checked.data;
  try {
    return await withAudit(db, systemContext("system"), async (tx, audit) => {
      // A console command marks its writes as the server's (S5b: unmarked writes are refused).
      await setRowScope(tx, systemScope);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('casa-prumo:starting-data'))`);
      const filled: string[] = [];
      for (const [name, table] of FILLED) {
        const [row] = await tx.select({ n: count() }).from(table);
        if (row.n > 0) filled.push(name);
      }
      if (filled.length) throw new AlreadyLoaded(filled);

      const cityRows = await tx
        .insert(schema.cities)
        .values(data.cities.map((c) => ({ ...c, launchedAt: c.launched ? at : null })))
        .returning({ id: schema.cities.id, slug: schema.cities.slug });
      const cityId = new Map(cityRows.map((c) => [c.slug, c.id]));
      for (const stage of data.stages) {
        const [row] = await tx
          .insert(schema.stages)
          .values({ name: stage.name, launchRule: { rule: stage.rule } })
          .returning({ id: schema.stages.id });
        await tx
          .insert(schema.stageCities)
          .values(stage.cities.map((slug) => ({ stageId: row.id, cityId: cityId.get(slug)! })));
      }
      await tx.insert(schema.priceSteps).values(data.priceSteps.map((s) => ({ ...s, activeFrom: at })));
      await tx.insert(schema.services).values(data.services);
      if (data.templates.length)
        await tx
          .insert(schema.messageTemplates)
          .values(data.templates.map((t) => ({ ...t, lang: "pt-BR" as const, kind: "marketing" as const })));

      const keptSettings: string[] = [];
      for (const [key, value] of [
        [QUOTE_RULES_KEY, data.quoteRules],
        [WASHING_KEY, data.washing],
        [TRAVEL_KEY, data.travelByCity],
      ] as const) {
        const [saved] = await tx
          .select({ id: schema.settings.id })
          .from(schema.settings)
          .where(eq(schema.settings.key, key))
          .limit(1);
        if (saved) {
          keptSettings.push(key);
          continue;
        }
        await tx.insert(schema.settings).values({ key, value, version: 1, effectiveFrom: at });
        audit.record({
          section: "settings",
          action: "create",
          entityType: "setting",
          entityId: key,
          summaryRu: `Настройка ${key} задана из стартовых данных`,
          diff: { after: value },
        });
      }

      const counts = {
        cities: data.cities.length,
        stages: data.stages.length,
        priceSteps: data.priceSteps.length,
        services: data.services.length,
        templates: data.templates.length,
      };
      audit.record({
        section: "settings",
        action: "starting_data_loaded",
        entityType: "installation",
        entityId: "starting-data",
        summaryRu: `Стартовые данные загружены с консоли сервера: городов ${counts.cities}, этапов ${counts.stages}, ступеней цены ${counts.priceSteps}, услуг ${counts.services}, шаблонов ${counts.templates}`,
        diff: {
          after: {
            cities: data.cities.map((c) => c.slug),
            priceSteps: data.priceSteps.map((s) => `${s.code} ${s.multiplierBp}`),
            services: data.services.map((s) => `${s.code} ${s.basePriceCents}/${s.b2bPriceCents}`),
            templates: data.templates.map((t) => t.code),
            keptSettings,
          },
        },
      });
      return { status: "ok", counts, keptSettings } as const;
    });
  } catch (error) {
    // A refusal writes nothing: the transaction (and its journal entries) is rolled back.
    if (error instanceof AlreadyLoaded) return { status: "already_loaded", tables: error.tables };
    throw error;
  }
}

class AlreadyLoaded extends Error {
  readonly tables: string[];

  constructor(tables: string[]) {
    super(`already loaded: ${tables.join(", ")}`);
    this.tables = tables;
  }
}
