"use client";

import { useSyncExternalStore } from "react";
import type { Partner } from "@/demo/partners";

const KEY = "cp:partners:added";
const EMPTY: readonly Partner[] = [];
const listeners = new Set<() => void>();
let cache: { raw: string | null; added: readonly Partner[] } = { raw: null, added: EMPTY };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): readonly Partner[] {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let added: readonly Partner[] = EMPTY;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) added = parsed as Partner[];
    } catch {
      added = EMPTY;
    }
    cache = { raw, added };
  }
  return cache.added;
}

/**
 * Partners loaded on the server plus the ones added with "+ Партнёр".
 * Prototype only: added partners stay in this browser until the partner
 * service writes the `partners` table (A-30 review list).
 */
export function usePartners(seed: readonly Partner[]): {
  partners: readonly Partner[];
  add: (partner: Partner) => void;
} {
  const added = useSyncExternalStore(subscribe, read, () => EMPTY);
  const add = (partner: Partner) => {
    window.localStorage.setItem(KEY, JSON.stringify([...read(), partner]));
    listeners.forEach((l) => l());
  };
  return { partners: [...seed, ...added], add };
}
