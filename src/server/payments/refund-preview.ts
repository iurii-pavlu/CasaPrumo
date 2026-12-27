/**
 * S1e-2b: what a refund that lowers or closes an order does to the order's shares, shown to the
 * owner before they confirm (docs/plans/s1-refunds.md § "The order's action after a refund").
 *
 * It is the server's own calculation, not a second formula: `recordRefund` runs in a savepoint
 * with a journal that keeps nothing and a Pix provider that never calls the bank, the shares are
 * read before and after, and the savepoint is always rolled back. Nothing is written, nothing is
 * journalled and no QR is touched; the owner's real save runs `recordRefund` again under its locks.
 */
import { sql } from "drizzle-orm";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { assertOwner, LedgerError } from "@/server/finance/ledger";
import { recordRefund, RefundError, type RefundRequest } from "./refunds";
import type { PixCharge, PixProvider } from "./types";

export interface SharePreview {
  kind: "installer" | "partner";
  /** The installer's user id or the partner's id. */
  shareOf: string;
  name: string;
  /** The share as it stands now: the installer's accruals, the partner's live commission rows. */
  beforeCents: number;
  /** The same after the refund. */
  afterCents: number;
  /** What of it is already paid out (and so stays paid). */
  paidCents: number;
  /** The open overpayment on the share after the refund (what the owner decides on). */
  overpaidCents: number;
}

class PreviewDone extends Error {
  constructor(readonly shares: SharePreview[]) {
    super("preview rolled back");
  }
}

/** A provider for the preview: a QR it is asked to withdraw reads as withdrawn; nothing goes out. */
function previewProvider(): PixProvider {
  const refuse = () => Promise.reject(new Error("The preview never calls the bank"));
  return {
    name: "mock",
    createCharge: refuse,
    getCharge: refuse,
    cancelCharge: async (txid: string): Promise<PixCharge> => ({
      provider: "mock",
      txid,
      state: "cancelled",
      amountCents: 0,
      qrPayload: "",
      createdAt: new Date(0),
      expiresAt: new Date(0),
      revision: 0,
    }),
    getReceivedPix: refuse,
    listReceivedPix: refuse,
    parseWebhook: () => {
      throw new Error("The preview never reads a webhook");
    },
  };
}

const silent: AuditRecorder = { record() {} };

async function sharesOf(tx: DbExecutor, orderId: string) {
  const { rows } = await tx.execute<{
    kind: "installer" | "partner";
    share_of: string;
    name: string | null;
    total: string;
    paid: string;
    overpaid: string;
  }>(sql`
    select 'installer' as kind, a.user_id as share_of, u.name,
           sum(a.amount_cents)::text as total,
           coalesce(sum(a.amount_cents) filter (where p.status <> 'due'), 0)::text as paid,
           (select coalesce(sum(o.amount_cents), 0) from overpayments o
             where o.order_id = ${orderId} and o.kind = 'installer' and o.user_id = a.user_id
               and o.status = 'open')::text as overpaid
      from payout_accruals a join payouts p on p.id = a.payout_id join users u on u.id = a.user_id
     where a.order_id = ${orderId}
     group by a.user_id, u.name
    union all
    select 'partner', c.partner_id, pa.name,
           coalesce(sum(c.amount_cents) filter (where c.status <> 'cancelled'), 0)::text,
           coalesce(sum(c.amount_cents) filter (where c.status = 'paid'), 0)::text,
           (select coalesce(sum(o.amount_cents), 0) from overpayments o
             where o.order_id = ${orderId} and o.kind = 'partner' and o.partner_id = c.partner_id
               and o.status = 'open')::text
      from partner_commissions c join partners pa on pa.id = c.partner_id
     where c.order_id = ${orderId}
     group by c.partner_id, pa.name`);
  return rows;
}

/**
 * The shares of the payment's order before and after `request` (a `reduce_amount` or a
 * `close_order`), or [] when the payment has no order or the order has no shares. The refusals are
 * `recordRefund`'s own (`RefundError`), so the screen shows them before the save too.
 */
export async function previewRefund(
  tx: DbExecutor,
  actorId: string,
  request: RefundRequest,
  now: Date = new Date(),
): Promise<SharePreview[]> {
  try {
    await tx.transaction(async (sp) => {
      // The owner's alone, as the save: installers' pay and partners' commission are read here.
      try {
        await assertOwner(sp, actorId);
      } catch (error) {
        if (error instanceof LedgerError) throw new RefundError("FORBIDDEN", error.message);
        throw error;
      }
      await setRowScope(sp, systemScope);
      const [payment] = (
        await sp.execute<{ order_id: string | null }>(
          sql`select order_id from payments where id = ${request.paymentId}::uuid`,
        )
      ).rows;
      const orderId = payment?.order_id ?? null;
      const before = orderId ? await sharesOf(sp, orderId) : [];
      await recordRefund(sp, silent, previewProvider(), actorId, request, now);
      const after = orderId ? await sharesOf(sp, orderId) : [];
      const keys = new Map<string, SharePreview>();
      for (const row of [...before, ...after]) {
        const key = `${row.kind}:${row.share_of}`;
        if (!keys.has(key))
          keys.set(key, {
            kind: row.kind,
            shareOf: row.share_of,
            name: row.name ?? "",
            beforeCents: 0,
            afterCents: 0,
            paidCents: 0,
            overpaidCents: 0,
          });
      }
      for (const row of before) keys.get(`${row.kind}:${row.share_of}`)!.beforeCents = Number(row.total);
      for (const row of after) {
        const share = keys.get(`${row.kind}:${row.share_of}`)!;
        share.afterCents = Number(row.total);
        share.paidCents = Number(row.paid);
        share.overpaidCents = Number(row.overpaid);
      }
      // Always rolled back: the preview keeps nothing.
      throw new PreviewDone(
        [...keys.values()].sort((a, b) =>
          a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "installer" ? -1 : 1,
        ),
      );
    });
  } catch (error) {
    if (error instanceof PreviewDone) return error.shares;
    throw error;
  }
  throw new Error("unreachable: the preview always rolls back");
}
