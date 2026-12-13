"use client";

import { useSyncExternalStore } from "react";
import type { Role } from "@/demo/types";
import { isRole } from "@/lib/permissions";
import { demoViewer, type Viewer } from "@/lib/viewer";

const KEY = "cp:demo-role";
/** Which person of the role, where the seed has several (the ad and the content contractor). */
const PERSON_KEY = "cp:demo-person";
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

function readPerson(): string | null {
  return window.localStorage.getItem(PERSON_KEY);
}

/** Prototype-only role (no auth in Phase A), remembered on this device. */
export function useDemoRole(): [Role, (role: Role, personId?: string) => void] {
  const role = useSyncExternalStore(subscribe, read, () => "owner" as Role);
  const setRole = (next: Role, personId?: string) => {
    window.localStorage.setItem(KEY, next);
    if (personId) window.localStorage.setItem(PERSON_KEY, personId);
    else window.localStorage.removeItem(PERSON_KEY);
    listeners.forEach((l) => l());
  };
  return [role, setRole];
}

/** The demo role's person: the role, who they are and, for a contractor, their work. */
export function useDemoViewer(): Viewer {
  const [role] = useDemoRole();
  const personId = useSyncExternalStore(subscribe, readPerson, () => null);
  return demoViewer(role, personId);
}
