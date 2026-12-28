/**
 * Where a client is (MAP-1, docs/BACKEND.md §4.1): street, building, district,
 * the building's access and the point on the map. One set of rules for the
 * sheet and the server.
 */
import type { AccessStatus } from "@/demo/types";
import {
  isGeoPoint,
  parsePoint,
  pointText,
  roundPoint,
  samePoint,
  type GeoPoint,
  type PointError,
} from "@/lib/geo";

export interface ClientPlace {
  /** Street and number: «Rua XV de Novembro, 100». */
  address: string | null;
  /** Building and flat: «Ed. Mar Azul, apto 1204». */
  condo: string | null;
  district: string | null;
  /** May the installer get in: agreed with the building, not yet, or a house. Null: nobody asked. */
  accessStatus: AccessStatus | null;
  point: GeoPoint | null;
}

export const accessStatuses: readonly AccessStatus[] = ["pending", "cleared", "house"];

export const PLACE_MAX = { address: 160, condo: 120, district: 80 } as const;

export type PlaceTextField = keyof typeof PLACE_MAX;
export const placeTextFields: readonly PlaceTextField[] = ["address", "condo", "district"];

export type PlaceErrors = Partial<
  Record<PlaceTextField, "long"> & { accessStatus: "unknown"; point: PointError }
>;

/** The fields of the sheet as typed. */
export interface PlaceForm {
  address: string;
  condo: string;
  district: string;
  accessStatus: AccessStatus | null;
  /** Coordinates or a Google Maps link. */
  point: string;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Trims the texts and checks them again with the point (the server's rule). */
export function parsePlace(
  draft: Record<PlaceTextField, string | null> & { accessStatus: string | null; point: unknown },
): { ok: true; value: ClientPlace } | { ok: false; errors: PlaceErrors } {
  const errors: PlaceErrors = {};
  const value: ClientPlace = {
    address: null,
    condo: null,
    district: null,
    accessStatus: null,
    point: null,
  };
  for (const field of placeTextFields) {
    const text = oneLine(draft[field] ?? "");
    if (text.length > PLACE_MAX[field]) errors[field] = "long";
    value[field] = text || null;
  }
  if (draft.accessStatus !== null) {
    const known = accessStatuses.find((status) => status === draft.accessStatus);
    if (known) value.accessStatus = known;
    else errors.accessStatus = "unknown";
  }
  if (draft.point !== null) {
    if (isGeoPoint(draft.point)) value.point = roundPoint(draft.point);
    else errors.point = "outside";
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/** The sheet's own check: the point as typed, then the same rules. */
export function parsePlaceForm(
  form: PlaceForm,
): { ok: true; value: ClientPlace } | { ok: false; errors: PlaceErrors } {
  const point = parsePoint(form.point);
  const rest = parsePlace({ ...form, point: point.ok ? point.point : null });
  if (point.ok) return rest;
  return { ok: false, errors: { ...(rest.ok ? {} : rest.errors), point: point.error } };
}

export type PlaceField = keyof ClientPlace;

/** The fields that differ, for the journal (names only, never the address itself). */
export function changedPlaceFields(before: ClientPlace, after: ClientPlace): PlaceField[] {
  const changed: PlaceField[] = placeTextFields.filter((f) => before[f] !== after[f]);
  if (before.accessStatus !== after.accessStatus) changed.push("accessStatus");
  if (!samePoint(before.point, after.point)) changed.push("point");
  return changed;
}

/** One line for a card: «Ed. Mar Azul, apto 1204 · Rua 1500, 320»; empty when nothing is known. */
export const placeLine = (place: Pick<ClientPlace, "address" | "condo">): string =>
  [place.condo, place.address].filter(Boolean).join(" · ");

/** The flat says nothing about where the building is, and nobody but us needs it. */
const withoutFlat = (condo: string) =>
  condo.replace(/[,\s]+(?:(?:apto|apt|ap|apartamento)\b|(?:sala|casa)\s+\d).*$/i, "").trim();

/**
 * Where the place is, as Google Maps reads it: the point when there is one,
 * else the street (or the building) with district and city. Null when neither
 * is known. The flat and the client's name are never in it.
 */
export function mapsTarget(
  place: Partial<Pick<ClientPlace, "address" | "condo" | "district" | "point">>,
  city: string,
): string | null {
  if (place.point) return pointText(place.point).replace(" ", "");
  const where = place.address?.trim() || withoutFlat(place.condo ?? "");
  if (!where) return null;
  return [where, place.district?.trim(), city, "SC"].filter(Boolean).join(", ");
}

/** The place on Google Maps, opened by the person; null when there is nothing to look for. */
export function mapsSearchUrl(place: Parameters<typeof mapsTarget>[0], city: string): string | null {
  const query = mapsTarget(place, city);
  if (!query) return null;
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query }).toString()}`;
}
