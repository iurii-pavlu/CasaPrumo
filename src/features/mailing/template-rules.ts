/**
 * Rules of a marketing template the owner writes (B-35b, A-31): shared by the
 * edit window and the server, which checks them again. The client-facing text
 * is PT-BR; `{nome}` is the client's name, `{promo}` the offer of the
 * template. Any other variable would reach the client as written, so it is
 * refused.
 */

export const TEMPLATE_VARIABLES = ["nome", "promo"] as const;
export const CODE_FORMAT = /^[A-Z0-9_]{2,20}$/;
export const LIMITS = { name: 60, purpose: 160, body: 1000, promo: 120 } as const;

export interface TemplateDraft {
  code: string;
  nameRu: string;
  namePt: string;
  purposeRu: string;
  purposePt: string;
  body: string;
  promo: string;
}

export interface TemplateValues {
  code: string;
  nameRu: string;
  namePt: string;
  purposeRu: string | null;
  purposePt: string | null;
  body: string;
  /** Null when the body has no `{promo}`. */
  promo: string | null;
  /** The variables the body uses, in order of first use. */
  variables: string[];
}

export type TemplateField = keyof TemplateDraft;
export type TemplateProblem = "required" | "tooLong" | "codeFormat" | "unknownVariable" | "tooShort";

/** Variable names the body uses, once each, in order of first use. */
export function templateVariables(body: string): string[] {
  return [...new Set([...body.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))];
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
/** The body keeps its line breaks; spaces at the ends of lines and of the text go. */
const cleanBody = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Checks a draft; the values to save, or the problem of each field. */
export function parseTemplateDraft(
  draft: TemplateDraft,
):
  | { ok: true; value: TemplateValues }
  | { ok: false; problems: Partial<Record<TemplateField, TemplateProblem>> } {
  const problems: Partial<Record<TemplateField, TemplateProblem>> = {};
  const code = clean(draft.code).toUpperCase();
  const nameRu = clean(draft.nameRu);
  const namePt = clean(draft.namePt);
  const purposeRu = clean(draft.purposeRu);
  const purposePt = clean(draft.purposePt);
  const body = cleanBody(draft.body);
  const promo = clean(draft.promo);
  const variables = templateVariables(body);

  if (!CODE_FORMAT.test(code)) problems.code = code ? "codeFormat" : "required";
  for (const [field, value] of [
    ["nameRu", nameRu],
    ["namePt", namePt],
  ] as const)
    if (!value) problems[field] = "required";
    else if (value.length > LIMITS.name) problems[field] = "tooLong";
  for (const [field, value] of [
    ["purposeRu", purposeRu],
    ["purposePt", purposePt],
  ] as const)
    if (value.length > LIMITS.purpose) problems[field] = "tooLong";
  if (!body) problems.body = "required";
  else if (body.length < 10) problems.body = "tooShort";
  else if (body.length > LIMITS.body) problems.body = "tooLong";
  else if (variables.some((v) => !(TEMPLATE_VARIABLES as readonly string[]).includes(v)))
    problems.body = "unknownVariable";
  const usesPromo = variables.includes("promo");
  if (usesPromo && !promo) problems.promo = "required";
  else if (usesPromo && promo.length > LIMITS.promo) problems.promo = "tooLong";

  if (Object.keys(problems).length > 0) return { ok: false, problems };
  return {
    ok: true,
    value: {
      code,
      nameRu,
      namePt,
      purposeRu: purposeRu || null,
      purposePt: purposePt || null,
      body,
      promo: usesPromo ? promo : null,
      variables,
    },
  };
}

/** The unknown variables of a body, to name them under the field. */
export function unknownVariables(body: string): string[] {
  return templateVariables(body).filter((v) => !(TEMPLATE_VARIABLES as readonly string[]).includes(v));
}
