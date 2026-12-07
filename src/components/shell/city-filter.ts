"use client";

import { useSyncExternalStore } from "react";
import { cities } from "@/demo/company";
import type { CityId } from "@/demo/types";

export type CityFilter = CityId | "all";

const KEY = "cp:city";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): CityFilter {
  const value = window.localStorage.getItem(KEY);
  return cities.some((c) => c.id === value && c.status === "active") ? (value as CityId) : "all";
}

/**
 * City selected in the city tabs. Global across sections and remembered on
 * this device (docs/03_screens.md §4.1); screens filter their lists by it.
 */
export function useCityFilter(): [CityFilter, (city: CityFilter) => void] {
  const city = useSyncExternalStore(subscribe, read, () => "all" as CityFilter);
  const setCity = (next: CityFilter) => {
    window.localStorage.setItem(KEY, next);
    listeners.forEach((l) => l());
  };
  return [city, setCity];
}

/** True when an item of `cityId` passes the filter. */
export function inCity(filter: CityFilter, cityId: CityId): boolean {
  return filter === "all" || filter === cityId;
}
