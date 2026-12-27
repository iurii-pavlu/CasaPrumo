/**
 * KR check-ins (B-28, PLANNER_DEV §5 Goals "weekly check-ins with comment",
 * docs/03_screens.md S-01 check-in sheet): the owner records a key result's
 * value, confidence 1–10 and a comment.
 *
 * - A KR bound to a metric takes its value from the data at that moment
 *   (`boundMetricValues`), whatever the sheet sent: the check-in keeps the
 *   confidence and the comment next to the counted value.
 * - A KR with no binding takes the value typed, in its stored unit (a count,
 *   basis points for a percent, centavos for money, 0/1 for yes/no).
 *
 * A «позже» key result (B-51b) takes no check-in and counts in no score until
 * the owner switches it on.
 *
 * One transaction: the `checkins` row (history: the app role cannot change or
 * delete it, migration 0008), the KR's value, score and confidence, the
 * objective's score (the average of its KRs, each from its own value now) and
 * one journal entry. The active owner only.
 */
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/db/schema";
import { krScoreBp, objectiveScoreBp } from "@/features/goals/scoring";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import type { AuditRecorder, DbExecutor } from "@/server/audit/types";
import { boundMetricValues, isBoundMetric } from "./metric-values";

export type CheckinErrorCode = "FORBIDDEN" | "NOT_FOUND" | "INVALID";

/** The check-in cannot be recorded as asked; nothing was written. */
export class CheckinError extends Error {
  readonly code: CheckinErrorCode;
  // No parameter properties: plain Node (the worker) strips types but does not transform them.
  constructor(code: CheckinErrorCode, message: string) {
    super(message);
    this.name = "CheckinError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Above any count, percent or amount the business can reach (R$ 10 billion in centavos). */
export const MAX_KR_VALUE = 1_000_000_000_000;
export const MAX_COMMENT = 500;

export interface CheckinInput {
  krId: string;
  /** The value typed, in the KR's stored unit; ignored for a bound KR. */
  value: number | null;
  confidence: number;
  comment: string;
}

export interface RecordedCheckin {
  checkinId: string;
  krId: string;
  value: number;
  scoreBp: number;
  objectiveScoreBp: number | null;
  /** The value was counted from the data, not typed. */
  bound: boolean;
}

const label = (ru: string | null, pt: string | null) => (ru?.trim() ? ru : (pt ?? "")).trim();
const score = (bp: number) => (bp / 10_000).toFixed(2).replace(".", ",");

/** Records one check-in, inside the caller's `withAudit`. */
export async function recordCheckin(
  tx: DbExecutor,
  audit: AuditRecorder,
  actorId: string,
  input: CheckinInput,
  now: Date = new Date(),
): Promise<RecordedCheckin> {
  if (!UUID.test(actorId)) throw new CheckinError("FORBIDDEN", "Unknown person");
  const [actor] = await tx
    .select({ role: schema.users.role, status: schema.users.status })
    .from(schema.users)
    .where(eq(schema.users.id, actorId));
  if (!actor || actor.status !== "active" || actor.role !== "owner")
    throw new CheckinError("FORBIDDEN", "Only the active owner records check-ins");
  // The counted values read orders, reviews and events as the owner does on the screen.
  await setRowScope(tx, rowScopeOf({ role: "owner", personId: actorId }));

  if (!Number.isInteger(input.confidence) || input.confidence < 1 || input.confidence > 10)
    throw new CheckinError("INVALID", "Confidence is 1 to 10");
  const comment = input.comment.trim();
  if (comment.length > MAX_COMMENT) throw new CheckinError("INVALID", "The comment is too long");
  if (!UUID.test(input.krId)) throw new CheckinError("NOT_FOUND", "No such key result");

  // The objective first, then its key results: two check-ins of one objective run one after the other.
  const [found] = await tx
    .select({ objectiveId: schema.keyResults.objectiveId })
    .from(schema.keyResults)
    .where(and(eq(schema.keyResults.id, input.krId), isNull(schema.keyResults.deletedAt)));
  if (!found) throw new CheckinError("NOT_FOUND", "No such key result");
  const [objective] = await tx
    .select({
      id: schema.objectives.id,
      sprintId: schema.objectives.sprintId,
      scoreBp: schema.objectives.scoreBp,
    })
    .from(schema.objectives)
    .where(and(eq(schema.objectives.id, found.objectiveId), isNull(schema.objectives.deletedAt)))
    .for("update");
  if (!objective) throw new CheckinError("NOT_FOUND", "No such key result");
  const krs = await tx
    .select()
    .from(schema.keyResults)
    .where(and(eq(schema.keyResults.objectiveId, objective.id), isNull(schema.keyResults.deletedAt)))
    .for("update");
  const kr = krs.find((k) => k.id === input.krId);
  if (!kr) throw new CheckinError("NOT_FOUND", "No such key result");
  if (kr.isLater) throw new CheckinError("INVALID", "A «later» key result is switched on first");

  const [sprint] = await tx
    .select({ startsOn: schema.sprints.startsOn, endsOn: schema.sprints.endsOn })
    .from(schema.sprints)
    .where(eq(schema.sprints.id, objective.sprintId));
  const metrics = krs.some((k) => isBoundMetric(k.metricBinding))
    ? await boundMetricValues(tx, sprint!, now)
    : new Map<string, number>();
  const counted = (k: (typeof krs)[number]) =>
    isBoundMetric(k.metricBinding) ? (metrics.get(k.metricBinding) ?? k.currentValue) : null;

  const bound = isBoundMetric(kr.metricBinding);
  let value: number;
  if (bound) value = counted(kr)!;
  else {
    const typed = input.value;
    if (typed === null || !Number.isSafeInteger(typed) || typed < 0 || typed > MAX_KR_VALUE)
      throw new CheckinError("INVALID", "The value is not a whole number in range");
    if (kr.unit === "boolean" && typed !== 0 && typed !== 1)
      throw new CheckinError("INVALID", "A yes/no result is 0 or 1");
    value = typed;
  }

  const scoreBp = krScoreBp(kr.unit, value, kr.targetValue);
  const [checkin] = await tx
    .insert(schema.checkins)
    .values({
      krId: kr.id,
      value,
      scoreBp,
      confidence: input.confidence,
      comment: comment || null,
      createdBy: actorId,
      createdAt: now,
    })
    .returning({ id: schema.checkins.id });
  await tx
    .update(schema.keyResults)
    .set({ currentValue: value, scoreBp, confidence: input.confidence, updatedAt: now })
    .where(eq(schema.keyResults.id, kr.id));

  // The objective: every KR from its value now (the one just checked in from this check-in).
  const objectiveScore = objectiveScoreBp(
    krs
      .filter((k) => !k.isLater)
      .map((k) =>
        k.id === kr.id ? scoreBp : krScoreBp(k.unit, counted(k) ?? k.currentValue, k.targetValue),
      ),
  );
  await tx
    .update(schema.objectives)
    .set({ scoreBp: objectiveScore, updatedAt: now })
    .where(eq(schema.objectives.id, objective.id));

  audit.record({
    section: "goals",
    action: "update",
    entityType: "key_result",
    entityId: kr.id,
    summaryRu: `Чек-ин KR «${label(kr.labelRu, kr.labelPt)}»: ${kr.currentValue} → ${value} из ${kr.targetValue}${
      bound ? " (из данных)" : ""
    }, оценка ${score(scoreBp)}, уверенность ${input.confidence}/10`,
    diff: {
      before: {
        value: kr.currentValue,
        scoreBp: kr.scoreBp,
        confidence: kr.confidence,
        objectiveScoreBp: objective.scoreBp,
      },
      after: {
        checkinId: checkin.id,
        value,
        scoreBp,
        confidence: input.confidence,
        objectiveScoreBp: objectiveScore,
        bound,
        ...(comment && { comment }),
      },
    },
  });
  return { checkinId: checkin.id, krId: kr.id, value, scoreBp, objectiveScoreBp: objectiveScore, bound };
}
