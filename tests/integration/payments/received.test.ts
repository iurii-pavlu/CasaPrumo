import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type DbExecutor } from "@/server/audit";
import { setRowScope, systemScope } from "@/server/access/rows";
import { moveOrder, MoveError } from "@/server/orders/moves";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { recordManualPayment } from "@/server/payments/manual";
import { receivedByOrder, receivedOf } from "@/server/payments/received";
import { runSqlReadonly } from "@/server/reporting/run-sql";
import { loadOrdersData } from "@/server/repositories/db/orders";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, orderStatusOf, readyToFinish, run } from "../installer/world";

// S1 on a real PostgreSQL, as the app role with row-level security: an order's received
// money is its confirmed payments less their refunds, and every reader counts it. The
// refunds here are written straight to the table, as the refund service of S1b will: the
// order card's figure, the Pix QR that Finish issues, the move to lost after a full refund
// of an advance, and the agents' order view.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' order by email limit 1`,
    )
  )[0]!.id;

const bank = () => new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
const ctxOf = (actorId: string) =>
  ({ actorType: "user", actorId, actorRole: "owner", channel: "web" }) as const;

const advance = (tx: DbExecutor, owner: string, orderId: string, amount: string, expectedDueCents: number) =>
  withAudit(tx, ctxOf(owner), (inner, audit) =>
    recordManualPayment(inner, audit, bank(), owner, {
      orderId,
      draft: { method: "cash", amount, date: localDate(new Date()), note: "" },
      expectedDueCents,
    }),
  );

/** Money the owner gave back from a payment, as S1b's service writes it (the order waits for it again). */
const refund = (tx: DbExecutor, owner: string, paymentId: string, orderId: string, cents: number) =>
  tx.transaction(async (sp) => {
    await setRowScope(sp, systemScope);
    const { rows: inserted } = await sp.execute<{ id: string }>(
      sql`insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method,
                                       order_action, decided_by, decided_at, reason, recorded_by)
          values (${paymentId}, ${orderId}, ${cents}, now(), 'owner', 'cash',
                  'await_payment', ${owner}, now(), 'Cliente pediu de volta', ${owner})
          returning id`,
    );
    return inserted[0]!.id;
  });

/** The owner's cancel of a refund typed by mistake: it counts for nothing any more. */
const cancelRefundRow = (tx: DbExecutor, owner: string, refundId: string) =>
  tx.transaction(async (sp) => {
    await setRowScope(sp, systemScope);
    await sp.execute(
      sql`update payment_refunds set reversed_at = now(), reversed_by = ${owner},
                 reversal_reason = 'Devolução digitada duas vezes' where id = ${refundId}`,
    );
  });

describe("received money (S1)", () => {
  it("a refunded part of an advance is due again: on the order card, in the agents' view and in the Pix QR", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const paid = await advance(tx, owner, w.orderA, "100,00", 45_000);
      await refund(tx, owner, paid.paymentId, w.orderA, 3_000);
      // A second refund typed by mistake and cancelled counts for nothing.
      await cancelRefundRow(tx, owner, await refund(tx, owner, paid.paymentId, w.orderA, 2_000));

      expect(await asOwner(tx, () => receivedOf(tx, w.orderA))).toMatchObject({
        confirmedCents: 10_000,
        refundedCents: 3_000,
        receivedCents: 7_000,
      });
      expect((await asOwner(tx, () => receivedByOrder(tx, [w.orderA]))).get(w.orderA)).toBe(7_000);
      const board = await asOwner(tx, () => loadOrdersData(tx, { payments: true }));
      expect(board.payments[paid.orderNumber]).toMatchObject({ confirmedCents: 7_000, dueCents: 38_000 });

      const view = await runSqlReadonly(
        {
          transaction: async (fn) => {
            let out: Awaited<ReturnType<typeof fn>> | undefined;
            try {
              await tx.transaction(async (sp) => {
                out = await fn(sp);
                throw new Error("rollback");
              });
            } catch (error) {
              if ((error as Error).message !== "rollback") throw error;
            }
            return out!;
          },
        },
        owner,
        `select confirmed_cents from reporting.v_orders where order_id = '${w.orderA}'`,
      );
      expect(view.rows).toEqual([{ confirmed_cents: "7000" }]);

      // Finish bills what the order still lacks: R$ 380,00.
      await readyToFinish(tx, w.installerA, w.jobA);
      await run(tx, w.installerA, w.jobA, { type: "finish" }, undefined, bank());
      expect(await orderStatusOf(tx, w.orderA)).toBe("partially_paid");
      const [qr] = await rows<{ amount_cents: string }>(
        tx,
        sql`select amount_cents from pix_charges where order_id = ${w.orderA} and status = 'active'`,
      );
      expect(Number(qr!.amount_cents)).toBe(38_000);
    });
  });

  it("an advance refunded in full no longer keeps the order from being closed as lost", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const paid = await advance(tx, owner, w.orderA, "100,00", 45_000);
      const label = paid.orderNumber;
      const lose = () =>
        withAudit(tx, ctxOf(owner), (inner, audit) =>
          moveOrder(inner, audit, bank(), owner, {
            orderNumber: label,
            draft: { from: "job_scheduled", to: "lost", refusalReason: "postponed" },
          }),
        );
      await expect(lose()).rejects.toSatisfy((e) => e instanceof MoveError && e.code === "HAS_PAYMENTS");

      await refund(tx, owner, paid.paymentId, w.orderA, 10_000);
      await lose();
      expect(await orderStatusOf(tx, w.orderA)).toBe("lost");
    });
  });
});
