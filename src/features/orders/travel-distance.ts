/** The order's distance field (B-49b): parsing the km and the Google Maps link. */
import type { Locale } from "@/i18n/config";
import { FUEL_LIMITS } from "@/lib/fuel";

/** «12,4» or «12.4» km → metres; null for an empty field; undefined when it is not a distance. */
export function parseKm(text: string): number | null | undefined {
  const t = text.trim().replace(",", ".");
  if (t === "") return null;
  if (!/^\d{1,4}(\.\d)?$/.test(t)) return undefined;
  const metres = Math.round(Number(t) * 1000);
  return metres > FUEL_LIMITS.maxDistanceM ? undefined : metres;
}

/**
 * Once the order is paid only the owner changes its distance (BACKEND §4.5):
 * the nightly margin recompute reads it again, so the manager sees it read-only.
 */
export const distanceReadOnly = (role: string, paid: boolean) => paid && role !== "owner";

export const kmText = (metres: number, locale: Locale) =>
  (metres / 1000).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A Google Maps route from the origin to the client (no API, nothing paid): the manager reads the km there. */
export function mapsRouteUrl(origin: string, destination: string | null): string {
  const params = new URLSearchParams({ api: "1", origin, travelmode: "driving" });
  if (destination) params.set("destination", destination);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
