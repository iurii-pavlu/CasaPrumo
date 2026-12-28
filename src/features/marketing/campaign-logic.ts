/**
 * Ad campaigns (C-01, docs/UTM.md): the rules of the campaign form, the next
 * free code of a channel, the lead source a campaign stands for, and the two
 * links an ad may use: WhatsApp with the code in the prefilled text, and a
 * page of the site with UTM parameters. Pure, shared by the screen and the server.
 */
import { extraSourceCodes, type LeadSource } from "@/demo/leads";
import type { CityId, LocalizedText } from "@/demo/types";
import type { SpendFreshness } from "./ad-spend";
import type { MarketingChannel } from "./logic";

/** `campaigns.channel`, in the order of the form. */
export const campaignChannels = ["meta", "google_ads", "google_maps", "other"] as const;
export type CampaignChannel = (typeof campaignChannels)[number];

/** What a lead form needs to know of a campaign. */
export interface CampaignRef {
  code: string;
  name: string;
  channel: CampaignChannel;
}

/** One campaign as Marketing → «Кампании» shows it. */
export interface CampaignRow extends CampaignRef {
  id: string;
  /** Null: every city. */
  cityId: CityId | null;
  contractorId: string | null;
  active: boolean;
  /** Leads that carry the code: all of them with the database, the shown week's in the demo. */
  leads: number;
  /** Ad spend over the same time as `leads`; null while none was entered (C-04). */
  spendCents: number | null;
  /** The latest day with spend and when it was entered; null while none was. */
  lastSpend: SpendFreshness | null;
}

/** A contractor a campaign may name; an inactive one is only shown on old campaigns. */
export interface CampaignContractor {
  id: string;
  name: LocalizedText;
  active: boolean;
}

/** The campaign channel behind a row of the «Каналы» table. */
export function campaignChannelOf(channel: MarketingChannel): CampaignChannel {
  if (channel === "googleAds") return "google_ads";
  if (channel === "googleMaps") return "google_maps";
  return channel === "meta" ? "meta" : "other";
}

/** Rows of «Каналы» that campaigns can stand behind; a referral or a partner has none. */
export const hasCampaigns = (channel: MarketingChannel): boolean =>
  channel === "other" || campaignChannelOf(channel) !== "other";

const sources: Record<CampaignChannel, LeadSource> = {
  meta: "ig_ads",
  google_ads: "google_ads",
  google_maps: "google_maps",
  other: "other",
};

/** The lead source (`leads.source`) of a lead that carries the campaign's code. */
export const sourceOfCampaign = (channel: CampaignChannel): LeadSource => sources[channel];

export const CAMPAIGN_NAME_MAX = 80;

/** What the lead form finds in "(IG03)" (`parseWaText`) and the table's own check. */
const CODE = /^[A-Z]{2,5}[0-9]{0,3}$/;

/** "(ig03)" as typed → "IG03". */
export const normaliseCode = (typed: string): string => typed.replace(/[()\s]/g, "").toUpperCase();

/** The campaign form as typed. */
export interface CampaignForm {
  code: string;
  name: string;
  channel: string;
  /** A city slug, or "all". */
  cityId: string;
  /** A contractor's id, or "" for none. */
  contractorId: string;
}

export type CampaignFormErrors = Partial<
  Record<keyof CampaignForm, "required" | "invalid" | "reserved" | "taken" | "long">
>;

export interface ParsedCampaign {
  code: string;
  name: string;
  channel: CampaignChannel;
  /** Null: every city. */
  citySlug: string | null;
  contractorId: string | null;
}

export function parseCampaignForm(
  form: CampaignForm,
): { ok: true; value: ParsedCampaign } | { ok: false; errors: CampaignFormErrors } {
  const errors: CampaignFormErrors = {};
  const code = normaliseCode(form.code);
  if (!code) errors.code = "required";
  else if (!CODE.test(code)) errors.code = "invalid";
  // `(IGDM)` is the Instagram bot's own mark (docs/BACKEND.md §21).
  else if (Object.hasOwn(extraSourceCodes, code)) errors.code = "reserved";
  const name = form.name.trim().replace(/\s+/g, " ");
  if (!name) errors.name = "required";
  else if (name.length > CAMPAIGN_NAME_MAX) errors.name = "long";
  const channel = campaignChannels.find((c) => c === form.channel);
  if (!channel) errors.channel = "invalid";
  if (!form.cityId) errors.cityId = "required";
  if (Object.keys(errors).length > 0 || !channel) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name,
      channel,
      citySlug: form.cityId === "all" ? null : form.cityId,
      contractorId: form.contractorId || null,
    },
  };
}

const prefixes: Record<CampaignChannel, string> = {
  meta: "IG",
  google_ads: "GA",
  google_maps: "GM",
  other: "CP",
};

/** The code after the channel's highest one: IG03, IG04 → "IG05"; closed campaigns count too. */
export function nextCampaignCode(channel: CampaignChannel, taken: readonly string[]): string {
  const prefix = prefixes[channel];
  const numbers = taken
    .filter((c) => c.startsWith(prefix) && /^\d+$/.test(c.slice(prefix.length)))
    .map((c) => Number(c.slice(prefix.length)));
  return `${prefix}${String(Math.max(0, ...numbers) + 1).padStart(2, "0")}`;
}

/** The client's first message, already typed when the ad opens WhatsApp (PT-BR, PLANNER_DEV §5.7). */
export const campaignMessage = (code: string): string => `Olá! Quero um orçamento (${code})`;

/**
 * The WhatsApp link of an ad: the company's number (digits with the country
 * code) and the prefilled text. The brackets are encoded too, because chat
 * apps cut a plain ")" off the end of a link, and the code would arrive broken.
 */
export function campaignWaLink(phoneDigits: string, code: string): string {
  const text = encodeURIComponent(campaignMessage(code)).replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `https://wa.me/${phoneDigits}?text=${text}`;
}

/** `utm_source` and `utm_medium` of each channel (docs/UTM.md); `utm_campaign` is the code. */
export const utmOf: Record<CampaignChannel, { source: string; medium: string }> = {
  meta: { source: "meta", medium: "paid_social" },
  google_ads: { source: "google", medium: "cpc" },
  google_maps: { source: "google_maps", medium: "organic" },
  other: { source: "other", medium: "link" },
};

/**
 * A page of the site with the campaign's UTM parameters; earlier `utm_*` ones
 * for the same names are replaced, everything else in the address stays. Null
 * when the text is not a web address ("casaprumo.example/tv" gets https).
 */
export function campaignUtmLink(page: string, channel: CampaignChannel, code: string): string | null {
  const typed = page.trim();
  if (!typed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname.includes(".")) return null;
  url.searchParams.set("utm_source", utmOf[channel].source);
  url.searchParams.set("utm_medium", utmOf[channel].medium);
  url.searchParams.set("utm_campaign", code);
  return url.toString();
}

/** Open campaigns first, then by code. */
export function sortCampaigns(rows: readonly CampaignRow[]): CampaignRow[] {
  return [...rows].sort((a, b) => Number(b.active) - Number(a.active) || a.code.localeCompare(b.code));
}
