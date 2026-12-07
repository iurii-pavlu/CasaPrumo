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

function isActiveCity(value: string | null): value is CityId {
  return cities.some((c) => c.id === value && c.status === "active");
}

function read(): CityFilter {
  const value = window.localStorage.getItem(KEY);
  return isActiveCity(value) ? value : "all";
}

/**
 * City filter from the tabs under the top bar. Global across sections and
 * remembered on this device (docs/03_screens.md §4.1).
 */
export function useCityFilter(): [CityFilter, (city: CityFilter) => void] {
  const city = useSyncExternalStore(subscribe, read, () => "all" as CityFilter);
  const setCity = (next: CityFilter) => {
    window.localStorage.setItem(KEY, next);
    listeners.forEach((l) => l());
  };
  return [city, setCity];
}
