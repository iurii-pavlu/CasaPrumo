/**
 * Pure rules of the new-lead form (S-09, docs/BACKEND.md §4.1): parse the
 * campaign code and phone from pasted wa.me text, normalise the phone, find
 * an existing client with the same phone and build the new pipeline order.
 * Kept apart from the UI for unit tests and the Phase B lead service.
 */
import { extraSourceCodes, leadSources, type LeadSource } from "@/demo/leads";
import type { ChannelId } from "@/demo/marketing";
import type { CityId, Client, LocalizedText, Order } from "@/demo/types";

/** Pasted text → what the form can fill in. */
export interface ParsedWaText {
  /** Upper-case code from "(IG03)", if any. */
  campaignCode: string | null;
  /** Phone digits from a "wa.me/5547…" link, if any. */
  phoneDigits: string | null;
}

/**
 * The site and the ads put the code in brackets at the end of the prefilled
 * WhatsApp text, e.g. "Olá! Quero instalar uma cortina (IG03)". The text may
 * still be URL-encoded when copied from a link.
 */
export function parseWaText(raw: string): ParsedWaText {
  let text = raw;
  try {
    text = decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    // Not URL-encoded (or broken): read it as typed.
  }
  const codes = [...text.matchAll(/\(\s*([A-Za-z]{2,5}\d{0,3})\s*\)/g)].map((m) => m[1].toUpperCase());
  const phone = text.match(/wa\.me\/\+?(\d{10,13})/i);
  return { campaignCode: codes.at(-1) ?? null, phoneDigits: phone ? phone[1] : null };
}

/**
 * Brazilian phone as E.164 digits without "+": "(47) 99123-4567" →
 * "5547991234567". Accepts numbers with or without the country code; returns
 * null when the number cannot be a Brazilian mobile or landline.
 */
export function normalisePhone(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  // "+" means the country code follows: only +55 is Brazil.
  if (input.trim().startsWith("+") && !digits.startsWith("55")) return null;
  if (digits.startsWith("0")) digits = digits.replace(/^0+/, "");
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if (!digits.startsWith("55") || (digits.length !== 12 && digits.length !== 13)) return null;
  return digits;
}

export type PhoneError = "required" | "invalid";

/**
 * A phone as typed in a form → E.164 with "+", as `clients.phone_e164` keeps
 * it. One rule for the lead form (B-13) and for changing a client's phone (C-29).
 */
export function parsePhone(
  input: string,
): { ok: true; phoneE164: string } | { ok: false; error: PhoneError } {
  if (!input.trim()) return { ok: false, error: "required" };
  const digits = normalisePhone(input);
  return digits ? { ok: true, phoneE164: `+${digits}` } : { ok: false, error: "invalid" };
}

/** Masked phone as the demo shows it: "5547991234567" → "+55 47 9····-4567". */
export function maskPhone(e164: string): string {
  const local = e164.slice(4);
  return `+${e164.slice(0, 2)} ${e164.slice(2, 4)} ${local[0]}${"·".repeat(local.length - 5)}-${local.slice(-4)}`;
}

/**
 * Does a full number fit a masked one? Visible digits must match position by
 * position, each "·" stands for any digit. Demo clients only keep masked
 * phones; Phase B compares `clients.phone_e164` exactly.
 */
export function phoneMatchesMask(e164: string, masked: string): boolean {
  const pattern = masked.replace(/[^\d·]/g, "");
  if (pattern.length !== e164.length) return false;
  return [...pattern].every((ch, i) => ch === "·" || ch === e164[i]);
}

/** The existing client with this phone, if any. */
export function findDuplicate(e164: string | null, clients: readonly Client[]): Client | null {
  if (!e164) return null;
  return clients.find((c) => phoneMatchesMask(e164, c.phoneMasked)) ?? null;
}

/** Lead source implied by a campaign code, from the active campaigns and the bot code. */
export function sourceForCode(
  code: string | null,
  campaigns: readonly { code: string; channel: ChannelId }[],
): LeadSource | null {
  if (!code) return null;
  if (extraSourceCodes[code]) return extraSourceCodes[code];
  const campaign = campaigns.find((c) => c.code === code);
  if (!campaign) return null;
  if (campaign.channel === "meta") return "ig_ads";
  if (campaign.channel === "googleAds") return "google_ads";
  return null;
}

/** Next order number after the highest one on the board: "#0152" → "#0153". */
export function nextOrderNumber(orders: readonly Pick<Order, "number">[]): string {
  const max = Math.max(0, ...orders.map((o) => Number(o.number.replace(/\D/g, "")) || 0));
  return `#${String(max + 1).padStart(4, "0")}`;
}

export interface NewLeadForm {
  phone: string;
  name: string;
  cityId: CityId;
  district: string;
  task: string;
  source: LeadSource;
  campaignCode: string;
  photos: number;
  consent: boolean;
}

export type NewLeadError = "phone" | "name" | "task" | "campaignCode";

/** Fields that stop saving (the server checks them again, `parseLeadDraft`). */
export function validateLead(form: NewLeadForm): NewLeadError[] {
  const errors: NewLeadError[] = [];
  if (!normalisePhone(form.phone)) errors.push("phone");
  if (!form.name.trim()) errors.push("name");
  if (!form.task.trim()) errors.push("task");
  const code = form.campaignCode.replace(/[()\s]/g, "").toUpperCase();
  if (code && !CAMPAIGN_CODE.test(code)) errors.push("campaignCode");
  return errors;
}

/** The form as the server takes it (B-13b). */
export function leadDraftOf(form: NewLeadForm): LeadDraft {
  return {
    phone: form.phone,
    name: form.name,
    cityId: form.cityId,
    district: form.district,
    task: form.task,
    source: form.source,
    campaignCode: form.campaignCode,
    consent: form.consent,
  };
}

/** Server field errors the form can show next to its fields; the rest is a general error. */
export function formErrorsOf(errors: LeadDraftErrors): NewLeadError[] {
  return (["phone", "name", "task", "campaignCode"] as const).filter((k) => errors[k] !== undefined);
}

/** Card source line: "IG реклама · IG03". */
export function sourceLine(source: LeadSource, code: string): LocalizedText {
  const label = leadSources[source];
  const c = code.trim().toUpperCase();
  return c ? { ru: `${label.ru} · ${c}`, "pt-BR": `${label["pt-BR"]} · ${c}` } : { ...label };
}

/**
 * Saving the form: a new order in "Новая заявка", attached to the existing
 * client when the phone matches one (dedupe), otherwise to a new client.
 */
export function buildLead(
  form: NewLeadForm,
  clients: readonly Client[],
  orders: readonly Pick<Order, "number">[],
): { client: Client; isNewClient: boolean; order: Order } {
  const e164 = normalisePhone(form.phone);
  if (!e164) throw new Error("buildLead needs a valid phone");
  const existing = findDuplicate(e164, clients);
  const number = nextOrderNumber(orders);
  const district = form.district.trim();
  const client: Client = existing ?? {
    id: `c-new-${number.slice(1)}`,
    firstName: form.name.trim(),
    cityId: form.cityId,
    ...(district ? { district } : {}),
    channel: form.source === "partner" ? "B2B" : "B2C",
    phoneMasked: maskPhone(e164),
    marketingConsent: form.consent,
  };
  const task = form.task.trim();
  const order: Order = {
    number,
    clientId: client.id,
    cityId: form.cityId,
    status: "new_lead",
    title: { ru: task, "pt-BR": task },
    amountCents: null,
    source: sourceLine(form.source, form.campaignCode),
  };
  return { client, isNewClient: !existing, order };
}

/** Limits of the lead form that the server checks again (B-13). */
export const LEAD_NAME_MAX = 80;
export const LEAD_DISTRICT_MAX = 80;
export const LEAD_TASK_MAX = 200;

/** What the form sends to the server (B-13): the fields as typed. */
export interface LeadDraft {
  phone: string;
  name: string;
  cityId: string;
  district: string;
  task: string;
  source: string;
  campaignCode: string;
  consent: boolean;
}

export type LeadDraftErrors = Partial<
  Record<
    "phone" | "name" | "cityId" | "district" | "task" | "source" | "campaignCode",
    "required" | "invalid" | "long"
  >
>;

export interface ParsedLead {
  /** E.164 with "+", as `clients.phone_e164` keeps it: "+5547991234567". */
  phoneE164: string;
  name: string;
  citySlug: string;
  district: string | null;
  task: string;
  source: LeadSource;
  /** Upper case, or null when none was given. */
  campaignCode: string | null;
  consent: boolean;
}

/** The same campaign code rule as the database (`campaign_code`): 2–12 capital letters or digits. */
const CAMPAIGN_CODE = /^[A-Z0-9]{2,12}$/;
const CITY_SLUG = /^[a-z][a-z-]{1,40}$/;

/**
 * Parses the lead form for the server (B-13, docs/BACKEND.md §4.1): a
 * Brazilian phone, the client's name, the city, the task, a known source and
 * an optional campaign code ("(IG03)" or "ig03" become "IG03").
 */
export function parseLeadDraft(
  draft: LeadDraft,
): { ok: true; value: ParsedLead } | { ok: false; errors: LeadDraftErrors } {
  const errors: LeadDraftErrors = {};
  const phone = parsePhone(draft.phone);
  if (!phone.ok) errors.phone = phone.error;
  const name = draft.name.trim();
  if (!name) errors.name = "required";
  else if (name.length > LEAD_NAME_MAX) errors.name = "long";
  const citySlug = draft.cityId.trim();
  if (!CITY_SLUG.test(citySlug)) errors.cityId = "invalid";
  const district = draft.district.trim();
  if (district.length > LEAD_DISTRICT_MAX) errors.district = "long";
  const task = draft.task.trim();
  if (!task) errors.task = "required";
  else if (task.length > LEAD_TASK_MAX) errors.task = "long";
  const source = Object.hasOwn(leadSources, draft.source) ? (draft.source as LeadSource) : null;
  if (!source) errors.source = "invalid";
  const code = draft.campaignCode.replace(/[()\s]/g, "").toUpperCase();
  if (code && !CAMPAIGN_CODE.test(code)) errors.campaignCode = "invalid";
  if (Object.keys(errors).length > 0 || !phone.ok || !source) return { ok: false, errors };
  return {
    ok: true,
    value: {
      phoneE164: phone.phoneE164,
      name,
      citySlug,
      district: district || null,
      task,
      source,
      campaignCode: code || null,
      consent: draft.consent === true,
    },
  };
}
