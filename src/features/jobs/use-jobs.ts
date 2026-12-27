"use client";

import { useSyncExternalStore } from "react";
import type { ScheduledJob } from "@/demo/jobs";
import { useJobsData } from "./jobs-context";
import { applyMoves, type JobMove, type JobMoves } from "./logic";

const KEY = "cp:jobs:moves";
const EMPTY: JobMoves = {};
const listeners = new Set<() => void>();
let cache: { raw: string | null; moves: JobMoves } = { raw: null, moves: EMPTY };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): JobMoves {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let moves: JobMoves = EMPTY;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object") moves = parsed as JobMoves;
    } catch {
      moves = EMPTY;
    }
    cache = { raw, moves };
  }
  return cache.moves;
}

/**
 * The week's jobs (from `JobsDataProvider`) with the owner's moves and
 * reassignments. In the demo moves stay in this browser; with the database
 * the server saves them (B1b, `rescheduleVisitAction`, `changeTeamAction`).
 */
export function useJobs(): { jobs: ScheduledJob[]; move: (id: string, to: JobMove) => void } {
  const moves = useSyncExternalStore(subscribe, read, () => EMPTY);
  const { jobs: base, source } = useJobsData();
  // With the database the server keeps moves and reassignments (B1b); this browser keeps none.
  if (source === "db") return { jobs: [...base], move: () => {} };
  const jobs = applyMoves(base, moves);
  const move = (id: string, to: JobMove) => {
    window.localStorage.setItem(KEY, JSON.stringify({ ...read(), [id]: to }));
    listeners.forEach((l) => l());
  };
  return { jobs, move };
}
