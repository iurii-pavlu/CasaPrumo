"use client";

import { useSyncExternalStore } from "react";
import { defaultCompanySettings, readStoredSettings, type CompanySettings } from "./company-logic";
import { useServerCompanySettings } from "./company-settings-context";

const KEY = "cp:company-settings";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: CompanySettings } = { raw: null, value: defaultCompanySettings };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Same object while the stored text is the same, as useSyncExternalStore requires. */
function read(): CompanySettings {
  const raw = window.localStorage.getItem(KEY);
  if (raw === cache.raw) return cache.value;
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  cache = { raw, value: raw ? readStoredSettings(parsed) : defaultCompanySettings };
  return cache.value;
}

/**
 * Company settings (target ticket, quote modifiers and validity, travel per
 * city): one value that Settings → Компания writes and the quote, its PDF
 * and Metrics read. With the database (B-06c) the page hands down the
 * `settings` rows in force (`CompanySettingsProvider`) and the setter only
 * shows what the server saved; in the demo the value stays on this device.
 * Write only what a save returned, so the owner check stays in one place.
 */
export function useCompanySettings(): [CompanySettings, (next: CompanySettings) => void] {
  const server = useServerCompanySettings();
  const device = useSyncExternalStore(subscribe, read, () => defaultCompanySettings);
  if (server) return server;
  const settings = device;
  const set = (next: CompanySettings) => {
    window.localStorage.setItem(KEY, JSON.stringify(next));
    listeners.forEach((l) => l());
  };
  return [settings, set];
}
