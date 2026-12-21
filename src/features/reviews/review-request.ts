/**
 * The review request after payment (B-26, docs/BACKEND.md §4.4), the parts the
 * server and the screens share: the setting that drives it and the PT-BR text
 * the client gets. Pure: no database, no clock.
 */
import { z } from "zod";

/** `settings.key`: `{ delayMinutes, googleReviewUrl }`. */
export const REVIEW_RULES_KEY = "reviews.request";

export interface ReviewRules {
  /** Minutes after the payment when the request is due (BACKEND §4.4: +2 h). */
  delayMinutes: number;
  /** The company's «write a review» link on Google; empty until the owner sets it. */
  googleReviewUrl: string;
}

export const defaultReviewRules: Readonly<ReviewRules> = Object.freeze({
  delayMinutes: 120,
  googleReviewUrl: "",
});

export const REVIEW_DELAY_LIMITS = { min: 0, max: 1440 } as const;
export const REVIEW_URL_MAX = 300;

/**
 * Hosts a Google review link is given on (the profile's «Ask for reviews»
 * share link, a short link, a Maps or Search link). The link goes to every
 * paying client, so a typo or another site is refused rather than sent. Exact
 * hosts, not every subdomain: `sites.google.com` or `docs.google.com` hold
 * pages anyone can write, and `google.com/url` forwards to any site.
 */
const GOOGLE_HOSTS: ReadonlySet<string> = new Set([
  "g.page",
  "goo.gl",
  "maps.app.goo.gl",
  "google.com",
  "www.google.com",
  "search.google.com",
  "maps.google.com",
  "business.google.com",
  "google.com.br",
  "www.google.com.br",
  "maps.google.com.br",
]);

/** True for an https link on Google's own hosts, with no spaces and within the length limit. */
export function isGoogleReviewUrl(value: string): boolean {
  if (value.length === 0 || value.length > REVIEW_URL_MAX || /\s/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (!GOOGLE_HOSTS.has(url.hostname.toLowerCase())) return false;
  return !/^\/url(\/|$)/i.test(url.pathname);
}

/** A stored row holds every field, so a partial row never resets the others to defaults quietly. */
export const reviewRulesValue = z
  .object({
    delayMinutes: z.int().min(REVIEW_DELAY_LIMITS.min).max(REVIEW_DELAY_LIMITS.max),
    googleReviewUrl: z.string().refine((v) => v === "" || isGoogleReviewUrl(v)),
  })
  .strict();

/** The client's first name as the greeting uses it. */
export function firstNameOf(name: string): string {
  const trimmed = name.trim();
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

/** PT-BR text of the request, with the company's Google review link. */
export function reviewRequestText(firstName: string, googleReviewUrl: string): string {
  return `Olá, ${firstName}! Muito obrigado por escolher a Casa Prumo. Se gostou do serviço, pode deixar uma avaliação no Google? Leva menos de um minuto e ajuda muito: ${googleReviewUrl}`;
}
