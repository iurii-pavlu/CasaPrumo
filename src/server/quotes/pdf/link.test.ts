import { describe, expect, it } from "vitest";
import { quoteLinkKey, quotePdfLink, signQuotePdfToken, verifyQuotePdfToken } from "./link";

const key = quoteLinkKey("test-only-secret-with-at-least-32-characters");
const fileId = "0193f1a0-0000-7000-8000-0000000000aa";
const until = new Date("2026-12-23T02:59:59.999Z");
const before = new Date("2026-12-20T12:00:00Z");

describe("client link of a quote PDF (B-16)", () => {
  it("a signed token opens its file until the validity ends", () => {
    const token = signQuotePdfToken(key, fileId, until);
    expect(verifyQuotePdfToken(key, token, before)).toBe(fileId);
    expect(verifyQuotePdfToken(key, token, new Date("2026-12-23T02:59:58Z"))).toBe(fileId);
    expect(verifyQuotePdfToken(key, token, new Date("2026-12-23T02:59:59Z"))).toBeNull();
    expect(quotePdfLink("https://painel.example.com/", token)).toBe(`https://painel.example.com/q/${token}`);
  });

  it("refuses a changed file id, expiry or signature, another key and garbage", () => {
    const token = signQuotePdfToken(key, fileId, until);
    const [, seconds, sig] = token.split(".");
    const other = "0193f1a0-0000-7000-8000-0000000000ab";
    expect(verifyQuotePdfToken(key, `${other}.${seconds}.${sig}`, before)).toBeNull();
    expect(verifyQuotePdfToken(key, `${fileId}.${Number(seconds) + 86_400}.${sig}`, before)).toBeNull();
    const flipped = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    expect(verifyQuotePdfToken(key, `${fileId}.${seconds}.${flipped}`, before)).toBeNull();
    expect(
      verifyQuotePdfToken(quoteLinkKey("another-secret-with-at-least-32-characters"), token, before),
    ).toBeNull();
    for (const bad of ["", "x", `${fileId}..${sig}`, `${token}.x`, token.toUpperCase(), `${token} `])
      expect(verifyQuotePdfToken(key, bad, before)).toBeNull();
  });

  it("the key is its own: not the session secret itself", () => {
    const secret = "test-only-secret-with-at-least-32-characters";
    expect(key.equals(Buffer.from(secret))).toBe(false);
    expect(key).toHaveLength(32);
    expect(() => quoteLinkKey("short")).toThrow();
  });
});
