"use client";

import { useSyncExternalStore } from "react";
import { formatClock } from "@/lib/dates";

function subscribe(onChange: () => void) {
  const id = window.setInterval(onChange, 15_000);
  return () => window.clearInterval(id);
}

/** Current HH:mm in São Paulo; null during server render to avoid a hydration mismatch. */
export function useClock(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => formatClock(new Date()),
    () => null,
  );
}
