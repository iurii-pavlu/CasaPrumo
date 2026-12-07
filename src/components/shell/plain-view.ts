"use client";

import { useSyncExternalStore } from "react";

const KEY = "cp:plain-view";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Plain view (no map background), remembered on this device. */
export function usePlainView(): [boolean, () => void] {
  const on = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(KEY) === "1",
    () => false,
  );
  const toggle = () => {
    window.localStorage.setItem(KEY, on ? "0" : "1");
    listeners.forEach((l) => l());
  };
  return [on, toggle];
}
