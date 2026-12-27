/**
 * The company's legal data of Settings → «Компания» → «Реквизиты» (B-48a, BACKEND §4.2): the
 * trade name, the legal name, the CNPJ, the phone, the e-mail and the city, printed in the header
 * of the client's quote PDF. Stored as the versioned setting `company.legal`; only the owner edits
 * it. Every field but the trade name may stay empty: until the company has its CNPJ (the owner,
 * 21/12/2026) the PDF prints no CNPJ line at all. A CNPJ is checked by its check digits, numeric
 * or alphanumeric (`src/lib/cnpj.ts`). Pure, so the screen and the server share it.
 */
import { z } from "zod";
import { formatCnpj, isValidCnpj, normalizeCnpj } from "@/lib/cnpj";

/** `settings.key` of the company facts printed on client documents. */
export const COMPANY_LEGAL_KEY = "company.legal";

/** What `company.legal` holds; a missing field is not printed. */
export const companyLegalValue = z
  .object({
    tradeName: z.string().trim().min(1).max(80),
    legalName: z.string().trim().min(1).max(160).optional(),
    /** 14 characters without dots, checked by its check digits; printed as 00.000.000/0000-00. */
    cnpj: z.string().refine(isValidCnpj, "not a valid CNPJ").optional(),
    phone: z.string().trim().min(1).max(40).optional(),
    email: z.email().max(120).optional(),
    city: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export type CompanyLegal = z.infer<typeof companyLegalValue>;

/**
 * Until the owner saves the legal data: the trade name and the base city only. A CNPJ is never
 * printed from a placeholder.
 */
export const defaultCompanyLegal: Readonly<CompanyLegal> = { tradeName: "Casa Prumo", city: "Blumenau, SC" };

export const legalFields = ["tradeName", "legalName", "cnpj", "phone", "email", "city"] as const;
export type LegalField = (typeof legalFields)[number];

/** The form: every field as typed. */
export type LegalDraft = Record<LegalField, string>;
export type LegalErrorKey = "required" | "tooLong" | "cnpj" | "email";
export type LegalErrors = Partial<Record<LegalField, LegalErrorKey>>;

const maxLength: Record<LegalField, number> = {
  tradeName: 80,
  legalName: 160,
  cnpj: 30,
  phone: 40,
  email: 120,
  city: 80,
};

export function legalDraftFrom(legal: CompanyLegal): LegalDraft {
  return {
    tradeName: legal.tradeName,
    legalName: legal.legalName ?? "",
    cnpj: legal.cnpj ? formatCnpj(legal.cnpj) : "",
    phone: legal.phone ?? "",
    email: legal.email ?? "",
    city: legal.city ?? "",
  };
}

export type LegalParse = { ok: true; value: CompanyLegal } | { ok: false; errors: LegalErrors };

/** Checks the form; empty optional fields are left out (not printed). */
export function parseLegalDraft(draft: LegalDraft): LegalParse {
  const errors: LegalErrors = {};
  const value: Record<string, string> = {};
  for (const field of legalFields) {
    const text = field === "cnpj" ? normalizeCnpj(draft[field]) : draft[field].trim().replace(/\s+/g, " ");
    if (!text) {
      if (field === "tradeName") errors[field] = "required";
      continue;
    }
    if (text.length > maxLength[field]) errors[field] = "tooLong";
    else if (field === "cnpj" && !isValidCnpj(text)) errors[field] = "cnpj";
    else if (field === "email" && !z.email().safeParse(text).success) errors[field] = "email";
    else value[field] = field === "email" ? text.toLowerCase() : text;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = companyLegalValue.safeParse(value);
  // The checks above match the schema; this only guards against them drifting apart.
  if (!parsed.success) return { ok: false, errors: { tradeName: "required" } };
  return { ok: true, value: parsed.data };
}

export interface LegalChange {
  field: LegalField;
  /** As printed: the CNPJ with its dots, an empty field as null. */
  from: string | null;
  to: string | null;
}

const shown = (field: LegalField, v: string | undefined) =>
  v === undefined ? null : field === "cnpj" ? formatCnpj(v) : v;

export function diffLegal(before: CompanyLegal, after: CompanyLegal): LegalChange[] {
  return legalFields
    .filter((f) => (before[f] ?? null) !== (after[f] ?? null))
    .map((f) => ({ field: f, from: shown(f, before[f]), to: shown(f, after[f]) }));
}
