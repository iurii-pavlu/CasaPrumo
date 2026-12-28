import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { CsvColumns } from "@/features/marketing/ad-csv";
import type { SpendForm } from "@/features/marketing/ad-spend";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { importSpend, saveSpendDay, SpendError, type SeenEntry } from "@/server/marketing/ad-spend";
import { CampaignError } from "@/server/marketing/campaigns";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-04 on a real PostgreSQL, as the app role with row-level security: the owner
// and a manager type a day of ad spend or import a CSV; a day entered again
// replaces the first and is never added to it; a day changed meanwhile stops
// the save; the ledger stays as it was.

const NOW = new Date("2027-01-15T15:00:00Z");

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "contractor" | "accountant") => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const campaignOf = async (tx: DbExecutor, code: string) =>
  (await rows<{ id: string }>(tx, sql`select id from campaigns where code = ${code}`))[0]!.id;

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, work);

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof SpendError)
      return error.code === "INVALID" && Object.keys(error.errors).length > 0
        ? { INVALID: error.errors }
        : error.code;
    if (error instanceof CampaignError) return error.code;
    throw error;
  }
};

const form = (campaignId: string, patch: Partial<SpendForm> = {}): SpendForm => ({
  campaignId,
  date: "2027-01-14",
  spend: "35,50",
  impressions: "",
  clicks: "",
  conversations: "",
  ...patch,
});

const entry = (campaignId: string, date: string, spendCents: number, seen: number | null): SeenEntry => ({
  campaignId,
  date,
  spendCents,
  impressions: 1000,
  clicks: 20,
  conversations: null,
  seen,
});

const COLUMNS: CsvColumns = {
  campaign: "Nome da campanha",
  day: "Dia",
  spend: "Valor usado (BRL)",
  impressions: "Impressões",
  clicks: "Cliques no link",
  conversations: null,
};

const spendOf = (tx: DbExecutor, id: string) =>
  rows<{ date: string; spend_cents: string; source: string; version: number }>(
    tx,
    sql`select date::text as date, spend_cents, source, version from ad_spend_daily
        where campaign_id = ${id} and date >= '2027-01-01' order by date`,
  );

const journal = (tx: DbExecutor, entityType: string) =>
  rows<{ action: string; entity_id: string; summary_ru: string; diff: Record<string, unknown> }>(
    tx,
    sql`select action, entity_id, summary_ru, diff from audit_events
        where section = 'marketing' and entity_type = ${entityType} order by seq`,
  );

describe("ad spend on the server (C-04)", () => {
  it("a manager types a day; typing it again replaces it, both journalled, and the ledger is untouched", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const id = await campaignOf(tx, "IG03");
      const ledger = () =>
        rows(tx, sql`select count(*) as n, sum(amount_cents) as cents from ledger_entries`);
      const before = await ledger();
      const save = (patch: Partial<SpendForm>, seen: number | null) =>
        as(tx, manager, (i, a) => saveSpendDay(i, a, manager, form(id, patch), seen, NOW));

      await save({}, null);
      await save({ spend: "40", clicks: "12" }, 1);
      expect(await spendOf(tx, id)).toEqual([
        { date: "2027-01-14", spend_cents: "4000", source: "manual", version: 2 },
      ]);
      expect(await ledger()).toEqual(before);

      const entries = await journal(tx, "ad_spend");
      expect(entries.map((e) => [e.action, e.entity_id, e.summary_ru])).toEqual([
        ["create", id, "Расход на рекламу IG03 за 14/01/2027: R$ 35,50"],
        ["update", id, "Расход на рекламу IG03 за 14/01/2027: R$ 35,50 → R$ 40,00"],
      ]);
      expect(entries[1]!.diff).toEqual({
        "2027-01-14": {
          before: { spendCents: 3550, impressions: null, clicks: null, conversations: null },
          after: { spendCents: 4000, impressions: null, clicks: 12, conversations: null },
        },
      });
    });
  });

  it("refuses a day changed meanwhile, the same figures again, a bad form and an unknown campaign", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const id = await campaignOf(tx, "GA02");
      const save = (f: SpendForm, seen: number | null, actor = owner) =>
        refusal(as(tx, actor, (i, a) => saveSpendDay(i, a, actor, f, seen, NOW)));
      // A closed campaign takes a late day too.
      expect(await save(form(id), null)).toBe("saved");
      // Another device still shows an empty day, or an older version.
      expect(await save(form(id, { spend: "99" }), null)).toBe("STALE");
      expect(await save(form(id, { spend: "99" }), 7)).toBe("STALE");
      expect(await save(form(id), 1)).toBe("UNCHANGED");
      expect(await save(form(id, { spend: "x" }), 1)).toEqual({ INVALID: { spend: "invalid" } });
      // Today is 15/01 in São Paulo.
      expect(await save(form(id, { date: "2027-01-16" }), null)).toEqual({ INVALID: { date: "future" } });
      expect(await save(form(w.jobA), null)).toBe("NOT_FOUND");
      expect(await save(form("not-an-id"), null)).toBe("NOT_FOUND");
      expect(await save(form(id, { spend: "50" }), 1, w.installerA)).toBe("FORBIDDEN");
      expect(await save(form(id, { spend: "50" }), 1, await personOf(tx, "contractor"))).toBe("FORBIDDEN");
      expect(await save(form(id, { spend: "50" }), 1, await personOf(tx, "accountant"))).toBe("FORBIDDEN");
      expect(await spendOf(tx, id)).toEqual([
        { date: "2027-01-14", spend_cents: "3550", source: "manual", version: 1 },
      ]);
    });
  });

  it("imports the days of a CSV, replaces typed ones, and imports the same file twice without adding it up", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const ig = await campaignOf(tx, "IG03");
      const bc = await campaignOf(tx, "IG04");
      await as(tx, manager, (i, a) => saveSpendDay(i, a, manager, form(ig), null, NOW));
      const load = (entries: SeenEntry[], columns = COLUMNS) =>
        as(tx, manager, (i, a) => importSpend(i, a, manager, "meta", columns, entries, NOW));

      expect(
        await load([
          entry(ig, "2027-01-13", 1000, null),
          entry(ig, "2027-01-14", 3600, 1),
          entry(bc, "2027-01-14", 500, null),
        ]),
      ).toEqual({ saved: 3, unchanged: 0 });
      expect(await spendOf(tx, ig)).toEqual([
        { date: "2027-01-13", spend_cents: "1000", source: "csv", version: 1 },
        { date: "2027-01-14", spend_cents: "3600", source: "csv", version: 2 },
      ]);
      const entries = (await journal(tx, "ad_spend")).slice(1);
      expect(entries.map((e) => [e.entity_id, e.summary_ru]).sort()).toEqual(
        [
          [
            ig,
            "Расход на рекламу IG03 из CSV Meta Ads: дней 2 (13/01/2027 – 14/01/2027), R$ 46,00, из них заменено 1",
          ],
          [bc, "Расход на рекламу IG04 из CSV Meta Ads: дней 1 (14/01/2027 – 14/01/2027), R$ 5,00"],
        ].sort(),
      );

      // The same file again: nothing to write.
      expect(await refusal(load([entry(ig, "2027-01-13", 1000, 1), entry(ig, "2027-01-14", 3600, 2)]))).toBe(
        "UNCHANGED",
      );
      // One new day beside a known one: only the new one is written.
      expect(await load([entry(ig, "2027-01-12", 700, null), entry(ig, "2027-01-13", 1000, 1)])).toEqual({
        saved: 1,
        unchanged: 1,
      });
      // The columns are remembered once, and journalled only when they change.
      expect((await journal(tx, "ad_csv_columns")).map((e) => e.entity_id)).toEqual(["meta"]);

      const data = await dbRepositories(
        tx,
        rowScopeOf({ role: "manager", personId: manager }),
      ).marketing.load();
      expect(data.csvColumns).toEqual({ meta: COLUMNS });
      // The seed's week (R$ 120,00) and the three days above.
      expect(data.campaigns.find((c) => c.id === ig)).toMatchObject({
        spendCents: 12_000 + 5300,
        lastSpend: { date: "2027-01-14", savedAt: NOW.toISOString(), source: "csv" },
      });
      const days = data.spendDays.filter((d) => d.campaignId === ig);
      expect(days).toHaveLength(10);
      expect(days[0]).toEqual({
        campaignId: ig,
        date: "2027-01-14",
        spendCents: 3600,
        impressions: 1000,
        clicks: 20,
        conversations: null,
        source: "csv",
        version: 2,
      });
    });
  });

  it("an import is all or nothing", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const ig = await campaignOf(tx, "IG03");
      const google = await campaignOf(tx, "GA01");
      const load = (entries: SeenEntry[]) =>
        refusal(as(tx, owner, (i, a) => importSpend(i, a, owner, "meta", COLUMNS, entries, NOW)));
      const good = entry(ig, "2027-01-13", 1000, null);
      expect(await load([good, entry(ig, "2026-12-06", 1, null)])).toBe("STALE");
      expect(await load([good, entry(google, "2027-01-13", 100, null)])).toBe("INVALID");
      expect(await load([good, good])).toBe("INVALID");
      expect(await load([good, entry(ig, "2027-01-16", 100, null)])).toBe("INVALID");
      expect(await load([good, entry(ig, "2027-01-12", -100, null)])).toBe("INVALID");
      expect(await load([])).toBe("INVALID");
      expect(await spendOf(tx, ig)).toEqual([]);
      expect(await journal(tx, "ad_spend")).toEqual([]);
      expect(await journal(tx, "ad_csv_columns")).toEqual([]);
    });
  });

  it("the database itself keeps one row a day, refuses a delete, shows a contractor own spend only and hides it from the other roles", async () => {
    await inWorld(async (tx, w) => {
      const owner = await personOf(tx, "owner");
      const id = await campaignOf(tx, "IG03");
      const code = async (query: ReturnType<typeof sql>) => {
        try {
          await tx.transaction(async (inner) => {
            await setRowScope(inner, rowScopeOf({ role: "owner", personId: owner }));
            await inner.execute(query);
          });
          return null;
        } catch (error) {
          return (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
        }
      };
      const insert = (cents: number) =>
        sql`insert into ad_spend_daily (campaign_id, date, spend_cents, source) values (${id}, '2026-12-06', ${cents}, 'manual')`;
      expect(await code(insert(100))).toBe("23505");
      expect(await code(insert(-1))).toBe("23514");
      expect(await code(sql`delete from ad_spend_daily where campaign_id = ${id}`)).toBe("42501");
      expect(await code(sql`update ad_spend_daily set date = '2026-01-01' where campaign_id = ${id}`)).toBe(
        "42501",
      );
      // C-15: own campaigns' days for a contractor, nothing of a campaign without them.
      const contractor = await personOf(tx, "contractor");
      await rows(tx, sql`update campaigns set contractor_id = null where id = ${id}`);
      const own = await rows<{ id: string }>(
        tx,
        sql`select a.id from ad_spend_daily a join campaigns c on c.id = a.campaign_id
            where c.contractor_id = ${contractor} order by a.id`,
      );
      expect(own.length).toBeGreaterThan(0);
      await tx.transaction(async (inner) => {
        await setRowScope(inner, rowScopeOf({ role: "contractor", personId: contractor }));
        expect((await inner.execute(sql`select id from ad_spend_daily order by id`)).rows).toEqual(own);
        expect((await inner.execute(sql`select channel from ad_csv_columns`)).rows).toEqual([]);
      });
      for (const [role, personId] of [
        ["accountant", await personOf(tx, "accountant")],
        ["installer", w.installerA],
      ] as const)
        await tx.transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role, personId }));
          expect((await inner.execute(sql`select id from ad_spend_daily`)).rows, role).toEqual([]);
          expect((await inner.execute(sql`select channel from ad_csv_columns`)).rows, role).toEqual([]);
        });
    });
  });
});
