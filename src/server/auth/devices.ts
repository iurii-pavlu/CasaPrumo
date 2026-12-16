/**
 * Known browsers and the "new device" sign-in (B-09b, docs/BACKEND.md §7,
 * docs/adr/0012-two-factor.md).
 *
 * When a sign-in completes, the browser gets a long-lived httpOnly cookie
 * (`cp.device`, 400 days) holding a random value; `auth_devices` keeps only
 * its SHA-256. A sign-in from a browser without a value known for that person
 * is a new device when the person already has a known one: the code screen
 * says so before the code, the sign-in journals `new_device`, and the owner
 * gets a Telegram message (new-device-alert.ts). The very first browser of a
 * person (first sign-in, or the first after this table appeared) is recorded
 * without an alert: there is nothing to compare it with.
 *
 * The cookie proves nothing on its own: it only tells a browser seen before
 * from one that is not. Clearing cookies or a private window counts as new.
 * One browser keeps one value for everyone who signs in on it, so a shared
 * office computer is reported once per person, not at every change of
 * person; a value is only ever one the server issued (a planted value is
 * replaced), and on HTTPS the cookie is `__Host-` so a sibling subdomain
 * cannot set it.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, lt, sql } from "drizzle-orm";
import { authDevices } from "@/db/schema";
import type { DbExecutor } from "../audit";
import type { CookieToSet } from "./service";

/** The cookie's life, and how long an unseen device row is kept: the browsers' cap for cookies. */
export const DEVICE_SECONDS = 400 * 24 * 60 * 60;
const DEVICE_COOKIE = "cp.device";
const VALUE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** `__Host-cp.device` on HTTPS: Secure, path `/`, no Domain, so no other (sub)domain can set it. */
export function deviceCookieName(secure: boolean): string {
  return secure ? `__Host-${DEVICE_COOKIE}` : DEVICE_COOKIE;
}

const hashOf = (value: string) => createHash("sha256").update(value).digest("hex");

/** This browser's device value from the request's cookies, or null when absent or malformed. */
export function deviceValue(incoming: Headers, secure: boolean): string | null {
  const name = deviceCookieName(secure);
  for (const part of (incoming.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at === -1 || part.slice(0, at).trim() !== name) continue;
    let value = part.slice(at + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
    return VALUE_PATTERN.test(value) ? value : null;
  }
  return null;
}

/**
 * Browser and system named by a user agent, e.g. "Chrome · Windows", or ""
 * when neither is recognised. Shown to the person and journalled, so it keeps
 * only these two names and never the raw string.
 */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua) && /Version\//.test(ua)
              ? "Safari"
              : null;
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /CrOS/.test(ua)
          ? "ChromeOS"
          : /Windows/.test(ua)
            ? "Windows"
            : /Macintosh|Mac OS X/.test(ua)
              ? "macOS"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  return [browser, system].filter(Boolean).join(" · ");
}

/** Whether this browser's value is a known device of the person. */
async function knownDevice(db: DbExecutor, userId: string, value: string | null) {
  if (!value) return null;
  const [row] = await db
    .select({ id: authDevices.id })
    .from(authDevices)
    .where(and(eq(authDevices.userId, userId), eq(authDevices.tokenHash, hashOf(value))));
  return row ?? null;
}

async function deviceCount(db: DbExecutor, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(authDevices).where(eq(authDevices.userId, userId));
  return row?.n ?? 0;
}

/** What the code screen says before the code: is this a browser the person has not used before? */
export async function isNewDevice(
  db: DbExecutor,
  userId: string,
  incoming: Headers,
  secure: boolean,
): Promise<boolean> {
  if (await knownDevice(db, userId, deviceValue(incoming, secure))) return false;
  return (await deviceCount(db, userId)) > 0;
}

export interface DeviceSeen {
  /** A browser this person had not used, while they already had another: journal and alert. */
  isNew: boolean;
  label: string;
  /** The cookie to set (a new value for a new browser; the same value again to renew its life). */
  cookies: CookieToSet[];
}

/**
 * Records the browser of a sign-in that is being completed, inside the
 * caller's transaction: a known value moves `last_seen_at`, anything else
 * becomes a new row with a new value. Rows unseen for 400 days are dropped.
 */
export async function recordDevice(
  tx: DbExecutor,
  userId: string,
  incoming: Headers,
  userAgent: string | null | undefined,
  secure: boolean,
): Promise<DeviceSeen> {
  const label = deviceLabel(userAgent);
  const cookie = (value: string): CookieToSet[] => [
    {
      name: deviceCookieName(secure),
      value,
      options: { maxAge: DEVICE_SECONDS, path: "/", httpOnly: true, secure, sameSite: "lax" },
    },
  ];
  await tx
    .delete(authDevices)
    .where(
      and(
        eq(authDevices.userId, userId),
        lt(authDevices.lastSeenAt, sql`now() - make_interval(secs => ${DEVICE_SECONDS})`),
      ),
    );
  const current = deviceValue(incoming, secure);
  const known = await knownDevice(tx, userId, current);
  if (known && current) {
    await tx.update(authDevices).set({ lastSeenAt: new Date(), label }).where(eq(authDevices.id, known.id));
    return { isNew: false, label, cookies: cookie(current) };
  }
  const isNew = (await deviceCount(tx, userId)) > 0;
  // Another person's known browser (a shared computer) keeps its value; anything else gets a new one.
  const issued =
    current &&
    (
      await tx
        .select({ id: authDevices.id })
        .from(authDevices)
        .where(eq(authDevices.tokenHash, hashOf(current)))
    ).length > 0;
  const value = issued ? current : randomBytes(32).toString("base64url");
  await tx
    .insert(authDevices)
    .values({ userId, tokenHash: hashOf(value), label })
    .onConflictDoUpdate({
      target: [authDevices.userId, authDevices.tokenHash],
      set: { lastSeenAt: new Date(), label },
    });
  return { isNew, label, cookies: cookie(value) };
}
