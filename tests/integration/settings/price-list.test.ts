import { and, eq, isNull, ne, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { PriceChange, PriceValues } from "@/features/settings/price-list-logic";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import { assertDraftCurrent, QuoteError, saveQuoteDraft } from "@/server/quotes";
import { loadPriceList } from "@/server/repositories/db/pricing";
import { PriceListError, savePriceList } from "@/server/settings/price-list";
import { databaseUrl } from "../db/helpers";

// B-48b on a real PostgreSQL: the owner's price list changes are written to `services` and
// journalled; a sent quote keeps its stored prices, a draft priced before is refused until saved
// again, and a change made meanwhile by someone else is not overwritten.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function seeded(fn: (tx: DbExecutor) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      await fn(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** An active person of the role, or (for "manager") any active person who is not the owner. */
async function personOf(tx: DbExecutor, role: "owner" | "manager") {
  const [row] = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(
      and(
        role === "owner" ? eq(schema.users.role, "owner") : ne(schema.users.role, "owner"),
        eq(schema.users.status, "active"),
      ),
    )
    .limit(1);
  return row!.id;
}

const save = (tx: DbExecutor, actorId: string, role: "owner" | "manager", changes: PriceChange[]) =>
  withAudit(
    tx,
    auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
      actorType: "user",
      actorId,
      actorRole: role,
    }),
    (inner, audit) => savePriceList(inner, audit, actorId, changes),
  );

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof PriceListError || error instanceof QuoteError) return error.code;
    throw error;
  }
}

async function valuesOf(tx: DbExecutor, code: string): Promise<PriceValues & { id: string }> {
  const [row] = await tx.select().from(schema.services).where(eq(schema.services.code, code));
  return {
    id: row!.id,
    basePriceCents: row!.basePriceCents,
    b2bPriceCents: row!.b2bPriceCents,
    consumablesCents: row!.consumablesEstCents,
    active: row!.active,
  };
}

const plain = (v: PriceValues): PriceValues => ({
  basePriceCents: v.basePriceCents,
  b2bPriceCents: v.b2bPriceCents,
  consumablesCents: v.consumablesCents,
  active: v.active,
});

describe("price list", () => {
  it("writes the owner's changes, journalled, and the quote's price list reads them", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const tv = await valuesOf(tx, "tv-hidden-cable");
      const to = { ...plain(tv), basePriceCents: 40_000, consumablesCents: 1_800 };
      const written = await save(tx, owner, "owner", [{ code: "tv-hidden-cable", from: plain(tv), to }]);
      expect(written).toHaveLength(1);
      expect(plain(await valuesOf(tx, "tv-hidden-cable"))).toEqual(to);
      const list = await loadPriceList(tx, new Date(), { costs: true });
      expect(list.services.find((s) => s.id === "tv-hidden-cable")).toMatchObject({
        basePriceCents: 40_000,
        consumablesCents: 1_800,
      });
      // Every reader sees the new price at once; only the owner sees the consumables estimate.
      const others = await loadPriceList(tx, new Date(), { costs: false });
      expect(others.services.find((s) => s.id === "tv-hidden-cable")).toMatchObject({
        basePriceCents: 40_000,
        b2bPriceCents: tv.b2bPriceCents,
        consumablesCents: 0,
      });
      const [entry] = await tx
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.entityId, tv.id), eq(schema.auditEvents.actorId, owner)));
      expect(entry).toMatchObject({ section: "settings", action: "update", entityType: "service" });
      expect(entry.summaryRu).toBe(
        "Прайс, «Монтаж ТВ со скрытой укладкой кабеля»: цена R$ 380,00 → R$ 400,00; расходники R$ 15,00 → R$ 18,00",
      );
    }));

  it("leaves a sent quote's lines as they were and stops a draft priced before", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      // Two fresh drafts for new leads, priced now at the base step; the first is then sent.
      const leads = await tx
        .select({ id: schema.orders.id })
        .from(schema.orders)
        .innerJoin(schema.clients, eq(schema.clients.id, schema.orders.clientId))
        .where(and(eq(schema.orders.status, "new_lead"), isNull(schema.clients.partnerId)))
        .limit(2);
      expect(leads).toHaveLength(2);
      const tv = await valuesOf(tx, "tv-hidden-cable");
      const draftFor = (orderId: string) =>
        withAudit(
          tx,
          auditContextFromRequest(new Headers(), { actorType: "user", actorId: owner, actorRole: "owner" }),
          (inner, audit) =>
            saveQuoteDraft(inner, audit, owner, {
              orderId,
              priceStep: "base",
              items: [{ serviceId: tv.id, qty: 1 }],
              modifiers: { highCeiling: false, porcelainPoints: 0, urgent: false },
            }),
        );
      const sentQuote = await draftFor(leads[0]!.id);
      await tx
        .update(schema.quotes)
        .set({ sentAt: new Date(), validUntil: new Date(Date.now() + 7 * 86_400_000) })
        .where(eq(schema.quotes.id, sentQuote.quoteId));
      const [sent] = await tx
        .select({ item: schema.quoteItems })
        .from(schema.quoteItems)
        .where(eq(schema.quoteItems.quoteId, sentQuote.quoteId));
      const { quoteId } = await draftFor(leads[1]!.id);
      const draft = { quoteId, code: "tv-hidden-cable" };
      await assertDraftCurrent(tx, draft.quoteId);

      const service = await valuesOf(tx, draft.code);
      await save(tx, owner, "owner", [
        {
          code: draft.code,
          from: plain(service),
          to: { ...plain(service), basePriceCents: service.basePriceCents + 1_000 },
        },
      ]);
      const [sentAfter] = await tx
        .select()
        .from(schema.quoteItems)
        .where(eq(schema.quoteItems.id, sent.item.id));
      expect(sentAfter.unitPriceCents).toBe(sent!.item.unitPriceCents);
      expect(await codeOf(assertDraftCurrent(tx, draft.quoteId))).toBe("QUOTE_OUTDATED");

      const changed = await valuesOf(tx, draft.code);
      await save(tx, owner, "owner", [
        { code: draft.code, from: plain(changed), to: { ...plain(changed), active: false } },
      ]);
      expect(
        (await loadPriceList(tx, new Date(), { costs: true })).services.find((s) => s.id === draft.code)
          ?.inactive,
      ).toBe(true);
    }));

  it("refuses a manager, a stale form, taking the last service off sale and nothing changed", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      const manager = await personOf(tx, "manager");
      const tv = plain(await valuesOf(tx, "tv-hidden-cable"));
      const change = { code: "tv-hidden-cable", from: tv, to: { ...tv, b2bPriceCents: 33_000 } };
      expect(await codeOf(save(tx, manager, "manager", [change]))).toBe("FORBIDDEN");
      expect(
        await codeOf(save(tx, owner, "owner", [{ ...change, from: { ...tv, basePriceCents: 1 } }])),
      ).toBe("STALE");
      expect(await codeOf(save(tx, owner, "owner", [{ ...change, to: tv }]))).toBe("UNCHANGED");
      expect(await codeOf(save(tx, owner, "owner", [{ ...change, code: "nao-existe" }]))).toBe("INVALID");

      const singles = await tx
        .select({ code: schema.services.code })
        .from(schema.services)
        .where(
          and(
            eq(schema.services.combo, false),
            eq(schema.services.active, true),
            isNull(schema.services.deletedAt),
          ),
        );
      const offAll: PriceChange[] = [];
      for (const { code } of singles) {
        const v = plain(await valuesOf(tx, code));
        offAll.push({ code, from: v, to: { ...v, active: false } });
      }
      expect(await codeOf(save(tx, owner, "owner", offAll))).toBe("LAST_SERVICE");
      // Every refusal wrote nothing.
      expect(plain(await valuesOf(tx, "tv-hidden-cable"))).toEqual(tv);
      const active = await tx
        .select({ code: schema.services.code })
        .from(schema.services)
        .where(and(eq(schema.services.combo, false), eq(schema.services.active, true)));
      expect(active.length).toBe(singles.length);
    }));

  it("fixes a service stored with a price of R$ 0", () =>
    seeded(async (tx) => {
      const owner = await personOf(tx, "owner");
      await tx
        .update(schema.services)
        .set({ basePriceCents: 0 })
        .where(eq(schema.services.code, "roller-blind"));
      const broken = plain(await valuesOf(tx, "roller-blind"));
      expect(broken.basePriceCents).toBe(0);
      const written = await save(tx, owner, "owner", [
        { code: "roller-blind", from: broken, to: { ...broken, basePriceCents: 15_000 } },
      ]);
      expect(written).toHaveLength(1);
      expect((await valuesOf(tx, "roller-blind")).basePriceCents).toBe(15_000);
      // A new price of R$ 0 is still refused.
      const fixedNow = plain(await valuesOf(tx, "roller-blind"));
      expect(
        await codeOf(
          save(tx, owner, "owner", [
            { code: "roller-blind", from: fixedNow, to: { ...fixedNow, basePriceCents: 0 } },
          ]),
        ),
      ).toBe("INVALID");
    }));
});
