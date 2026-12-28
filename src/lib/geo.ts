/**
 * Where a client lives, as a point on the map (MAP-1): reading a point typed
 * or pasted by the office, and naming one in a Google Maps link. Nothing here
 * calls a service: a client's address is never sent anywhere to be looked up.
 */

export interface GeoPoint {
  lat: number;
  lng: number;
}

/** A box around Brazil: a point outside it is a typing mistake (often latitude and longitude swapped). */
const BRAZIL = { south: -34, north: 5.5, west: -74, east: -28.5 } as const;

/** Six decimals are about 10 cm: more says nothing about a front door. */
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** A point in Brazil with finite coordinates. */
export function isGeoPoint(value: unknown): value is GeoPoint {
  if (typeof value !== "object" || value === null) return false;
  const { lat, lng } = value as Record<string, unknown>;
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    lat >= BRAZIL.south &&
    lat <= BRAZIL.north &&
    lng >= BRAZIL.west &&
    lng <= BRAZIL.east
  );
}

export const roundPoint = ({ lat, lng }: GeoPoint): GeoPoint => ({ lat: round(lat), lng: round(lng) });

export const samePoint = (a: GeoPoint | null, b: GeoPoint | null): boolean =>
  a === b || (a !== null && b !== null && a.lat === b.lat && a.lng === b.lng);

/** "-26.918912, -49.066145", as Google Maps copies and reads it. */
export const pointText = ({ lat, lng }: GeoPoint): string => `${lat}, ${lng}`;

/**
 * - `invalid`: neither two coordinates nor a link.
 * - `link`: a map link that does not say the place's coordinates (a short
 *   link, or one that only knows where the map was scrolled to).
 * - `outside`: coordinates outside Brazil.
 */
export type PointError = "invalid" | "link" | "outside";

const NUMBER = String.raw`[-−]?\d{1,3}(?:\.\d+)?`;
/** «-26.9189, -49.0661», with or without brackets. */
const WITH_POINTS = new RegExp(String.raw`^\(?\s*(${NUMBER})\s*(?:[,;]\s*|\s+)(${NUMBER})\s*\)?$`);
/** «-26,9189; -49,0661»: decimal commas, so the two numbers need another divider. */
const WITH_COMMAS = /^\(?\s*([-−]?\d{1,3},\d+)\s*(?:[;,]\s+|;|\s+)([-−]?\d{1,3},\d+)\s*\)?$/;
/** The place's own coordinates in a Google Maps address: `!3d-26.9189!4d-49.0661`. */
const LINK_PLACE = new RegExp(String.raw`!3d(${NUMBER})!4d(${NUMBER})`, "g");
/** Coordinates given as the place: `?q=`, `&query=`, `&destination=`, `&ll=`, `&daddr=`, `geo:`. */
const LINK_QUERY = new RegExp(
  String.raw`(?:[?&](?:q|query|destination|daddr|ll)=(?:loc:)?|^geo:)(${NUMBER})\s*,\s*\+?(${NUMBER})(?![\d.])`,
  "i",
);

const toNumber = (text: string) => Number(text.replace("−", "-").replace(",", "."));

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** What was typed or pasted → a point; an empty field is no point. */
export function parsePoint(
  input: string,
): { ok: true; point: GeoPoint | null } | { ok: false; error: PointError } {
  const text = input.trim();
  if (!text) return { ok: true, point: null };
  let found: [string, string] | null = null;
  if (/^(?:https?:\/\/|geo:|www\.|maps\.|google\.|goo\.gl)/i.test(text)) {
    const link = decoded(text);
    const place = [...link.matchAll(LINK_PLACE)].at(-1) ?? LINK_QUERY.exec(link);
    if (!place) return { ok: false, error: "link" };
    found = [place[1]!, place[2]!];
  } else {
    const typed = WITH_POINTS.exec(text) ?? WITH_COMMAS.exec(text);
    if (!typed) return { ok: false, error: "invalid" };
    found = [typed[1]!, typed[2]!];
  }
  const point = { lat: toNumber(found[0]), lng: toNumber(found[1]) };
  return isGeoPoint(point) ? { ok: true, point: roundPoint(point) } : { ok: false, error: "outside" };
}
