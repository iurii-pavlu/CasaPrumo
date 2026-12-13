/**
 * Rules for the install prompt and the offline page (A-35). Pure functions,
 * so they are unit-tested; the components only read the browser and call them.
 * Nothing stored here is personal: a dismissal time and the time of the last
 * page load with network.
 */

/** localStorage: when the owner tapped «Не сейчас» on the install prompt. */
export const INSTALL_DISMISSED_KEY = "cp:install-dismissed-at";
/** localStorage: the last time a page loaded with network (ISO). */
export const LAST_ONLINE_KEY = "cp:last-online-at";
/** After «Не сейчас» the prompt stays hidden this long. */
export const INSTALL_SNOOZE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export type InstallMode = "prompt" | "ios-hint" | null;

/**
 * iPhone and iPad have no install event: Safari adds the app through
 * Share → «На экран „Домой“». iPadOS reports itself as a Mac with touch.
 */
export function isIos(userAgent: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/** True while the snooze after «Не сейчас» is running. */
export function isSnoozed(dismissedAt: string | null, now: Date): boolean {
  if (!dismissedAt) return false;
  const at = Date.parse(dismissedAt);
  if (Number.isNaN(at)) return false;
  return now.getTime() - at < INSTALL_SNOOZE_DAYS * DAY_MS;
}

/**
 * What to offer: the browser's own install dialog when it offered one
 * (Android Chrome, desktop Chrome/Edge over HTTPS or localhost), the Share hint
 * on iOS, or nothing when the app already runs installed or was snoozed.
 */
export function installMode(input: {
  standalone: boolean;
  hasInstallEvent: boolean;
  ios: boolean;
  dismissedAt: string | null;
  now: Date;
}): InstallMode {
  if (input.standalone || isSnoozed(input.dismissedAt, input.now)) return null;
  if (input.hasInstallEvent) return "prompt";
  if (input.ios) return "ios-hint";
  return null;
}

/** The stored last-online time, or null when missing or broken. */
export function parseLastOnline(value: string | null): Date | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}
