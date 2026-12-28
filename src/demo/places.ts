/**
 * Points on the map for the demo's visits (MAP-1, MAP-2), by order number:
 * invented spots in the right district, never a real client's door (LGPD).
 * #0137 has none on purpose: the office has not entered every point.
 */
import type { GeoPoint } from "@/lib/geo";

export const demoPoints: Readonly<Record<string, GeoPoint | undefined>> = {
  // Balneário Camboriú
  "#0147": { lat: -26.9912, lng: -48.6349 },
  "#0148": { lat: -26.9746, lng: -48.6371 },
  "#0149": { lat: -26.9718, lng: -48.6489 },
  "#0132": { lat: -26.9948, lng: -48.6336 },
  "#0133": { lat: -26.9768, lng: -48.6352 },
  "#0145": { lat: -27.0049, lng: -48.6262 },
  "#0146": { lat: -26.9889, lng: -48.6357 },
  "#0140": { lat: -26.9838, lng: -48.6474 },
  "#0141": { lat: -27.0022, lng: -48.6289 },
  // Blumenau
  "#0134": { lat: -26.9086, lng: -49.0779 },
  "#0135": { lat: -26.9441, lng: -49.0657 },
  "#0136": { lat: -26.8957, lng: -49.0838 },
};
