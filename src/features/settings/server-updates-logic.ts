/**
 * Rules of Settings → «Сервер и обновления» with the database (B-43b-2,
 * docs/BACKEND.md §18), pure so they can be tested: which buttons work now,
 * what the owner's newest command came to, what to say about the database
 * after a failed install, and the night restart time.
 */
import type { LiveHistoryRow, LiveRun, ServerUpdatesLive } from "./server-updates-data";

/** The night slot for a restart (BACKEND §18.3), São Paulo time; Brazil keeps −03:00 all year. */
export const NIGHT_REBOOT = "04:15";
const SAO_PAULO_OFFSET = "-03:00";

/** A command's outcome stays on screen this long, so the owner sees what became of it. */
const RECENT_MS = 15 * 60_000;

export type RequestView =
  | { kind: "none" }
  | { kind: "waiting"; command: string }
  /** Sent, but no answer: it may be running; the history will tell. */
  | { kind: "unknown"; command: string }
  /** Not sent within 5 minutes, so never run. */
  | { kind: "expired"; command: string }
  | { kind: "refused"; command: string; code: string; message: string | null }
  | { kind: "accepted"; command: string };

export function requestView(u: ServerUpdatesLive, now: Date): RequestView {
  const r = u.request;
  if (!r) return { kind: "none" };
  if (r.waiting) return { kind: "waiting", command: r.command };
  if (now.getTime() - new Date(r.requestedAt).getTime() > RECENT_MS) return { kind: "none" };
  if (r.ok) return { kind: "accepted", command: r.command };
  if (r.errorCode === "NO_ANSWER" || r.errorCode === "LOST" || r.errorCode === "BAD_ANSWER")
    return { kind: "unknown", command: r.command };
  if (r.errorCode === "EXPIRED") return { kind: "expired", command: r.command };
  return { kind: "refused", command: r.command, code: r.errorCode ?? "FAILED", message: r.message };
}

/** Something is happening that the screen should follow (it refreshes every few seconds). */
export function isActive(u: ServerUpdatesLive): boolean {
  return u.busy || u.request?.waiting === true || u.run?.outcome === "running";
}

export type Blocker = "agent" | "busy" | "waiting" | "reboot" | null;

/** Why install, rollback and restart are not offered now; null when they are. */
export function blocker(u: ServerUpdatesLive): Blocker {
  if (u.agent !== "ok") return "agent";
  if (u.request?.waiting) return "waiting";
  if (u.busy || u.run?.outcome === "running") return "busy";
  return null;
}

/** «Установить vX»: the release to install next, when the agent can take it. */
export function installTarget(u: ServerUpdatesLive): string | null {
  if (blocker(u) !== null || u.reboot.scheduledFor) return null;
  return u.next;
}

export function canRollback(u: ServerUpdatesLive): boolean {
  return blocker(u) === null && !u.reboot.scheduledFor && u.previousVersion !== null;
}

/** «Проверить обновления» needs only the agent and no other waiting command. */
export function canCheck(u: ServerUpdatesLive): boolean {
  return u.agent === "ok" && !u.request?.waiting;
}

export type DatabaseNote = "changed" | "unknown" | "unchanged" | null;

/**
 * What to say about the database after an install that did not finish (§18: say clearly when
 * the failed version had already changed it; the panel never restores it by itself).
 */
export function databaseNote(
  run: Pick<LiveRun | LiveHistoryRow, "kind" | "outcome" | "migrated">,
): DatabaseNote {
  if (run.kind !== "install" || (run.outcome !== "rolled_back" && run.outcome !== "failed")) return null;
  return run.migrated === true ? "changed" : run.migrated === null ? "unknown" : "unchanged";
}

/** The release page's notes as short plain lines: its list items, without Markdown. */
export function noteLines(notes: string, max = 8): string[] {
  const items = notes
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-*] /.test(line))
    .map((line) =>
      line
        .slice(2)
        .replace(/\*\*|__|`/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .trim(),
    )
    .filter(Boolean);
  return items.slice(0, max);
}

/** The next 04:15 in São Paulo, as the ISO time with offset the agent takes (always in the next 24 hours). */
export function nightRebootAt(now: Date): string {
  const sp = new Date(now.getTime() - 3 * 3_600_000);
  const [h, m] = NIGHT_REBOOT.split(":").map(Number);
  const minutesNow = sp.getUTCHours() * 60 + sp.getUTCMinutes();
  // At least two minutes ahead, so the agent's "in the next 24 hours, from 1 minute" check holds.
  const day = minutesNow + 2 <= h! * 60 + m! ? sp : new Date(sp.getTime() + 86_400_000);
  const date = day.toISOString().slice(0, 10);
  return `${date}T${NIGHT_REBOOT}:00${SAO_PAULO_OFFSET}`;
}

/** Whole minutes, rounded up, for a duration in seconds. */
export function minutesOf(seconds: number | null): number | null {
  return seconds === null ? null : Math.max(1, Math.ceil(seconds / 60));
}
