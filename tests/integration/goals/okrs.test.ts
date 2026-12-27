import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type DbExecutor } from "@/server/audit";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { CheckinError, recordCheckin } from "@/server/goals/checkins";
import { loadSprintObjectives } from "@/server/repositories/db/goals";
import { asOwner, inWorld } from "../installer/world";

// B-28 on a real PostgreSQL, as the app role: the seeded sprint's key results
// bound to a metric are counted from orders, reviews and partners, every score
// is computed from the values, and the owner's check-in records the value
// (typed, or counted for a bound KR), its score and confidence, the objective's
// score and one journal entry.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    )
  )[0]!.id;

const krBy = (tx: DbExecutor, binding: string | null) =>
  rows<{ id: string; objective_id: string; target_value: string; unit: string; label_ru: string }>(
    tx,
    binding === null
      ? sql`select id, objective_id, target_value, unit, label_ru from key_results where metric_binding is null and unit = 'count' order by position limit 1`
      : sql`select id, objective_id, target_value, unit, label_ru from key_results where metric_binding = ${binding} limit 1`,
  ).then((r) => r[0]!);

const sprintStart = (tx: DbExecutor) =>
  rows<{ starts_on: string }>(tx, sql`select starts_on::text from sprints order by starts_on limit 1`).then(
    (r) => `${r[0]!.starts_on}T00:00:00-03:00`,
  );

async function asOwnerScope(tx: DbExecutor) {
  const owner = await ownerOf(tx);
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
  return owner;
}

const check = (tx: DbExecutor, actorId: string, input: Parameters<typeof recordCheckin>[3]) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, (inner, audit) =>
    recordCheckin(inner, audit, actorId, input),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (error) {
    if (error instanceof CheckinError) return error.code;
    throw error;
  }
};

describe("OKRs on real data (B-28)", () => {
  it("counts bound key results from orders, reviews and partners, and scores them", async () => {
    await inWorld(async (tx) => {
      await asOwnerScope(tx);
      const from = await sprintStart(tx);
      const [paid] = await rows<{ n: number; avg: string | null }>(
        tx,
        sql`select count(*)::int as n, round(avg(final_amount_cents)) as avg from orders
            where status = 'paid' and deleted_at is null and paid_at >= ${from}::timestamptz and paid_at <= now()`,
      );
      const [fiveStars] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from reviews where rating = 5 and deleted_at is null and received_at >= ${from}::timestamptz`,
      );
      const [partners] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from partners where status = 'active' and deleted_at is null`,
      );

      const krs = (await loadSprintObjectives(tx)).flatMap((o) => o.keyResults);
      const of = async (binding: string) => {
        const id = (await krBy(tx, binding)).id;
        return krs.find((kr) => kr.id === id)!;
      };
      expect(await of("paid_orders")).toMatchObject({ current: paid!.n, bound: true });
      expect((await of("average_ticket")).current).toBe(Number(paid!.avg ?? 0));
      expect(await of("five_star_reviews")).toMatchObject({ current: fiveStars!.n, bound: true });
      expect((await of("active_partners")).current).toBe(partners!.n);
      // The OMTM KR: agreed quotes per lead from the funnel events of the sprint (B-34), in percent.
      const [funnel] = await rows<{ leads: number; agreed: number }>(
        tx,
        sql`select count(*) filter (where stage = 'lead_qualified')::int as leads,
                   count(*) filter (where stage = 'quote_accepted')::int as agreed
            from metric_events where ts >= ${from}::timestamptz and ts < now()`,
      );
      expect(funnel!.leads).toBeGreaterThan(0);
      expect((await of("lead_to_agreed_quote")).current).toBe(
        Math.round((funnel!.agreed * 10_000) / funnel!.leads) / 100,
      );
      // A dialog that never becomes a lead (the Instagram bot) does not lower it; one more lead does.
      const omtm = async () => {
        const id = (await krBy(tx, "lead_to_agreed_quote")).id;
        return (await loadSprintObjectives(tx)).flatMap((o) => o.keyResults).find((kr) => kr.id === id)!
          .current;
      };
      const before = await omtm();
      const step = (stage: "dialog_started" | "lead_qualified") =>
        asOwner(tx, () =>
          tx.execute(
            sql`insert into metric_events (ts, stage, source) values (now() - interval '1 minute', ${stage}::funnel_stage, 'bot')`,
          ),
        );
      await step("dialog_started");
      expect(await omtm()).toBe(before);
      await step("lead_qualified");
      expect(await omtm()).toBe(Math.round((funnel!.agreed * 10_000) / (funnel!.leads + 1)) / 100);
      const manualId = (await krBy(tx, null)).id;
      expect(krs.find((kr) => kr.id === manualId)!.bound).toBeUndefined();

      // One more paid order and one more 5★ review move the KRs at once.
      await asOwner(tx, async () => {
        await tx.execute(
          sql`insert into orders (client_id, city_id, title, status, final_amount_cents, paid_at)
              select c.id, c.city_id, 'Varão (teste OKR)', 'paid', 50000, now() - interval '1 minute'
              from clients c where c.city_id is not null order by c.name limit 1`,
        );
        await tx.execute(
          sql`insert into reviews (platform, rating, received_at) values ('google', 5, now())`,
        );
      });
      const after = (await loadSprintObjectives(tx)).flatMap((o) => o.keyResults);
      expect(
        after.find((kr) => kr.id === krs.find((k) => k.label.ru === "Оплаченные заказы")!.id)!.current,
      ).toBe(paid!.n + 1);
      const reviewsKr = await krBy(tx, "five_star_reviews");
      expect(after.find((kr) => kr.id === reviewsKr.id)!.current).toBe(fiveStars!.n + 1);

      // The objective's score is the average of its KRs' capped shares.
      const objectives = await loadSprintObjectives(tx);
      for (const o of objectives) {
        const shares = o.keyResults.map((kr) =>
          kr.unit === "boolean"
            ? kr.target <= 0 || kr.current >= 1
              ? 1
              : 0
            : kr.target <= 0
              ? 1
              : Math.min(1, kr.current / kr.target),
        );
        const average = shares.reduce((s, x) => s + x, 0) / shares.length;
        expect(Math.abs(o.score - average)).toBeLessThan(0.0001 + 1 / 10_000);
      }
    });
  });

  it("records the owner's check-in: value, score, confidence, the objective's score, one journal entry", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const manual = await krBy(tx, null);
      const target = Number(manual.target_value);
      const value = Math.max(1, Math.floor(target / 2));

      const recorded = await check(tx, owner, {
        krId: manual.id,
        value,
        confidence: 7,
        comment: "  Duas lojas novas  ",
      });
      expect(recorded).toMatchObject({ krId: manual.id, value, bound: false });
      expect(recorded.scoreBp).toBe(Math.min(10_000, Math.round((value * 10_000) / target)));
      const [kr] = await rows<{ current_value: string; score_bp: number; confidence: number }>(
        tx,
        sql`select current_value, score_bp, confidence from key_results where id = ${manual.id}`,
      );
      expect(kr).toMatchObject({ score_bp: recorded.scoreBp, confidence: 7 });
      expect(Number(kr!.current_value)).toBe(value);
      const [stored] = await rows<{ value: string; comment: string; created_by: string }>(
        tx,
        sql`select value, comment, created_by from checkins where id = ${recorded.checkinId}`,
      );
      expect(stored).toMatchObject({ comment: "Duas lojas novas", created_by: owner });
      const [objective] = await rows<{ score_bp: number }>(
        tx,
        sql`select score_bp from objectives where id = ${manual.objective_id}`,
      );
      expect(objective!.score_bp).toBe(recorded.objectiveScoreBp);
      // The screen shows the same score.
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      const shown = (await loadSprintObjectives(tx)).find((o) => o.id === manual.objective_id)!;
      expect(Math.round(shown.score * 10_000)).toBe(recorded.objectiveScoreBp);

      const [entry] = await rows<{ section: string; action: string; summary_ru: string }>(
        tx,
        sql`select section, action, summary_ru from audit_events where entity_type = 'key_result' and entity_id = ${manual.id} order by seq desc limit 1`,
      );
      expect(entry).toMatchObject({ section: "goals", action: "update" });
      expect(entry!.summary_ru).toMatch(
        /^Чек-ин KR «.+»: \d+ → \d+ из \d+, оценка \d,\d\d, уверенность 7\/10$/,
      );

      // A bound KR keeps the counted value whatever was typed.
      const bound = await krBy(tx, "paid_orders");
      await setRowScope(tx, rowScopeOf({ role: "owner", personId: owner }));
      const counted = (await loadSprintObjectives(tx))
        .flatMap((o) => o.keyResults)
        .find((k) => k.id === bound.id)!;
      const boundCheck = await check(tx, owner, { krId: bound.id, value: 999, confidence: 5, comment: "" });
      expect(boundCheck).toMatchObject({ value: counted.current, bound: true });

      // Refused, nothing written: another role, a confidence out of range, a value that is not whole.
      expect(
        await code(
          withAudit(
            tx,
            { actorType: "user", actorId: w.installerA, actorRole: "installer", channel: "web" },
            (i, a) =>
              recordCheckin(i, a, w.installerA, { krId: manual.id, value: 1, confidence: 5, comment: "" }),
          ),
        ),
      ).toBe("FORBIDDEN");
      expect(await code(check(tx, owner, { krId: manual.id, value: 1, confidence: 11, comment: "" }))).toBe(
        "INVALID",
      );
      expect(await code(check(tx, owner, { krId: manual.id, value: 1.5, confidence: 5, comment: "" }))).toBe(
        "INVALID",
      );
      expect(await code(check(tx, owner, { krId: manual.id, value: null, confidence: 5, comment: "" }))).toBe(
        "INVALID",
      );
      expect(
        await code(
          check(tx, owner, {
            krId: "00000000-0000-4000-8000-000000000000",
            value: 1,
            confidence: 5,
            comment: "",
          }),
        ),
      ).toBe("NOT_FOUND");
      const boolKr = await rows<{ id: string }>(
        tx,
        sql`select id from key_results where unit = 'boolean' limit 1`,
      );
      if (boolKr[0])
        expect(
          await code(check(tx, owner, { krId: boolKr[0].id, value: 2, confidence: 5, comment: "" })),
        ).toBe("INVALID");
    });
  });
});
