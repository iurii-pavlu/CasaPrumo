import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope, systemScope, type RowScope } from "@/server/access/rows";
import { systemContext, type DbExecutor } from "@/server/audit";
import { MARGIN_RULES_KEY, recomputeOpenMargins } from "@/server/margin";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run } from "../installer/world";

// B-19b on a real PostgreSQL, as the app role with row-level security: the
// margin snapshot taken when Finish closes a paid order, kept from the
// manager, never undoing the payment, and the nightly recompute.

/** Rows of order_margins the scope sees. */
const visible = (tx: DbExecutor, scope: RowScope) =>
  tx.transaction(async (inner) => {
    await setRowScope(inner, scope);
    const { rows } = await inner.execute<{ n: string }>(sql`select count(*)::text as n from order_margins`);
    return Number(rows[0].n);
  });

const snapshotOf = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{
      reason: string;
      revenue_cents: string;
      margin_cents: string;
      breakdown: { marginCents: number; sources: Record<string, string> };
    }>(
      sql`select reason, revenue_cents, margin_cents, breakdown from order_margins where order_id = ${orderId}`,
    );
    return rows[0] ?? null;
  });

const journalOf = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ action: string }>(
      sql`select action from audit_events where entity_type = 'order_margin' and entity_id = ${orderId} order by id`,
    );
    return rows.map((r) => r.action);
  });

/** Pays order B in full before its job, the way the owner records an advance. */
const payInAdvance = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, () =>
    tx.execute(
      sql`insert into payments (order_id, method, amount_cents, status, paid_at) values (${orderId}, 'transfer', 45000, 'confirmed', now())`,
    ),
  );

const manager = (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente.margem@test.example', 'manager', 'active') returning id`,
    );
    return rows[0].id;
  });

describe("margin snapshot (B-19b)", () => {
  it("is taken when Finish closes a paid order, and only the owner and the server see it", () =>
    inWorld(async (tx, w) => {
      await payInAdvance(tx, w.orderB);
      await readyToFinish(tx, w.installerB, w.jobB);
      const done = await run(tx, w.installerB, w.jobB, { type: "finish" });
      expect(done.job.status).toBe("paid");

      const snapshot = await snapshotOf(tx, w.orderB);
      expect(snapshot?.reason).toBe("close");
      expect(Number(snapshot?.revenue_cents)).toBe(45_000);
      expect(Number(snapshot?.margin_cents)).toBe(snapshot?.breakdown.marginCents);
      expect(await journalOf(tx, w.orderB)).toEqual(["create"]);
      // An order still waiting for money has no snapshot.
      expect(await snapshotOf(tx, w.orderA)).toBeNull();

      const managerId = await manager(tx);
      const owner = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ id: string }>(
          sql`select id from users where role = 'owner' and status = 'active' limit 1`,
        );
        return rows[0].id;
      });
      expect(await visible(tx, rowScopeOf({ role: "owner", personId: owner }))).toBe(1);
      expect(await visible(tx, systemScope)).toBe(1);
      expect(await visible(tx, rowScopeOf({ role: "manager", personId: managerId }))).toBe(0);
      expect(await visible(tx, rowScopeOf({ role: "installer", personId: w.installerB }))).toBe(0);
      // The manager cannot write one either.
      const written = await tx
        .transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role: "manager", personId: managerId }));
          await inner.execute(sql`update order_margins set margin_cents = 0`);
          await inner.execute(
            sql`insert into order_margins (order_id, revenue_cents, margin_cents, margin_bp, revenue_source, breakdown, reason, paid_at, computed_at)
                values (${w.orderA}, 1, 1, 1, 'quote', '{}', 'close', now(), now())`,
          );
          return "written";
        })
        .catch((e: unknown) => (e as { cause?: { code?: string } }).cause?.code ?? "error");
      expect(written).toBe("42501");
      expect(Number((await snapshotOf(tx, w.orderB))?.margin_cents)).toBe(snapshot?.breakdown.marginCents);
    }));

  it("never undoes the payment when the database refuses the snapshot", () =>
    inWorld(async (tx, w) => {
      // A failing write inside the step (not only a setting that does not parse): the savepoint
      // must roll back to the payment, which stays, with its journal, and no margin row or entry.
      await asOwner(tx, async () => {
        await tx.execute(
          sql`create function pg_temp.refuse_margin() returns trigger language plpgsql as $$ begin raise exception 'refused for the test'; end $$`,
        );
        await tx.execute(
          sql`create trigger refuse_margin before insert on order_margins for each row execute function pg_temp.refuse_margin()`,
        );
      });
      await payInAdvance(tx, w.orderB);
      await readyToFinish(tx, w.installerB, w.jobB);
      const done = await run(tx, w.installerB, w.jobB, { type: "finish" });
      expect(done.job.status).toBe("paid");
      expect(await orderStatusOf(tx, w.orderB)).toBe("paid");
      expect(await snapshotOf(tx, w.orderB)).toBeNull();
      expect(await journalOf(tx, w.orderB)).toEqual([]);
      const orderJournal = await asOwner(tx, async () => {
        const { rows } = await tx.execute<{ action: string }>(
          sql`select action from audit_events where entity_type = 'order' and entity_id = ${w.orderB} order by seq`,
        );
        return rows.map((r) => r.action);
      });
      expect(orderJournal).toContain("update");
    }));

  it("never undoes the payment when the margin cannot be computed; the nightly run fills it in", () =>
    inWorld(async (tx, w) => {
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from) values (${MARGIN_RULES_KEY}, '{"taxBp": "x"}', 900, '2020-01-01')`,
        ),
      );
      await payInAdvance(tx, w.orderB);
      await readyToFinish(tx, w.installerB, w.jobB);
      const done = await run(tx, w.installerB, w.jobB, { type: "finish" });
      expect(done.job.status).toBe("paid");
      expect(await snapshotOf(tx, w.orderB)).toBeNull();
      expect(await journalOf(tx, w.orderB)).toEqual([]);

      // While the setting is broken the recompute writes nothing and says so.
      const broken = await recomputeOpenMargins(tx, systemContext("job"));
      expect(broken.failed).toBe(broken.checked);
      expect(broken.checked).toBeGreaterThan(0);

      await asOwner(tx, () =>
        tx.execute(sql`delete from settings where key = ${MARGIN_RULES_KEY} and version = 900`),
      );
      const first = await recomputeOpenMargins(tx, systemContext("job"));
      expect(first.failed).toBe(0);
      expect(first.created).toBeGreaterThan(0);
      expect((await snapshotOf(tx, w.orderB))?.reason).toBe("nightly");

      // Nothing changed: nothing is written again.
      const again = await recomputeOpenMargins(tx, systemContext("job"));
      expect(again.created + again.updated).toBe(0);
      expect(again.unchanged).toBe(first.created);

      // A pay model given to the installer later (from before the order) changes the margin.
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into pay_models (user_id, type, params, effective_from) values (${w.installerB}, 'pct_of_job', '{"share_bp": 1000}', '2020-01-01')`,
        ),
      );
      const before = await snapshotOf(tx, w.orderB);
      const third = await recomputeOpenMargins(tx, systemContext("job"));
      expect(third.updated).toBeGreaterThanOrEqual(1);
      const after = await snapshotOf(tx, w.orderB);
      expect(Number(after?.margin_cents)).toBeGreaterThan(Number(before?.margin_cents));
      expect(await journalOf(tx, w.orderB)).toEqual(["create", "update"]);
    }));

  it("leaves orders paid before the open periods as they were snapshotted", () =>
    inWorld(async (tx) => {
      const first = await recomputeOpenMargins(tx, systemContext("job"));
      expect(first.created).toBeGreaterThan(0);
      const stored = () =>
        asOwner(tx, async () => {
          const { rows } = await tx.execute<{ s: string }>(
            sql`select string_agg(order_id::text || ':' || margin_cents || ':' || computed_at, ',' order by order_id) as s from order_margins`,
          );
          return rows[0].s;
        });
      const before = await stored();
      // Every installer's pay changes from before the orders: an open period would be rewritten.
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into pay_models (user_id, type, params, effective_from) select id, 'pct_of_job', '{"share_bp": 1000}', '2020-01-01' from users where role = 'installer'`,
        ),
      );
      // Four months on, every seeded order is out of the open periods and already has its snapshot.
      const later = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
      const result = await recomputeOpenMargins(tx, systemContext("job"), later);
      expect(result).toEqual({ checked: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 });
      expect(await stored()).toBe(before);
    }));
});
