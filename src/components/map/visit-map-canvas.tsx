"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import {
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  type GeoJSONSource,
  type LngLatLike,
} from "maplibre-gl";
import { useEffect, useEffectEvent, useRef } from "react";
import type { GeoPoint } from "@/lib/geo";
import { cn } from "@/lib/utils";
import { pinShifts } from "@/lib/visit-route";

/** Free tiles from OpenStreetMap data: no key, no account, no guarantee (docs/adr/0017-map.md). */
const STYLE_URL = "https://tiles.openfreemap.org/styles/bright";
/** A map without its style by then is shown as not loaded. */
const STYLE_TIMEOUT_MS = 15_000;
/** Between Blumenau and Balneário Camboriú: what a day without points shows. */
const HOME: LngLatLike = [-48.87, -26.95];
const PIN_PX = 30;
const LINES = "visit-lines";

export interface MapPin {
  id: string;
  point: GeoPoint;
  /** The visit's number in the day. */
  label: string;
  color: string;
  /** Read by a screen reader and shown on hover. */
  title: string;
  /** A finished visit. */
  faded?: boolean;
}

/** The order of the visits, drawn straight from one to the next: not the road. */
export interface MapLine {
  color: string;
  points: readonly GeoPoint[];
}

export interface VisitMapCanvasProps {
  pins: readonly MapPin[];
  lines: readonly MapLine[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onFail: () => void;
  labels: { title: string; zoomIn: string; zoomOut: string; credits: string };
}

const lineData = (lines: readonly MapLine[]) => ({
  type: "FeatureCollection" as const,
  features: lines
    .filter((line) => line.points.length > 1)
    .map((line) => ({
      type: "Feature" as const,
      properties: { color: line.color },
      geometry: { type: "LineString" as const, coordinates: line.points.map((p) => [p.lng, p.lat]) },
    })),
});

/** The MapLibre part of `VisitMap`, in its own file so that the library loads on demand. */
export function VisitMapCanvas({ pins, lines, selectedId, onSelect, onFail, labels }: VisitMapCanvasProps) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styled = useRef(false);
  const fail = useEffectEvent(onFail);
  const select = useEffectEvent((id: string) => onSelect?.(id));
  const { title, zoomIn, zoomOut, credits } = labels;

  useEffect(() => {
    if (!box.current) return;
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: box.current,
        style: STYLE_URL,
        center: HOME,
        zoom: 9,
        maxZoom: 18,
        attributionControl: { compact: true },
        // Flat and north up: a route is read, not flown over.
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        locale: {
          "Map.Title": title,
          "NavigationControl.ZoomIn": zoomIn,
          "NavigationControl.ZoomOut": zoomOut,
          "AttributionControl.ToggleAttribution": credits,
        },
      });
    } catch {
      // No WebGL on this device.
      fail();
      return;
    }
    mapRef.current = map;
    styled.current = false;
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const timer = setTimeout(() => fail(), STYLE_TIMEOUT_MS);
    map.once("style.load", () => {
      clearTimeout(timer);
      styled.current = true;
    });
    // Without the style there is no map. A single tile that fails later leaves only a grey square.
    map.on("error", () => {
      if (!styled.current) fail();
    });
    return () => {
      clearTimeout(timer);
      mapRef.current = null;
      map.remove();
    };
  }, [title, zoomIn, zoomOut, credits]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const shifts = pinShifts(
      pins.map((p) => p.point),
      PIN_PX + 2,
    );
    const markers = pins.map((pin, i) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = pin.label;
      element.title = pin.title;
      element.setAttribute("aria-label", pin.title);
      element.dataset.testid = "map-pin";
      element.dataset.pin = pin.id;
      element.style.backgroundColor = pin.color;
      element.className = cn(
        "flex size-[30px] cursor-pointer items-center justify-center rounded-full border-2 border-white text-[13px] font-bold text-white shadow-md",
        "aria-pressed:z-10 aria-pressed:ring-[3px] aria-pressed:ring-ink",
        pin.faded && "opacity-60",
      );
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        select(pin.id);
      });
      return new Marker({ element, offset: [shifts[i]!, 0] }).setLngLat(pin.point).addTo(map);
    });
    if (pins.length > 0) {
      const bounds = new LngLatBounds();
      for (const pin of pins) bounds.extend(pin.point);
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 0 });
    }
    return () => markers.forEach((marker) => marker.remove());
  }, [pins, title, zoomIn, zoomOut, credits]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const draw = () => {
      const source = map.getSource<GeoJSONSource>(LINES);
      if (source) {
        source.setData(lineData(lines));
        return;
      }
      map.addSource(LINES, { type: "geojson", data: lineData(lines) });
      map.addLayer({
        id: LINES,
        type: "line",
        source: LINES,
        paint: { "line-color": ["get", "color"], "line-width": 3, "line-dasharray": [1.5, 1.5] },
      });
    };
    if (styled.current) {
      draw();
      return;
    }
    map.once("style.load", draw);
    return () => {
      map.off("style.load", draw);
    };
  }, [lines, title, zoomIn, zoomOut, credits]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const pin of box.current?.querySelectorAll<HTMLElement>("[data-pin]") ?? [])
      pin.setAttribute("aria-pressed", String(pin.dataset.pin === selectedId));
    const chosen = pins.find((p) => p.id === selectedId);
    if (chosen && !map.getBounds().contains(chosen.point)) map.easeTo({ center: chosen.point });
  }, [selectedId, pins, title, zoomIn, zoomOut, credits]);

  return <div ref={box} className="h-full w-full" data-testid="visit-map-canvas" />;
}
