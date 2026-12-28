/**
 * A day's visits as a route (MAP-2): the Google Maps links that hand it to the
 * navigator, and how the visits sit on the map. Pure rules, shared by the
 * installer's phone and the owner's map.
 */
import { samePoint, type GeoPoint } from "./geo";

/**
 * Google Maps takes at most three stops between start and end from a phone's
 * browser (nine elsewhere), so one link holds four visits; a longer day is
 * several links. https://developers.google.com/maps/documentation/urls/get-started
 */
export const STOPS_PER_LINK = 4;
/** Google refuses addresses over 2,048 characters. */
const LINK_MAX = 2048;

export interface RouteTarget {
  id: string;
  /** What the navigator looks for: "lat,lng" or the street with the city (`mapsTarget`). */
  target: string;
}

export interface RouteLink {
  href: string;
  /** The visits it drives to, in order. */
  ids: string[];
}

function linkOf(stops: readonly RouteTarget[]): RouteLink {
  const params = new URLSearchParams({ api: "1", travelmode: "driving", dir_action: "navigate" });
  const between = stops.slice(0, -1).map((s) => s.target.replaceAll("|", " "));
  if (between.length > 0) params.set("waypoints", between.join("|"));
  params.set("destination", stops.at(-1)!.target);
  return {
    href: `https://www.google.com/maps/dir/?${params.toString()}`,
    ids: stops.map((s) => s.id),
  };
}

/**
 * The visits as Google Maps routes, in the order given. No start is named, so
 * the phone starts from where it is; the next link then starts at the last
 * visit of the one before.
 */
export function routeLinks(stops: readonly RouteTarget[]): RouteLink[] {
  const links: RouteLink[] = [];
  let leg: RouteTarget[] = [];
  for (const stop of stops) {
    const longer = [...leg, stop];
    if (leg.length > 0 && (longer.length > STOPS_PER_LINK || linkOf(longer).href.length > LINK_MAX)) {
      links.push(linkOf(leg));
      leg = [stop];
    } else leg = longer;
  }
  if (leg.length > 0) links.push(linkOf(leg));
  return links;
}

/** «1–4» or «5»: which visits of the day a link drives to. */
export function linkRange(link: RouteLink, numberOf: (id: string) => number): string {
  const numbers = link.ids.map(numberOf);
  const first = numbers[0]!;
  const last = numbers.at(-1)!;
  // Visits in between may be missing (done, no address): then every number is named.
  const whole = numbers.every((n, i) => n === first + i);
  if (numbers.length === 1) return String(first);
  return whole ? `${first}–${last}` : numbers.join(", ");
}

/** Pin colours with white numbers (AA contrast); an installer keeps one colour on the map and in the list. */
export const PIN_COLORS = ["#1f5fae", "#b42318", "#1c7a4c", "#8a5200", "#6b3fa0", "#0f6b78"] as const;
export const pinColor = (index: number): string => PIN_COLORS[index % PIN_COLORS.length]!;

/** Pixels to shift each pin to the right, so visits in one building do not hide each other. */
export function pinShifts(points: readonly GeoPoint[], width: number): number[] {
  return points.map((point, i) => {
    const same = points.flatMap((p, j) => (samePoint(p, point) ? [j] : []));
    return Math.round((same.indexOf(i) - (same.length - 1) / 2) * width);
  });
}
