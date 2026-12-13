"use client";

import { useSyncExternalStore } from "react";
import type { DraftDecision, DraftDecisions } from "./planner-logic";

const KEY = "cp:planner:decisions";
const EMPTY: DraftDecisions = {};
const listeners = new Set<() => void>();
let cache: { raw: string | null; decisions: DraftDecisions } = { raw: null, decisions: EMPTY };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): DraftDecisions {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let decisions: DraftDecisions = EMPTY;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        decisions = parsed as DraftDecisions;
    } catch {
      decisions = EMPTY;
    }
    cache = { raw, decisions };
  }
  return cache.decisions;
}

function write(next: DraftDecisions) {
  window.localStorage.setItem(KEY, JSON.stringify(next));
  listeners.forEach((l) => l());
}

/**
 * The owner's decisions on this week's Planner drafts, shared by the plan
 * screen (S-02) and Goals (S-01). Prototype only: they stay in this browser;
 * Phase B sets `ai_drafts.status` and `approved_by`, creates `tasks` with
 * source `planner_draft` and writes an approve/reject audit event in the same
 * transaction (docs/BACKEND.md §2, §3).
 */
export function usePlannerDecisions(): {
  decisions: DraftDecisions;
  set: (id: string, decision: DraftDecision) => void;
  replace: (next: DraftDecisions) => void;
} {
  const decisions = useSyncExternalStore(subscribe, read, () => EMPTY);
  return {
    decisions,
    set: (id, decision) => write({ ...read(), [id]: decision }),
    replace: write,
  };
}
