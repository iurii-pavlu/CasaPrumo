"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { QuoteDraft } from "./model";

const listeners = new Set<() => void>();
const keyFor = (id: string) => `cp:quote-draft:${id}`;

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * "Сохранить черновик" in Phase A: the draft is kept on this device only
 * (Phase B saves it to `quotes`). The PDF preview reads the same draft.
 */
export function useSavedDraft(id: string): [QuoteDraft | null, (draft: QuoteDraft) => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(keyFor(id)),
    () => null,
  );
  const draft = useMemo(() => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as QuoteDraft;
    } catch {
      return null;
    }
  }, [raw]);
  const save = (next: QuoteDraft) => {
    window.localStorage.setItem(keyFor(id), JSON.stringify(next));
    listeners.forEach((l) => l());
  };
  return [draft, save];
}
