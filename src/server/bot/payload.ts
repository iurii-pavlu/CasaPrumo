/**
 * What ManyChat sends to `POST /api/webhooks/manychat` (docs/BACKEND.md §21,
 * C-09), checked and read. Pure.
 *
 * ManyChat's External Request sends a JSON body that the flow's author writes,
 * with the contact's fields put in as variables, and any headers they add
 * (help.manychat.com, «Dev Tools»). So the body is ours, the same at every
 * step (`fixtures/`):
 *
 *   { "event", "step", "contact_id", "ig_username", "first_name", "city",
 *     "district", "service", "photo_url", "timestamp" }
 *
 * UNVERIFIED until ManyChat Pro is connected (marked in BACKEND §21): what an
 * empty variable turns into, the exact format of its time fields, the form
 * and life of a photo link, whether a failed call is ever repeated. The
 * reading is therefore lenient about them: an odd optional value is dropped,
 * never a reason to lose the step.
 */
import { cutText } from "@/server/audit/mask";
import type * as schema from "@/db/schema";

export type BotEvent = (typeof schema.botEvent.enumValues)[number];

const EVENTS: readonly BotEvent[] = ["started", "step", "wa_clicked", "human_requested", "out_of_area"];

/** A larger body is refused before parsing. */
export const MAX_BOT_BODY_BYTES = 64 * 1024;

/** One reported step. */
export interface BotDelivery {
  event: BotEvent;
  step: string;
  contactId: string;
  igUsername: string | null;
  firstName: string | null;
  city: string | null;
  district: string | null;
  service: string | null;
  photoUrl: string | null;
  /** When it happened; the time of receipt when ManyChat sent none that makes sense. */
  at: Date;
}

export type ParsedBotDelivery = { ok: true; value: BotDelivery } | { ok: false; reason: string };

/** A variable ManyChat left as written, `{{city}}`, counts as empty. */
const PLACEHOLDER = /^\{\{[^{}]*\}\}$/;
const CONTACT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STEP = /^[a-z0-9_]{1,40}$/;

/** A short text on one line, or null: no control characters, no broken characters, cut to `max`. */
function textOf(value: unknown, max: number): string | null {
  const raw = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof raw !== "string") return null;
  const clean = cutText(raw.replace(/[\p{Cc}\s]+/gu, " ").trim(), max).trim();
  return clean === "" || PLACEHOLDER.test(clean) ? null : clean;
}

function photoOf(value: unknown): string | null {
  // Cutting a link would break it: a longer one is dropped.
  const text = textOf(value, 2049);
  if (!text || text.length > 2048 || !text.startsWith("https://")) return null;
  return URL.canParse(text) ? text : null;
}

const DAY_MS = 86_400_000;
/** An event may be dated this far back; anything older is a field that was not filled at this step. */
const MAX_AGE_MS = 7 * DAY_MS;
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * ManyChat's time of the event: ISO 8601 with a zone, the same without one
 * (Instagram contacts have no time zone in ManyChat, their times are UTC), or
 * Unix seconds. Missing, unreadable, in the future or older than 7 days: the
 * time of receipt.
 */
export function eventTime(value: unknown, receivedAt: Date): Date {
  const text = textOf(value, 40);
  let ms = NaN;
  if (text && /^\d{10}$/.test(text)) ms = Number(text) * 1000;
  else if (text) {
    const m = LOCAL_TIME.exec(text);
    if (m) ms = Date.parse(`${m[1]}T${m[2]}${m[3] ?? "Z"}`);
  }
  const age = receivedAt.getTime() - ms;
  return Number.isNaN(age) || age < 0 || age > MAX_AGE_MS ? receivedAt : new Date(ms);
}

const refused = (reason: string): ParsedBotDelivery => ({ ok: false, reason });

/** Reads a delivery's body. Only the event, the contact and a `step` event's step are required. */
export function parseBotDelivery(body: string, receivedAt: Date): ParsedBotDelivery {
  if (Buffer.byteLength(body, "utf8") > MAX_BOT_BODY_BYTES) return refused("too_large");
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return refused("not_json");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return refused("not_an_object");
  const raw = json as Record<string, unknown>;

  const event = EVENTS.find((e) => e === textOf(raw.event, 40)?.toLowerCase());
  if (!event) return refused("event");
  const contactId = textOf(raw.contact_id, 65);
  if (!contactId || !CONTACT_ID.test(contactId)) return refused("contact_id");
  const given = textOf(raw.step, 41)?.toLowerCase() ?? null;
  if (event === "step" && !given) return refused("step");
  const step = given ?? event;
  if (!STEP.test(step)) return refused("step");

  return {
    ok: true,
    value: {
      event,
      step,
      contactId,
      igUsername: textOf(raw.ig_username, 60)?.replace(/^@/, "") || null,
      firstName: textOf(raw.first_name, 80),
      city: textOf(raw.city, 80),
      district: textOf(raw.district, 120),
      service: textOf(raw.service, 120),
      photoUrl: photoOf(raw.photo_url),
      at: eventTime(raw.timestamp, receivedAt),
    },
  };
}

/** Lower case, no accents, letters and digits only: «Balneário Camboriú» → `balneariocamboriu`. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** Our city behind the button's text: by its name, slug or short code (BC); null for any other. */
export function cityOf<T extends { code: string; slug: string; name: string }>(
  text: string | null,
  cities: readonly T[],
): T | null {
  const wanted = text ? plain(text) : "";
  if (!wanted) return null;
  return cities.find((c) => [c.name, c.slug, c.code].some((known) => plain(known) === wanted)) ?? null;
}
