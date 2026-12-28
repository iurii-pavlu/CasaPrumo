/**
 * The daily cap of a chat model (H-02, docs/BACKEND.md §16.1). A call's highest price is added to the
 * day before it is sent, and the real price takes its place after. A crash in between leaves the higher
 * sum, so a restart cannot spend it again.
 */
import { and, eq, sql } from "drizzle-orm";
import { aiConnections, aiUsageDaily } from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { saoPauloDay } from "@/server/audit/daily-file";
import type { DbExecutor } from "@/server/audit/types";
import type { ChatUsage } from "./types";

const MICROS_PER_CENT = 10_000;

/** A transaction of the server's own. */
export const inSystem = <T>(db: DbExecutor, work: (tx: DbExecutor) => Promise<T>) =>
  db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return work(tx);
  });

export interface Reservation {
  /** The day's row: a call that ends after midnight is settled where it was reserved. */
  usageId: string;
  amount: number;
}

/** Null when the amount would pass the connection's cap of today: then nothing may be sent. */
export function reserveSpend(
  db: DbExecutor,
  call: { connectionId: string; model: string; userId: string | null; amount: number },
  now: Date,
): Promise<Reservation | null> {
  const { connectionId, model, userId, amount } = call;
  const date = saoPauloDay(now);
  return inSystem(db, async (tx) => {
    // The lock makes two calls at once count one after the other; people reading are not held up.
    const [connection] = await tx
      .select({ cap: aiConnections.dailyCapUsdCents })
      .from(aiConnections)
      .where(eq(aiConnections.id, connectionId))
      .for("no key update");
    if (!connection?.cap) return null;
    const [day] = await tx
      .select({ spent: sql<string>`coalesce(sum(${aiUsageDaily.costUsdMicros}), 0)` })
      .from(aiUsageDaily)
      .where(and(eq(aiUsageDaily.connectionId, connectionId), eq(aiUsageDaily.date, date)));
    if (Number(day!.spent) + amount > connection.cap * MICROS_PER_CENT) return null;
    const [row] = await tx
      .insert(aiUsageDaily)
      .values({ date, connectionId, userId, model, costUsdMicros: amount })
      .onConflictDoUpdate({
        target: [aiUsageDaily.date, aiUsageDaily.connectionId, aiUsageDaily.userId, aiUsageDaily.model],
        set: { costUsdMicros: sql`${aiUsageDaily.costUsdMicros} + ${amount}` },
      })
      .returning({ id: aiUsageDaily.id });
    return { usageId: row!.id, amount };
  });
}

/** Puts the real price in place of the reserved one and counts the call. `tx` is the server's own. */
export async function settleSpend(
  tx: DbExecutor,
  { usageId, amount }: Reservation,
  /** `cost` null: the call may have been billed and nobody can tell how much; the reserved sum stays. */
  real: { cost: number | null; usage?: ChatUsage; question: boolean },
): Promise<void> {
  const tokensIn = (real.usage?.inputTokens ?? 0) + (real.usage?.cachedInputTokens ?? 0);
  await tx
    .update(aiUsageDaily)
    .set({
      costUsdMicros: sql`${aiUsageDaily.costUsdMicros} + ${(real.cost ?? amount) - amount}`,
      calls: sql`${aiUsageDaily.calls} + 1`,
      questions: sql`${aiUsageDaily.questions} + ${real.question ? 1 : 0}`,
      tokensIn: sql`${aiUsageDaily.tokensIn} + ${tokensIn}`,
      tokensOut: sql`${aiUsageDaily.tokensOut} + ${real.usage?.outputTokens ?? 0}`,
    })
    .where(eq(aiUsageDaily.id, usageId));
}
