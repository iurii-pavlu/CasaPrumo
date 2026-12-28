/**
 * «Это мой возврат» (S1d-5, S1e-2c, S1e-2h): the check of the owner's pick before it is sent. The
 * server (`matchClash`) checks everything again under its locks; this only spares a round trip and
 * shows the parts and the rest before the press.
 */
import type { ClashCandidate, RefundClash } from "./data";

export type ClashPickError = "pick" | "wasPixNeeded" | "notNeeded" | "short";

type ClashShape = Pick<RefundClash, "amountCents" | "candidates">;

/**
 * The picked typed refunds as `matchClash` takes them: in the list's order (the oldest first), each
 * gives what is left of it, up to what the bank's refund still needs. `restCents` is what none of
 * them covers: other money, booked as the bank's refund only when the owner says so.
 */
export function clashParts(
  clash: ClashShape,
  picks: readonly string[],
): { parts: { candidate: ClashCandidate; takeCents: number }[]; restCents: number } {
  let rest = clash.amountCents;
  const parts = clash.candidates
    .filter((c) => picks.includes(c.id))
    .map((candidate) => {
      const takeCents = Math.min(candidate.leftCents, rest);
      rest -= takeCents;
      return { candidate, takeCents };
    });
  return { parts, restCents: rest };
}

/** Why the pick cannot match the bank's refund, or null when it can. */
export function clashPickError(
  clash: ClashShape,
  picks: readonly string[],
  wasPix: boolean,
  restIsOther: boolean,
): ClashPickError | null {
  const { parts, restCents } = clashParts(clash, picks);
  if (parts.length === 0) return "pick";
  // Each picked refund must take a part: one the others already cover is not this money.
  if (parts.some((p) => p.takeCents <= 0)) return "notNeeded";
  if (restCents > 0 && !restIsOther) return "short";
  if (parts.some((p) => p.candidate.method !== "pix") && !wasPix) return "wasPixNeeded";
  return null;
}

/**
 * The pick to start on: the one typed refund whose unmatched part is exactly the bank's amount, or,
 * when no single one is enough, all of them when together they are exactly it (the bank returned
 * them as one sum); else nothing.
 */
export function firstPick(clash: ClashShape): string[] {
  const exact = clash.candidates.filter((c) => c.leftCents === clash.amountCents);
  if (exact.length === 1) return [exact[0]!.id];
  if (clash.candidates.some((c) => c.leftCents >= clash.amountCents)) return [];
  const total = clash.candidates.reduce((sum, c) => sum + c.leftCents, 0);
  return total === clash.amountCents ? clash.candidates.map((c) => c.id) : [];
}

/**
 * What «Это другие деньги» warns about, so typed money is not counted twice: each typed refund that
 * alone could be this money (an exact one first), or, when none alone could, all the typed money
 * left on the payment, which may be this refund in parts.
 */
export function clashDoubles(clash: ClashShape): {
  singles: ClashCandidate[];
  together: { totalCents: number; count: number } | null;
} {
  const singles = clash.candidates
    .filter((c) => c.leftCents >= clash.amountCents)
    .sort((a, b) => Number(b.leftCents === clash.amountCents) - Number(a.leftCents === clash.amountCents));
  if (singles.length > 0 || clash.candidates.length === 0) return { singles, together: null };
  return {
    singles,
    together: {
      totalCents: clash.candidates.reduce((sum, c) => sum + c.leftCents, 0),
      count: clash.candidates.length,
    },
  };
}
