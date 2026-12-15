"use client";

import { useSyncExternalStore } from "react";
import { stepsInForce, type WeeklyStepId } from "./price-list";
import { usePriceList } from "./price-list-context";

export type { WeeklyStepId } from "./price-list";

const KEY = "cp:price-step";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * Price step of the week (`price_steps.active_from/active_to`, docs/BACKEND.md
 * §2). Chosen by the owner on Orders → Тест цен; new quotes of B2C clients
 * are priced at it. The choice is kept on this device; a step that is not in
 * force in the price list falls back to the list's default.
 */
export function useActivePriceStep(): [WeeklyStepId, (step: WeeklyStepId) => void] {
  const list = usePriceList();
  const inForce = stepsInForce(list);
  const fallback: WeeklyStepId = inForce.includes(list.defaultStep)
    ? list.defaultStep
    : (inForce[0] ?? "base");
  const read = (): WeeklyStepId => {
    const value = window.localStorage.getItem(KEY);
    return (inForce as string[]).includes(value ?? "") ? (value as WeeklyStepId) : fallback;
  };
  const step = useSyncExternalStore(subscribe, read, () => fallback);
  const setStep = (next: WeeklyStepId) => {
    window.localStorage.setItem(KEY, next);
    listeners.forEach((l) => l());
  };
  return [step, setStep];
}
