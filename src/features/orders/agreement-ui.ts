/**
 * The «Клиент согласился» form on the screen (B1b): what the fields hold as
 * typed, how they become the draft the server reads (`agreement-form.ts`),
 * and how «Сменить мастера» on Jobs builds the new team.
 */
import { amountField } from "@/features/finance/ledger-entry";
import { parseAmountInput } from "@/features/finance/logic";
import { formatBp, parsePercentBp } from "@/features/settings/company-logic";
import {
  FULL_SHARE_BP,
  parseAgreement,
  type AgreementDraft,
  type AgreementErrors,
  type TeamMemberDraft,
} from "./agreement-form";
import type { OrderAgreement, VisitPerson } from "./data";

export interface TeamRow {
  userId: string;
  /** "60", "33,33". */
  percent: string;
}

export interface AgreementFields {
  amount: string;
  reason: string;
  team: TeamRow[];
  visitDate: string;
  visitTime: string;
  /** Empty = none. */
  minutes: string;
}

/** The form as it opens: the quote's total, the first person at 100 %, today at 09:00. */
export function initialFields(
  agreement: OrderAgreement,
  people: readonly VisitPerson[],
  today: string,
): AgreementFields {
  const first = agreement.team[0]?.userId ?? people[0]?.id ?? "";
  return {
    amount: agreement.quote ? amountField(agreement.quote.totalCents) : "",
    reason: "",
    team: agreement.team.length
      ? agreement.team.map((m) => ({ userId: m.userId, percent: formatBp(m.shareBp) }))
      : [{ userId: first, percent: "100" }],
    visitDate: today,
    visitTime: "09:00",
    minutes: "",
  };
}

/** Whether the typed amount differs from the quote's total (or there is no quote): a reason shows. */
export function needsReason(fields: Pick<AgreementFields, "amount">, agreement: OrderAgreement): boolean {
  if (!agreement.quote) return true;
  const cents = parseAmountInput(fields.amount);
  return cents === null || cents !== agreement.quote.totalCents;
}

/**
 * The draft for the server, checked as the server will check it. An amount or
 * a share that does not parse is an error here; the rest is the shared rules.
 */
export function draftOf(
  fields: AgreementFields,
  agreement: OrderAgreement,
  now: Date,
): { ok: true; draft: AgreementDraft } | { ok: false; errors: AgreementErrors } {
  const cents = parseAmountInput(fields.amount);
  const shares = fields.team.map((r) => parsePercentBp(r.percent));
  const minutes = fields.minutes.trim() === "" ? null : Number(fields.minutes.trim());
  const draft: AgreementDraft = {
    quoteId: agreement.quote?.id ?? null,
    amountCents: cents ?? Number.NaN,
    ...(needsReason(fields, agreement) && { amountReason: fields.reason }),
    team: fields.team.map((r, i) => ({ userId: r.userId, shareBp: shares[i] ?? Number.NaN })),
    visitDate: fields.visitDate,
    visitTime: fields.visitTime,
    plannedMinutes: minutes,
  };
  const checked = parseAgreement(draft, agreement.quote?.totalCents ?? null, now);
  const errors: AgreementErrors = checked.ok ? {} : { ...checked.errors };
  if (shares.some((s) => s === null)) errors.team = "share";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, draft };
}

/**
 * «Сменить мастера»: `next` leads the visit and takes the old lead's share;
 * if `next` already helped, the two shares join. The old lead leaves.
 */
export function reassignLead(team: readonly TeamMemberDraft[], next: string): TeamMemberDraft[] {
  const [lead, ...rest] = team;
  if (!lead) return [{ userId: next, shareBp: FULL_SHARE_BP }];
  if (lead.userId === next) return [...team];
  const helper = rest.find((m) => m.userId === next);
  const others = rest.filter((m) => m.userId !== next);
  return [{ userId: next, shareBp: lead.shareBp + (helper?.shareBp ?? 0) }, ...others];
}
