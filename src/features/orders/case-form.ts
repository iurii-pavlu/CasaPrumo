/**
 * Forms of Orders → Кейсы (B-20): opening a complaint or a warranty case on an
 * order, and closing it with its resolution. Pure and shared by the screen and
 * the server; the server parses again and never trusts the screen.
 *
 * - A case belongs to an order whose work was done (the job finished: the
 *   order waits for its money, is partly paid or paid).
 * - Type: complaint (answer within 24 h) or warranty (72 h); the hours are
 *   the setting `cases.rules`, read when the case is opened.
 * - Description and resolution: 3 to 1000 characters, one line of single
 *   spaces each.
 */
import type { CaseType } from "@/demo/cases";

export const caseTypes: readonly CaseType[] = ["complaint", "warranty"];
export const CASE_TEXT_MIN = 3;
export const CASE_TEXT_MAX = 1000;

/** `settings.key`: `{ complaintHours, warrantyHours }`, the answer time of a new case. */
export const CASE_RULES_KEY = "cases.rules";

export interface CaseRules {
  complaintHours: number;
  warrantyHours: number;
}

export const defaultCaseRules: Readonly<CaseRules> = { complaintHours: 24, warrantyHours: 72 };

/** At least an hour, at most 30 days. */
export const isCaseHours = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 720;

/** The stored rules, or null when the value does not parse. */
export function parseCaseRules(value: unknown): CaseRules | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== "complaintHours" && k !== "warrantyHours")) return null;
  if (!isCaseHours(v.complaintHours) || !isCaseHours(v.warrantyHours)) return null;
  return { complaintHours: v.complaintHours, warrantyHours: v.warrantyHours };
}

export const slaHoursOf = (rules: CaseRules, type: CaseType) =>
  type === "complaint" ? rules.complaintHours : rules.warrantyHours;

export interface OpenCaseDraft {
  type: string;
  description: string;
}

export type CaseErrors = Partial<Record<"type" | "description" | "resolution", "type" | "short" | "long">>;

const clean = (value: string) => value.trim().replace(/\s+/g, " ");

function textError(value: string): "short" | "long" | null {
  if (value.length < CASE_TEXT_MIN) return "short";
  if (value.length > CASE_TEXT_MAX) return "long";
  return null;
}

export function parseOpenCase(
  draft: OpenCaseDraft,
): { ok: true; value: { type: CaseType; description: string } } | { ok: false; errors: CaseErrors } {
  const errors: CaseErrors = {};
  if (!(caseTypes as readonly string[]).includes(draft.type)) errors.type = "type";
  const description = clean(draft.description);
  const bad = textError(description);
  if (bad) errors.description = bad;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { type: draft.type as CaseType, description } };
}

/** The resolution of a case, cleaned, or its error. */
export function parseResolution(
  text: string,
): { ok: true; value: string } | { ok: false; errors: CaseErrors } {
  const value = clean(text);
  const bad = textError(value);
  return bad ? { ok: false, errors: { resolution: bad } } : { ok: true, value };
}
