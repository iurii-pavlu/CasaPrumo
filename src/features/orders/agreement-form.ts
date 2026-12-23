/**
 * Rules of «Клиент согласился» that the screen and the server share (B1a,
 * money-path review B-47 finding B1, docs/BACKEND.md §4.4 «Agreement»): the
 * agreed amount and its reason, the installers with their shares, and the
 * day and time of the visit. The server checks everything again.
 *
 * - The amount is whole centavos, 1 to R$ 1.000.000 (the quote's cap).
 * - The reason (3–300 characters) is needed when the amount is not the sent
 *   quote's total, when the order has no sent quote, and for every change of
 *   an agreed amount.
 * - One to five people, each once, shares in basis points adding up to
 *   exactly 10000 (100 %). The first one is the lead: the visit is theirs.
 * - The visit is a São Paulo day and time (UTC−3 all year), not before
 *   today; planned minutes 15–720 or none.
 */

export const AMOUNT_MAX_CENTS = 100_000_000;
export const REASON_MIN = 3;
export const REASON_MAX = 300;
export const TEAM_MAX = 5;
export const FULL_SHARE_BP = 10_000;
export const PLANNED_MIN = 15;
export const PLANNED_MAX = 720;

export interface TeamMemberDraft {
  userId: string;
  /** Share of the installers' pay in basis points (10000 = 100 %). */
  shareBp: number;
}

export interface AgreementDraft {
  /** The sent quote the screen showed (its total is the default amount), or null when there is none. */
  quoteId: string | null;
  amountCents: number;
  /** Why the amount is not the sent quote's total (or why there is no quote). */
  amountReason?: string;
  /** The lead first. */
  team: TeamMemberDraft[];
  /** São Paulo day, "2026-12-23". */
  visitDate: string;
  /** São Paulo time, "09:00". */
  visitTime: string;
  plannedMinutes?: number | null;
}

export interface AgreementErrors {
  amount?: "invalid" | "too_big";
  amountReason?: "required" | "short" | "long";
  team?: "empty" | "too_many" | "duplicate" | "share" | "total";
  visitDate?: "invalid" | "past";
  visitTime?: "invalid";
  plannedMinutes?: "invalid";
}

export interface ParsedTeamMember {
  userId: string;
  shareBp: number;
}

export interface ParsedVisit {
  at: Date;
  plannedMinutes: number | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The São Paulo calendar day of an instant ("2026-12-22"); São Paulo is UTC−3 all year. */
export function saoPauloDay(instant: Date): string {
  return new Date(instant.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

/** «23/12 09:00» in São Paulo time. */
export function visitLabel(at: Date): string {
  const local = new Date(at.getTime() - 3 * 3_600_000).toISOString();
  return `${local.slice(8, 10)}/${local.slice(5, 7)} ${local.slice(11, 16)}`;
}

/** An amount in whole centavos within the cap. */
export function amountError(cents: unknown): AgreementErrors["amount"] | undefined {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents <= 0) return "invalid";
  if (cents > AMOUNT_MAX_CENTS) return "too_big";
  return undefined;
}

/** A reason of 3–300 characters after trimming; `undefined` = none given. */
export function reasonError(text: string | undefined): AgreementErrors["amountReason"] | undefined {
  const value = (text ?? "").trim();
  if (value.length === 0) return "required";
  if (value.length < REASON_MIN) return "short";
  if (value.length > REASON_MAX) return "long";
  return undefined;
}

export function parseTeam(
  team: readonly TeamMemberDraft[],
): { ok: true; value: ParsedTeamMember[] } | { ok: false; error: NonNullable<AgreementErrors["team"]> } {
  if (!Array.isArray(team) || team.length === 0) return { ok: false, error: "empty" };
  if (team.length > TEAM_MAX) return { ok: false, error: "too_many" };
  const seen = new Set<string>();
  let total = 0;
  for (const m of team) {
    if (typeof m?.userId !== "string" || !UUID.test(m.userId)) return { ok: false, error: "share" };
    const id = m.userId.toLowerCase();
    if (seen.has(id)) return { ok: false, error: "duplicate" };
    seen.add(id);
    if (!Number.isSafeInteger(m.shareBp) || m.shareBp < 1 || m.shareBp > FULL_SHARE_BP)
      return { ok: false, error: "share" };
    total += m.shareBp;
  }
  if (total !== FULL_SHARE_BP) return { ok: false, error: "total" };
  return { ok: true, value: team.map((m) => ({ userId: m.userId.toLowerCase(), shareBp: m.shareBp })) };
}

export function parseVisit(
  draft: { visitDate: string; visitTime: string; plannedMinutes?: number | null },
  now: Date,
): { ok: true; value: ParsedVisit } | { ok: false; errors: AgreementErrors } {
  const errors: AgreementErrors = {};
  const d = DATE.exec(typeof draft.visitDate === "string" ? draft.visitDate : "");
  let validDay = false;
  if (d) {
    const probe = new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])));
    validDay = probe.toISOString().slice(0, 10) === draft.visitDate;
  }
  if (!validDay) errors.visitDate = "invalid";
  else if (draft.visitDate < saoPauloDay(now)) errors.visitDate = "past";
  const t = TIME.exec(typeof draft.visitTime === "string" ? draft.visitTime : "");
  if (!t) errors.visitTime = "invalid";
  const planned = draft.plannedMinutes ?? null;
  if (planned !== null && (!Number.isSafeInteger(planned) || planned < PLANNED_MIN || planned > PLANNED_MAX))
    errors.plannedMinutes = "invalid";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { at: new Date(`${draft.visitDate}T${draft.visitTime}:00-03:00`), plannedMinutes: planned },
  };
}

export interface ParsedAgreement {
  quoteId: string | null;
  amountCents: number;
  /** Trimmed, or null when none was given. */
  amountReason: string | null;
  team: ParsedTeamMember[];
  visit: ParsedVisit;
}

/**
 * Parses the form. `quoteTotalCents` is the sent quote's total the screen
 * showed (null without one): an amount that differs needs a reason.
 */
export function parseAgreement(
  draft: AgreementDraft,
  quoteTotalCents: number | null,
  now: Date,
): { ok: true; value: ParsedAgreement } | { ok: false; errors: AgreementErrors } {
  const errors: AgreementErrors = {};
  const amount = amountError(draft.amountCents);
  if (amount) errors.amount = amount;
  const needsReason = quoteTotalCents === null || draft.amountCents !== quoteTotalCents;
  let amountReason: string | null = null;
  if (needsReason) {
    const error = reasonError(draft.amountReason);
    if (error) errors.amountReason = error;
    else amountReason = draft.amountReason!.trim();
  }
  const team = parseTeam(draft.team);
  if (!team.ok) errors.team = team.error;
  const visit = parseVisit(draft, now);
  if (!visit.ok) Object.assign(errors, visit.errors);
  if (Object.keys(errors).length > 0 || !team.ok || !visit.ok) return { ok: false, errors };
  return {
    ok: true,
    value: {
      quoteId: draft.quoteId,
      amountCents: draft.amountCents,
      amountReason,
      team: team.value,
      visit: visit.value,
    },
  };
}

/** «60 %», «33,33 %». */
export function shareLabel(shareBp: number): string {
  const whole = shareBp % 100 === 0;
  return `${whole ? shareBp / 100 : (shareBp / 100).toFixed(2).replace(".", ",")} %`;
}
