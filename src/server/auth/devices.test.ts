import { describe, expect, it } from "vitest";
import { deviceCookieName, deviceLabel, deviceValue } from "./devices";

describe("deviceLabel (B-09b)", () => {
  it.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome · Windows",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge · Windows",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Safari · iPhone",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
      "Chrome · iPhone",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
      "Samsung Internet · Android",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Firefox · macOS",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "Chrome · Linux",
    ],
    ["curl/8.5.0", ""],
    [null, ""],
  ])("%s → %s", (ua, label) => {
    expect(deviceLabel(ua)).toBe(label);
  });
});

describe("device cookie", () => {
  const value = "a".repeat(43);
  it("is __Secure- on HTTPS", () => {
    expect(deviceCookieName(true)).toBe("__Secure-cp.device");
    expect(deviceCookieName(false)).toBe("cp.device");
  });

  it("reads only a well-formed value of its own name", () => {
    const headers = (cookie: string) => new Headers({ cookie });
    expect(deviceValue(headers(`x=1; __Secure-cp.device=${value}`), true)).toBe(value);
    expect(deviceValue(headers(`cp.device=${value}`), true)).toBeNull();
    expect(deviceValue(headers(`__Secure-cp.device=short`), true)).toBeNull();
    expect(deviceValue(headers(`__Secure-cp.device=%E0%A4%A`), true)).toBeNull();
    expect(deviceValue(new Headers(), true)).toBeNull();
  });
});
