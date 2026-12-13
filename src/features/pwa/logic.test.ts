import { describe, expect, it } from "vitest";
import { INSTALL_SNOOZE_DAYS, installMode, isIos, isSnoozed, parseLastOnline } from "./logic";

const now = new Date("2026-12-07T12:00:00-03:00");
const base = { standalone: false, hasInstallEvent: false, ios: false, dismissedAt: null, now };

describe("installMode", () => {
  it("offers the browser dialog when the browser fired the install event", () => {
    expect(installMode({ ...base, hasInstallEvent: true })).toBe("prompt");
  });

  it("shows the Share hint on iOS, which has no install event", () => {
    expect(installMode({ ...base, ios: true })).toBe("ios-hint");
  });

  it("offers nothing on other browsers without the event", () => {
    expect(installMode(base)).toBeNull();
  });

  it("offers nothing when the app already runs installed", () => {
    expect(installMode({ ...base, standalone: true, hasInstallEvent: true })).toBeNull();
    expect(installMode({ ...base, standalone: true, ios: true })).toBeNull();
  });

  it("stays hidden during the snooze after «Не сейчас» and comes back after it", () => {
    const yesterday = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
    expect(installMode({ ...base, hasInstallEvent: true, dismissedAt: yesterday })).toBeNull();
    const longAgo = new Date(now.getTime() - (INSTALL_SNOOZE_DAYS + 1) * 24 * 3600 * 1000).toISOString();
    expect(installMode({ ...base, hasInstallEvent: true, dismissedAt: longAgo })).toBe("prompt");
  });
});

describe("isSnoozed", () => {
  it("ignores a missing or broken value", () => {
    expect(isSnoozed(null, now)).toBe(false);
    expect(isSnoozed("not a date", now)).toBe(false);
  });
});

describe("isIos", () => {
  it("detects iPhone and iPadOS but not Android or desktop", () => {
    expect(isIos("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15")).toBe(true);
    expect(isIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 5)).toBe(true);
    expect(isIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 0)).toBe(false);
    expect(isIos("Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/131.0")).toBe(false);
  });
});

describe("parseLastOnline", () => {
  it("reads a stored ISO time and rejects junk", () => {
    expect(parseLastOnline("2026-12-07T17:42:00-03:00")?.toISOString()).toBe("2026-12-07T20:42:00.000Z");
    expect(parseLastOnline("junk")).toBeNull();
    expect(parseLastOnline(null)).toBeNull();
  });
});
