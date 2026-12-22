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
 * Partners loaded on the server plus, in the demo, the ones added with
 * "+ Партнёр" in this browser. With the database (`local: false`) the server's
 * list is the whole truth: anything a demo session left in this browser's
 * storage is ignored, so it never shows up as a real partner (B-42b).
 */
export function usePartners(
  seed: readonly Partner[],
  { local }: { local: boolean },
): {
  partners: readonly Partner[];
  add: (partner: Partner) => void;
} {
  const stored = useSyncExternalStore(subscribe, read, () => EMPTY);
  const added = local ? stored : EMPTY;
  const add = (partner: Partner) => {
    if (!local) return;
    window.localStorage.setItem(KEY, JSON.stringify([...read(), partner]));
    listeners.forEach((l) => l());
  };
  return { partners: [...seed, ...added], add };
}
