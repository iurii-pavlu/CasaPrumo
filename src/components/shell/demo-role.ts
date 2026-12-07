"use client";

import { useSyncExternalStore } from "react";
import type { Role } from "@/demo/types";
import { isRole } from "@/lib/permissions";

const KEY = "cp:demo-role";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): Role {
  const value = window.localStorage.getItem(KEY);
  return isRole(value) ? value : "owner";
}

/** Prototype-only role (no auth in Phase A), remembered on this device. */
export function useDemoRole(): [Role, (role: Role) => void] {
  const role = useSyncExternalStore(subscribe, read, () => "owner" as Role);
  const setRole = (next: Role) => {
    window.localStorage.setItem(KEY, next);
    listeners.forEach((l) => l());
  };
  return [role, setRole];
}
