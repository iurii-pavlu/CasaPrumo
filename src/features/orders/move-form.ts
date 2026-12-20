/**
 * Rules of a pipeline move that the screen and the server share (B-14,
 * docs/BACKEND.md §4.12): which column an order may go to, the refusal reason
 * of a lost order and the reason the owner gives when marking an order paid
 * without a payment that covers it (invariant 2).
 */
import { refusalReasons, type RefusalReason } from "@/demo/orders-board";
import { orderStatuses, type OrderStatus } from "@/demo/types";

export const OVERRIDE_REASON_MIN = 3;
export const OVERRIDE_REASON_MAX = 300;

export interface MoveDraft {
  /** The column the screen showed the order in. */
  from: string;
  to: string;
  refusalReason?: string;
  /** Only for a paid mark that confirmed payments do not cover. */
  overrideReason?: string;
}

export interface MoveErrors {
  status?: "unknown";
  refusalReason?: "required";
  overrideReason?: "short" | "long";
}

export interface ParsedMove {
  from: OrderStatus;
  to: OrderStatus;
  refusalReason: RefusalReason | null;
  /** Trimmed, or null when none was given. */
  overrideReason: string | null;
}

const isStatus = (v: unknown): v is OrderStatus =>
  typeof v === "string" && (orderStatuses as readonly string[]).includes(v);

const isReason = (v: unknown): v is RefusalReason =>
  typeof v === "string" && (refusalReasons as readonly string[]).includes(v);

/** The owner's reason for a manual paid mark: 3–300 characters after trimming. */
export function overrideReasonError(text: string): MoveErrors["overrideReason"] | undefined {
  const value = text.trim();
  if (value.length < OVERRIDE_REASON_MIN) return "short";
  if (value.length > OVERRIDE_REASON_MAX) return "long";
  return undefined;
}

export function parseMove(
  draft: MoveDraft,
): { ok: true; value: ParsedMove } | { ok: false; errors: MoveErrors } {
  if (!isStatus(draft.from) || !isStatus(draft.to)) return { ok: false, errors: { status: "unknown" } };
  const errors: MoveErrors = {};
  let refusalReason: RefusalReason | null = null;
  if (draft.to === "lost") {
    if (isReason(draft.refusalReason)) refusalReason = draft.refusalReason;
    else errors.refusalReason = "required";
  }
  let overrideReason: string | null = null;
  if (draft.to === "paid" && typeof draft.overrideReason === "string") {
    const error = overrideReasonError(draft.overrideReason);
    if (error) errors.overrideReason = error;
    else overrideReason = draft.overrideReason.trim();
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { from: draft.from, to: draft.to, refusalReason, overrideReason } };
}
