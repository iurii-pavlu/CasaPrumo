"use client";

import { useSyncExternalStore } from "react";
import type { Role } from "@/demo/types";
import { isRole } from "@/lib/permissions";
import { demoViewer, type Viewer } from "@/lib/viewer";
import { useSignedInViewer } from "./viewer-context";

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

/**
 * Who is looking: the signed-in person's role (B-10, set by the server; the
 * setter does nothing), or in the demo the prototype role remembered on this
 * device.
 */
export function useDemoRole(): [Role, (role: Role, personId?: string) => void] {
  const signedIn = useSignedInViewer();
  const stored = useSyncExternalStore(subscribe, read, () => "owner" as Role);
  const role = signedIn?.role ?? stored;
  const setRole = (next: Role, personId?: string) => {
    if (signedIn) return;
    window.localStorage.setItem(KEY, next);
    if (personId) window.localStorage.setItem(PERSON_KEY, personId);
    else window.localStorage.removeItem(PERSON_KEY);
    listeners.forEach((l) => l());
  };
  return [role, setRole];
}

/**
 * The person looking: signed in (B-10), or the demo role's person with, for a
 * contractor, their work.
 */
export function useDemoViewer(): Viewer {
  const signedIn = useSignedInViewer();
  const [role] = useDemoRole();
  const personId = useSyncExternalStore(subscribe, readPerson, () => null);
  return signedIn ?? demoViewer(role, personId);
}
