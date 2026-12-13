"use client";

import { useSyncExternalStore } from "react";
import { activePriceStep, priceSteps, type PriceStepId } from "@/demo/pricing";

/** Steps the owner can make the week's step; B2B prices apply by client, not by week. */
export type WeeklyStepId = Exclude<PriceStepId, "b2b">;
export const weeklySteps = Object.keys(priceSteps) as WeeklyStepId[];

const KEY = "cp:price-step";
const listeners = new Set<() => void>();
const fallback = activePriceStep as WeeklyStepId;

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): WeeklyStepId {
  const value = window.localStorage.getItem(KEY);
  return (weeklySteps as string[]).includes(value ?? "") ? (value as WeeklyStepId) : fallback;
}

/**
 * Price step of the week (`price_steps.active_from/active_to`, docs/BACKEND.md
 * §2). Chosen by the owner on Orders → Тест цен; new quotes of B2C clients
 * are priced at it. Phase A keeps it on this device.
 */
export function useActivePriceStep(): [WeeklyStepId, (step: WeeklyStepId) => void] {
  const step = useSyncExternalStore(subscribe, read, () => fallback);
  const setStep = (next: WeeklyStepId) => {
    window.localStorage.setItem(KEY, next);
    listeners.forEach((l) => l());
  };
  return [step, setStep];
}
