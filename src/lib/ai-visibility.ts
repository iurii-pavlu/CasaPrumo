/**
 * "Do AI assistants recommend us?" (C-21, docs/BACKEND.md §22), the manual part: the owner's
 * questions, what a person saw when asking them on the phone, and the readiness checklist. The
 * lists, limits and form rules shared by the screens, the server and the database; the automatic
 * check over the assistants' APIs comes with C-25.
 */
import { localDateOf } from "./dates";

/** The assistants of BACKEND §22.1, in the card's order. */
export const aiEngines = ["chatgpt", "gemini", "perplexity", "claude"] as const;
export type AiEngine = (typeof aiEngines)[number];

/** Languages people ask in here. */
export const aiPromptLangs = ["pt", "en"] as const;
export type AiPromptLang = (typeof aiPromptLangs)[number];

export const aiPromptSegments = ["B2C", "B2B"] as const;
export type AiPromptSegment = (typeof aiPromptSegments)[number];

export const AI_LIMITS = {
  minQuestion: 5,
  maxQuestion: 200,
  maxService: 40,
  maxPosition: 50,
  maxCompetitors: 10,
  maxCompetitor: 80,
  /** BACKEND §22.1: only a short excerpt of the answer is kept. */
  maxExcerpt: 300,
} as const;

/** Postgres and JavaScript count an emoji differently; characters are what the person sees. */
const chars = (text: string) => [...text].length;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const isOneOf = <T extends string>(list: readonly T[], value: string): value is T =>
  (list as readonly string[]).includes(value);

// ── Questions ──

export interface AiPromptForm {
  text: string;
  lang: string;
  /** City slug; empty for a question about both cities. */
  citySlug: string;
  service: string;
  segment: string;
}

export interface AiPromptValue {
  text: string;
  lang: AiPromptLang;
  citySlug: string | null;
  service: string;
  segment: AiPromptSegment;
}

/**
 * Whether a question looks as if it held somebody's phone, e-mail or document: it goes to other
 * companies' servers (C-25), so it must name nobody. A price or a year is fine.
 */
export const looksPersonal = (text: string): boolean =>
  /\S@\S/.test(text) || /(?:\d[\s().\/-]{0,2}){8,}/.test(text);

export type AiFieldError = "required" | "tooShort" | "tooLong" | "tooMany" | "invalid" | "personal";
export type AiPromptErrors = Partial<Record<keyof AiPromptForm, AiFieldError>>;

export function parsePromptForm(
  form: AiPromptForm,
): { ok: true; value: AiPromptValue } | { ok: false; errors: AiPromptErrors } {
  const errors: AiPromptErrors = {};
  const text = oneLine(form.text);
  if (!text) errors.text = "required";
  else if (chars(text) < AI_LIMITS.minQuestion) errors.text = "tooShort";
  else if (chars(text) > AI_LIMITS.maxQuestion) errors.text = "tooLong";
  else if (looksPersonal(text)) errors.text = "personal";
  const service = oneLine(form.service);
  if (!service) errors.service = "required";
  else if (chars(service) > AI_LIMITS.maxService) errors.service = "tooLong";
  const { lang, segment } = form;
  if (!isOneOf(aiPromptLangs, lang)) errors.lang = "invalid";
  if (!isOneOf(aiPromptSegments, segment)) errors.segment = "invalid";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      text,
      service,
      lang: lang as AiPromptLang,
      segment: segment as AiPromptSegment,
      citySlug: form.citySlug || null,
    },
  };
}

// ── Checks: one question asked to one assistant ──

export interface AiCheckForm {
  promptId: string;
  engine: string;
  /** "yes": the answer names Casa Prumo. */
  mentioned: string;
  /** Our place when the answer is a list; empty when it is not one. */
  position: string;
  /** Who is recommended instead, one per line or separated by commas. */
  competitors: string;
  excerpt: string;
}

export interface AiCheckValue {
  promptId: string;
  engine: AiEngine;
  mentioned: boolean;
  position: number | null;
  competitors: string[];
  excerpt: string | null;
}

export type AiCheckErrors = Partial<Record<keyof AiCheckForm, AiFieldError>>;

/** The same company written in another case or with double spaces is one company. */
const companyKey = (name: string) => oneLine(name).toLocaleLowerCase("pt-BR");

/** Names from the field, in order, each once. */
export function parseCompetitors(text: string): string[] {
  const seen = new Map<string, string>();
  for (const part of text.split(/[\n,;]+/)) {
    const name = oneLine(part);
    if (name && !seen.has(companyKey(name))) seen.set(companyKey(name), name);
  }
  return [...seen.values()];
}

export function parseCheckForm(
  form: AiCheckForm,
): { ok: true; value: AiCheckValue } | { ok: false; errors: AiCheckErrors } {
  const errors: AiCheckErrors = {};
  if (!form.promptId) errors.promptId = "required";
  if (!isOneOf(aiEngines, form.engine)) errors.engine = "required";
  if (form.mentioned !== "yes" && form.mentioned !== "no") errors.mentioned = "required";
  const mentioned = form.mentioned === "yes";

  // A place in the list exists only when we are named; one left over from «yes» is dropped.
  let position: number | null = null;
  if (mentioned && form.position.trim()) {
    position = /^\d{1,2}$/.test(form.position.trim()) ? Number(form.position) : 0;
    if (position < 1 || position > AI_LIMITS.maxPosition) errors.position = "invalid";
  }
  const competitors = parseCompetitors(form.competitors);
  if (competitors.length > AI_LIMITS.maxCompetitors) errors.competitors = "tooMany";
  else if (competitors.some((c) => chars(c) > AI_LIMITS.maxCompetitor)) errors.competitors = "tooLong";
  const excerpt = form.excerpt.trim();
  if (chars(excerpt) > AI_LIMITS.maxExcerpt) errors.excerpt = "tooLong";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      promptId: form.promptId,
      engine: form.engine as AiEngine,
      mentioned,
      position,
      competitors,
      excerpt: excerpt || null,
    },
  };
}

// ── The card on Metrics ──

/** One recorded answer. */
export interface AiAnswer {
  id: string;
  promptId: string;
  engine: AiEngine;
  /** The question as it was asked then. */
  question: string;
  mentioned: boolean;
  position: number | null;
  competitors: readonly string[];
  excerpt: string | null;
  /** ISO instant. */
  checkedAt: string;
  hasScreenshot: boolean;
}

/** The checks of one São Paulo month: the manual check is a monthly round (BACKEND §22.1). */
export interface AiRound {
  /** ISO instant of the round's newest answer. */
  lastCheckedAt: string;
  /** Every assistant, with how many questions it was asked and how often it named us. */
  engines: readonly { engine: AiEngine; mentions: number; answers: number }[];
  competitors: readonly { name: string; mentions: number }[];
  /** The answers the figures are made of, newest first. */
  answers: readonly AiAnswer[];
}

/**
 * A month's figures from its recorded answers, newest first. A question asked again to the same
 * assistant in the month replaces the earlier answer in the figures, so a repeat never counts twice.
 */
export function roundOf(answers: readonly AiAnswer[]): AiRound | null {
  const latest = new Map<string, AiAnswer>();
  for (const a of answers) {
    const key = `${a.engine}:${a.promptId}`;
    if (!latest.has(key)) latest.set(key, a);
  }
  const counted = [...latest.values()];
  if (counted.length === 0) return null;
  const companies = new Map<string, { name: string; mentions: number }>();
  for (const name of counted.flatMap((a) => a.competitors)) {
    const found = companies.get(companyKey(name)) ?? { name, mentions: 0 };
    found.mentions += 1;
    companies.set(companyKey(name), found);
  }
  return {
    lastCheckedAt: counted[0].checkedAt,
    engines: aiEngines.map((engine) => {
      const own = counted.filter((a) => a.engine === engine);
      return { engine, mentions: own.filter((a) => a.mentioned).length, answers: own.length };
    }),
    competitors: [...companies.values()].sort(
      (a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name, "pt-BR"),
    ),
    answers: counted,
  };
}

/** Mentions and answers of a round over every assistant. */
export function roundTotals(round: Pick<AiRound, "engines">): { mentions: number; answers: number } {
  return round.engines.reduce(
    (sum, e) => ({ mentions: sum.mentions + e.mentions, answers: sum.answers + e.answers }),
    { mentions: 0, answers: 0 },
  );
}

// ── Readiness checklist ──

/** What the owner marks by hand; Google reviews are counted by the panel (KR S3.1). */
export const aiReadinessItems = [
  "googleBusiness",
  "site",
  "bingPlaces",
  "appleBusiness",
  "sameDetails",
] as const;
export type AiReadinessItem = (typeof aiReadinessItems)[number];

/** The São Paulo day each item was marked done (ISO date); null while it is not. */
export type AiReadinessMarks = Record<AiReadinessItem, string | null>;

export const emptyReadiness: AiReadinessMarks = {
  googleBusiness: null,
  site: null,
  bingPlaces: null,
  appleBusiness: null,
  sameDetails: null,
};

export interface AiReadiness {
  marks: AiReadinessMarks;
  /** 5★ reviews of the key result, as Goals counts them; no target while no sprint has one. */
  reviews: { count: number; target: number | null };
}

/** A question the owner keeps, as Settings and the check form show it. */
export interface AiPrompt extends AiPromptValue {
  id: string;
  active: boolean;
  /** `updated_at` of the row the screen shows: an edit made from an older one is refused. */
  version: string;
}

/** Everything the card on Metrics shows. */
export interface AiVisibilityData {
  /** False in the demo, where nothing is saved. */
  onServer: boolean;
  /** The São Paulo day the page was loaded (ISO date). */
  today: string;
  /** Active questions, for the check form. */
  prompts: readonly AiPrompt[];
  /** The newest month with a check; null before the first one. */
  round: AiRound | null;
  /** The month with checks before it, for the trend. */
  previous: { lastCheckedAt: string; mentions: number; answers: number } | null;
  readiness: AiReadiness;
}

/**
 * The questions still to ask an assistant this month, in the list's order: the round on the screen
 * may be an earlier month's.
 */
export function questionsLeft(
  { prompts, round, today }: Pick<AiVisibilityData, "prompts" | "round" | "today">,
  engine: AiEngine,
): AiPrompt[] {
  const asked = new Set(
    round?.answers
      .filter((a) => a.engine === engine && localDateOf(a.checkedAt).slice(0, 7) === today.slice(0, 7))
      .map((a) => a.promptId),
  );
  return prompts.filter((p) => !asked.has(p.id));
}

export type AiReadinessRow = { id: AiReadinessItem; done: string | null } | { id: "reviews"; done: boolean };

/** The checklist in the card's order; reviews are done when the key result's target is reached. */
export function readinessRows({ marks, reviews }: AiReadiness): AiReadinessRow[] {
  const item = (id: AiReadinessItem): AiReadinessRow => ({ id, done: marks[id] });
  return [
    item("googleBusiness"),
    item("site"),
    { id: "reviews", done: reviews.target !== null && reviews.count >= reviews.target },
    item("bingPlaces"),
    item("appleBusiness"),
    item("sameDetails"),
  ];
}
