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
/** A command the worker has not sent within this is never sent (REQUEST_TTL_MS in the service). */
const SEND_LIMIT_MS = 5 * 60_000;

export type RequestView =
  | { kind: "none" }
  | { kind: "waiting"; command: string }
  /** Still not sent after 5 minutes: the worker is probably not running; it will not be sent. */
  | { kind: "stalled"; command: string }
  /** Sent, but no answer: it may be running; the history will tell. */
  | { kind: "unknown"; command: string }
  /** Not sent within 5 minutes, so never run. */
  | { kind: "expired"; command: string }
  | { kind: "refused"; command: string; code: string; message: string | null }
  | { kind: "accepted"; command: string };

export function requestView(u: ServerUpdatesLive, now: Date): RequestView {
  const r = u.request;
  if (!r) return { kind: "none" };
  if (r.waiting) {
    // Never sent within 5 minutes: it will not be (the worker drops it). Sent and still not
    // answered: it may be running, so unknown; a check may take up to 6 minutes, so it waits.
    if (!r.sentAt)
      return now.getTime() - new Date(r.requestedAt).getTime() > SEND_LIMIT_MS
        ? { kind: "stalled", command: r.command }
        : { kind: "waiting", command: r.command };
    return r.command !== "check" && now.getTime() - new Date(r.sentAt).getTime() > SEND_LIMIT_MS
      ? { kind: "unknown", command: r.command }
      : { kind: "waiting", command: r.command };
  }
  if (now.getTime() - new Date(r.requestedAt).getTime() > RECENT_MS) return { kind: "none" };
  if (r.ok) return { kind: "accepted", command: r.command };
  if (r.errorCode === "NO_ANSWER" || r.errorCode === "LOST" || r.errorCode === "BAD_ANSWER")
    return { kind: "unknown", command: r.command };
  if (r.errorCode === "EXPIRED") return { kind: "expired", command: r.command };
  return { kind: "refused", command: r.command, code: r.errorCode ?? "FAILED", message: r.message };
}

/**
 * The agent took a command (or may have) after the state the screen shows was synced: until the
 * next sync the screen does not know what it started, so it keeps following and the buttons stay off.
 */
export function awaitingSync(u: ServerUpdatesLive, now: Date): boolean {
  const r = u.request;
  if (!r || r.waiting || !r.answeredAt || r.command === "check") return false;
  if (!r.ok && !["NO_ANSWER", "BAD_ANSWER", "LOST"].includes(r.errorCode ?? "")) return false;
  if (now.getTime() - new Date(r.answeredAt).getTime() > RECENT_MS) return false;
  return !u.syncedAt || new Date(u.syncedAt).getTime() <= new Date(r.answeredAt).getTime();
}

/** Something is happening that the screen should follow closely (every few seconds). */
export function isActive(u: ServerUpdatesLive, now: Date): boolean {
  return u.busy || u.request?.waiting === true || u.run?.outcome === "running" || awaitingSync(u, now);
}

export type Blocker = "agent" | "busy" | "waiting" | "reboot" | null;

/** Why install, rollback and restart are not offered now; null when they are. */
export function blocker(u: ServerUpdatesLive, now: Date): Blocker {
  if (u.agent !== "ok") return "agent";
  if (u.request?.waiting || awaitingSync(u, now)) return "waiting";
  if (u.busy || u.run?.outcome === "running") return "busy";
  return null;
}

/** «Установить vX»: the release to install next, when the agent can take it. */
export function installTarget(u: ServerUpdatesLive, now: Date): string | null {
  if (blocker(u, now) !== null || u.reboot.scheduledFor) return null;
  return u.next;
}

export function canRollback(u: ServerUpdatesLive, now: Date): boolean {
  return blocker(u, now) === null && !u.reboot.scheduledFor && u.previousVersion !== null;
}

/** «Проверить обновления» needs only the agent and no other waiting command. */
export function canCheck(u: ServerUpdatesLive): boolean {
  return u.agent === "ok" && !u.request?.waiting;
}

/** `changedFailed`: the database changed and the rollback did not finish either: nothing is known to run. */
export type DatabaseNote = "changed" | "changedFailed" | "unknown" | "unchanged" | null;

/**
 * What to say about the database after an install that did not finish (§18: say clearly when
 * the failed version had already changed it; the panel never restores it by itself).
 */
export function databaseNote(
  run: Pick<LiveRun | LiveHistoryRow, "kind" | "outcome" | "migrated">,
): DatabaseNote {
  if (run.kind !== "install" || (run.outcome !== "rolled_back" && run.outcome !== "failed")) return null;
  if (run.migrated === true) return run.outcome === "failed" ? "changedFailed" : "changed";
  return run.migrated === null ? "unknown" : "unchanged";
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
