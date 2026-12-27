/**
 * «Это мой возврат» (S1d-5, S1e-2c): the check of the owner's pick before it is sent. The server
 * (`matchClash`) checks everything again under its locks; this only spares a round trip.
 */
import type { ClashCandidate, RefundClash } from "./data";

export type ClashPickError = "pick" | "wasPixNeeded" | "tooMuch";

/** Why the pick cannot match the bank's refund, or null when it can. */
export function clashPickError(
  clash: Pick<RefundClash, "amountCents" | "candidates">,
  candidateId: string | null,
  wasPix: boolean,
): ClashPickError | null {
  const candidate: ClashCandidate | undefined = clash.candidates.find((c) => c.id === candidateId);
  if (!candidate) return "pick";
  // One typed refund may be the bank's in parts: what is left of it must hold this one.
  if (clash.amountCents > candidate.leftCents) return "tooMuch";
  if (candidate.method !== "pix" && !wasPix) return "wasPixNeeded";
  return null;
}

/** The candidate to start on: the one whose unmatched part is exactly the bank's amount, if one. */
export function firstPick(clash: Pick<RefundClash, "amountCents" | "candidates">): string | null {
  const exact = clash.candidates.filter((c) => c.leftCents === clash.amountCents);
  return exact.length === 1 ? exact[0]!.id : null;
}
