"use client";

import { useSyncExternalStore } from "react";
import type { SocialPost } from "@/demo/social";

const KEY = "cp:social:added";
const EMPTY: readonly SocialPost[] = [];
const listeners = new Set<() => void>();
let cache: { raw: string | null; added: readonly SocialPost[] } = { raw: null, added: EMPTY };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): readonly SocialPost[] {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let added: readonly SocialPost[] = EMPTY;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) added = parsed as SocialPost[];
    } catch {
      added = EMPTY;
    }
    cache = { raw, added };
  }
  return cache.added;
}

/**
 * `seed` (the repository's posts) plus the ones drafted or scheduled in «Новый пост». Prototype
 * only: they stay in this browser and nothing is published (Phase D writes
 * `social_posts` and the worker publishes them).
 */
export function useSocialPosts(seed: readonly SocialPost[]): {
  posts: readonly SocialPost[];
  add: (posts: readonly SocialPost[]) => void;
} {
  const added = useSyncExternalStore(subscribe, read, () => EMPTY);
  const add = (posts: readonly SocialPost[]) => {
    window.localStorage.setItem(KEY, JSON.stringify([...read(), ...posts]));
    listeners.forEach((l) => l());
  };
  return { posts: [...seed, ...added], add };
}
