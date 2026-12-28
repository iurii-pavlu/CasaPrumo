import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { recorded } from "@/server/ads/fixtures/recorded";
import type { AdsResponse } from "@/server/ads/transport";
import { readGa4Config } from "@/server/analytics/config";
import { GA4_ENV, ga4Config, ga4Failure, ga4Read, ga4Token } from "@/server/analytics/fixtures/ga4";
import { Ga4Adapter } from "@/server/analytics/ga4-adapter";
import type { DbExecutor } from "@/server/audit";
import { ga4SyncJob } from "@/server/jobs/web-traffic";
import { loadSiteTraffic, syncWebTraffic } from "@/server/marketing/web-traffic";
import { queryMetrics } from "@/server/reporting/metrics";
import { runSqlReadonly } from "@/server/reporting/run-sql";
import { dbRepositories } from "@/server/repositories/db";
import { asOwner, inWorld } from "../installer/world";

// C-24 on a real PostgreSQL, as the app role with row-level security: recorded
// answers of Google Analytics go through the real adapter into
// `web_traffic_daily`, the site card, the agents' view and the two metrics.

const NOW = new Date("2027-01-15T09:15:00Z");
const NEXT = new Date("2027-01-16T09:15:00Z");
const ROLLBACK = new Error("rolled back on purpose");

/** A read-only call of the agents inside the test's own transaction: a savepoint, rolled back afterwards. */
const inside = (tx: DbExecutor) => ({
  async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await tx.transaction(async (sp) => {
        out = await fn(sp);
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
    return out as T;
  },
});

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}
const personOf = async (tx: DbExecutor, role: Role): Promise<string> => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status)
          values (${`Teste ${role}`}, ${`${role}@test.example`}, ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const sync = (tx: DbExecutor, now: Date, ...answers: AdsResponse[]) => {
  const { transport, asked } = recorded(...answers);
  return { result: syncWebTraffic(tx, new Ga4Adapter(ga4Config(), transport), { now }), asked };
};
const daysOf = async (tx: DbExecutor) =>
  (
    await rows<{ d: string; s: number; w: number | null; a: number | null; p: number | null }>(
      tx,
      sql`select date::text as d, sessions as s, whatsapp_clicks as w, ai_sessions as a, ai_whatsapp_clicks as p
          from web_traffic_daily order by date`,
    )
  ).map(({ d, s, w, a, p }) => [d, s, w, a, p]);
const journal = (tx: DbExecutor) =>
  rows<{ summary_ru: string; result: string; error_code: string | null; diff: Record<string, unknown> }>(
    tx,
    sql`select summary_ru, result, error_code, diff from audit_events
        where entity_type = 'web_traffic' and section = 'marketing' and actor_type = 'job' order by seq`,
  );
/** What the site card gets, read as that person. */
const site = async (tx: DbExecutor, role: "owner" | "manager" = "owner") => {
  const personId = await personOf(tx, role);
  return tx.transaction(async (inner) => {
    await setRowScope(inner, rowScopeOf({ role, personId }));
    return loadSiteTraffic(inner, NOW);
  });
};

const WEEK = ga4Read(
  { "2027-01-10": 20, "2027-01-12": 26, "2027-01-14": 30 },
  { "2027-01-12": 2, "2027-01-14": 3 },
  { "2027-01-14": 4 },
  { "2027-01-14": 1 },
);
const SAVED = [
  ["2027-01-10", 20, null, 0, null],
  ["2027-01-11", 0, null, 0, null],
  ["2027-01-12", 26, 2, 0, 0],
  ["2027-01-14", 30, 3, 4, 1],
];

describe("the site's visits read from Google Analytics (C-24)", () => {
  it("saves each day once, repeats without a change, and takes what Google corrects", async () => {
    await inWorld(async (tx) => {
      expect(await site(tx)).toBeNull();
      const first = sync(tx, NOW, ...WEEK);
      // The first read goes back 90 days: the site may have been counted before it was connected.
      expect(await first.result).toEqual({ from: "2026-10-17", to: "2027-01-14", changed: 4, leftOut: 0 });
      expect(await daysOf(tx)).toEqual(SAVED);
      const scope = rowScopeOf({ role: "owner", personId: await personOf(tx, "owner") });
      expect((await dbRepositories(tx, scope).marketing.load()).site).toMatchObject({
        sync: { last: { readAt: NOW.toISOString(), through: "2027-01-14" }, leftOut: 0, error: null },
      });
      const again = sync(tx, NOW, ...WEEK);
      // From then on the last 14 days.
      expect(await again.result).toEqual({ from: "2027-01-01", to: "2027-01-14", changed: 0, leftOut: 0 });
      expect(await daysOf(tx)).toEqual(SAVED);

      const late = ga4Read(
        { "2027-01-10": 20, "2027-01-12": 26, "2027-01-14": 33, "2027-01-15": 12 },
        { "2027-01-12": 2, "2027-01-14": 3 },
        { "2027-01-14": 4 },
        { "2027-01-14": 1 },
      );
      // The 13th is over for Google by now, so its silence is a zero.
      expect(await sync(tx, NEXT, ...late).result).toMatchObject({ changed: 3 });
      expect(await daysOf(tx)).toEqual([
        ...SAVED.slice(0, 3),
        ["2027-01-13", 0, 0, 0, 0],
        ["2027-01-14", 33, 3, 4, 1],
        ["2027-01-15", 12, 0, 0, 0],
      ]);
      const entries = await journal(tx);
      expect(entries.map((e) => e.result)).toEqual(["ok", "ok", "ok"]);
      expect(entries[2]!.summary_ru).toBe(
        "Посещения сайта прочитаны из Google Analytics за 02/01/2027 – 15/01/2027: изменено дней 3",
      );
      expect(entries[2]!.diff["2027-01-14"]).toEqual({
        before: { sessions: 30, whatsappClicks: 3, aiSessions: 4, aiWhatsappClicks: 1 },
        after: { sessions: 33, whatsappClicks: 3, aiSessions: 4, aiWhatsappClicks: 1 },
      });
    });
  });

  it("writes nothing but the reason when a read fails, and recovers", async () => {
    await inWorld(async (tx) => {
      await sync(tx, NOW, ...WEEK).result;
      const denied = () => sync(tx, NEXT, ga4Token(), ga4Failure(403, "PERMISSION_DENIED")).result;
      await expect(denied()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(denied()).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      expect(await daysOf(tx)).toEqual(SAVED);
      expect((await site(tx))!.sync).toMatchObject({
        last: { readAt: NOW.toISOString(), through: "2027-01-14" },
        error: { code: "ACCESS_DENIED", at: NEXT.toISOString() },
      });
      // A retry of the same failure is not told twice.
      expect((await journal(tx)).map((e) => e.error_code)).toEqual([null, "ACCESS_DENIED"]);
      // Two answers of four: nothing is taken from them.
      const [token, batch] = ga4Read({ "2027-01-14": 99 });
      const half = JSON.parse(batch!.body) as { reports: unknown[] };
      const cut = { status: 200, body: JSON.stringify({ reports: half.reports.slice(0, 2) }) };
      await expect(sync(tx, NEXT, token!, cut).result).rejects.toMatchObject({ code: "RESPONSE_INVALID" });
      expect(await daysOf(tx)).toEqual(SAVED);
      await sync(tx, NEXT, ...WEEK).result;
      expect((await site(tx))!.sync).toMatchObject({ error: null, last: { through: "2027-01-15" } });
    });
  });

  it("leaves a day as it was where Google kept its figures back", async () => {
    await inWorld(async (tx) => {
      await sync(tx, NOW, ...WEEK).result;
      const kept = ga4Read(
        { "2027-01-14": 30 },
        { "2027-01-14": 3 },
        { "2027-01-14": 4 },
        { "2027-01-14": 1 },
        {
          subjectToThresholding: true,
        },
      );
      expect(await sync(tx, NOW, ...kept).result).toMatchObject({ changed: 0, leftOut: 3 });
      expect(await daysOf(tx)).toEqual(SAVED);
      expect((await site(tx))!.sync).toMatchObject({ leftOut: 3 });
      expect((await journal(tx)).at(-1)).toMatchObject({ result: "error", error_code: "SITE_DAYS_LEFT_OUT" });
    });
  });

  it("does nothing without the keys, says so with half of them, and forgets its state when they go", async () => {
    await inWorld(async (tx) => {
      const run = (job: ReturnType<typeof ga4SyncJob>) =>
        job.run({ db: tx as never, data: {}, attempt: 1, signal: new AbortController().signal });
      await run(ga4SyncJob(() => null));
      expect(await site(tx)).toBeNull();
      expect(await journal(tx)).toEqual([]);
      const half = ga4SyncJob(() => {
        readGa4Config({ ...GA4_ENV, GA4_PROPERTY_ID: "" });
        return null;
      });
      await expect(run(half)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      expect((await site(tx))!.sync).toMatchObject({ last: null, error: { code: "CONFIG_INVALID" } });
      await sync(tx, NOW, ...WEEK).result;
      await run(ga4SyncJob(() => null));
      // The visits stay, nobody waits for new ones.
      expect(await daysOf(tx)).toEqual(SAVED);
      expect((await rows(tx, sql`select last_ok_at, error_code from web_traffic_sync`))[0]).toEqual({
        last_ok_at: null,
        error_code: null,
      });
    });
  });

  it("is read by the owner and a manager alone, written by the job alone, deleted by nobody", async () => {
    await inWorld(async (tx) => {
      await sync(tx, NOW, ...WEEK).result;
      const as = async (role: Role, query: ReturnType<typeof sql>) => {
        const personId = await personOf(tx, role);
        try {
          return await tx.transaction(async (inner) => {
            await setRowScope(inner, rowScopeOf({ role, personId }));
            return (await inner.execute(query)).rowCount;
          });
        } catch (error) {
          return ((error as { cause?: { code?: string } }).cause ?? (error as { code?: string })).code;
        }
      };
      for (const table of ["web_traffic_daily", "web_traffic_sync"]) {
        const all = sql`select * from ${sql.identifier(table)}`;
        const count = table === "web_traffic_daily" ? 4 : 1;
        expect([await as("owner", all), await as("manager", all)]).toEqual([count, count]);
        for (const role of ["installer", "contractor", "accountant"] as const)
          expect([role, await as(role, all)]).toEqual([role, 0]);
        expect(await as("owner", sql`delete from ${sql.identifier(table)}`)).toBe("42501");
      }
      expect(await as("owner", sql`update web_traffic_daily set sessions = 1`)).toBe(0);
      expect(
        await as("owner", sql`insert into web_traffic_daily (date, sessions) values ('2027-01-01', 1)`),
      ).toBe("42501");
      expect((await site(tx, "manager"))!.days).toHaveLength(4);
    });
  });

  it("gives the agents the assistants' part apart, columns that add up, and both metrics", async () => {
    await inWorld(async (tx) => {
      await sync(tx, NOW, ...WEEK).result;
      const unknown = ga4Read({ "2027-01-15": 5 }, {}, { "2027-01-15": 6 });
      await sync(tx, NEXT, ...ga4Merge(WEEK, unknown)).result;
      const owner = await personOf(tx, "owner");
      const view = await runSqlReadonly(
        inside(tx),
        owner,
        "select day::text as day, source, sessions, whatsapp_clicks from reporting.v_web_traffic_daily where day >= '2027-01-14' or day = '2027-01-10' order by day, source",
      );
      expect(view.rows).toEqual([
        { day: "2027-01-10", source: "ai_assistants", sessions: 0, whatsapp_clicks: null },
        { day: "2027-01-10", source: "other", sessions: 20, whatsapp_clicks: null },
        { day: "2027-01-14", source: "ai_assistants", sessions: 4, whatsapp_clicks: 1 },
        { day: "2027-01-14", source: "other", sessions: 26, whatsapp_clicks: 2 },
        // The assistants' part came out larger than the whole, so it is not known.
        { day: "2027-01-15", source: null, sessions: 5, whatsapp_clicks: 0 },
      ]);
      const ask = async (metric: string) =>
        (
          await queryMetrics(
            inside(tx),
            owner,
            { metric, period: { from: "2027-01-01", to: "2027-01-31" } },
            NEXT,
          )
        ).value;
      expect(await ask("web_sessions")).toBe(20 + 26 + 30 + 5);
      expect(await ask("web_conversions")).toBe(2 + 3);
    });
  });
});

/** Two recorded reads as one: the rows of both, report by report. */
function ga4Merge(a: AdsResponse[], b: AdsResponse[]): AdsResponse[] {
  type Report = { rows?: unknown[]; rowCount?: number };
  const [one, two] = [a, b].map((r) => (JSON.parse(r[1]!.body) as { reports: Report[] }).reports);
  const reports = one!.map((report, i) => {
    const all = [...(report.rows ?? []), ...(two![i]!.rows ?? [])];
    return { ...report, ...(all.length > 0 && { rows: all, rowCount: all.length }) };
  });
  return [a[0]!, { status: 200, body: JSON.stringify({ reports }) }];
}
