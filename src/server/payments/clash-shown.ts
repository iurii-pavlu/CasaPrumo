/**
 * «Это мой возврат» as the owner saw it (S1e-2h): `matchClash` (S1d-5, S1d-6) works the rest out
 * again under its locks; the screen also sends the rest it showed, and a rest booked as anything
 * else is `STALE`. Throwing inside the caller's `withAudit` rolls the whole match back, so the owner
 * never confirms one amount and books another.
 */
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { matchClash, RefundError, type MatchClashRequest, type MatchedClash } from "./refunds";

export async function matchClashAsShown(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  request: MatchClashRequest,
  /** The rest the screen showed as other money, or 0 when it showed none. */
  expectedRestCents: number,
): Promise<MatchedClash> {
  const done = await matchClash(tx, audit, actorId, request);
  if ((done.rest?.amountCents ?? 0) !== expectedRestCents)
    throw new RefundError("STALE", `The rest booked is not the ${expectedRestCents} cents shown`);
  return done;
}
