import { describe, expect, it } from "vitest";
import {
  defaultReviewRules,
  firstNameOf,
  isGoogleReviewUrl,
  reviewRequestText,
  reviewRulesValue,
} from "./review-request";

describe("review request (B-26)", () => {
  it("accepts only https links on Google's hosts", () => {
    for (const ok of [
      "https://g.page/r/CasaPrumo/review",
      "https://maps.app.goo.gl/abc123",
      "https://search.google.com/local/writereview?placeid=ChIJ",
      "https://www.google.com.br/maps/place/x",
    ])
      expect(isGoogleReviewUrl(ok)).toBe(true);
    for (const bad of [
      "",
      "http://g.page/r/x/review",
      "https://g.page.example.com/r",
      "https://notgoogle.com/review",
      "https://sites.google.com/view/casa-prumo-avaliacao",
      "https://docs.google.com/forms/d/x",
      "https://www.google.com/url?q=https://example.com",
      "https://user:pw@g.page/r",
      "https://g.page:8443/r",
      "https://g.page/r/x review",
      "javascript:alert(1)",
      `https://g.page/${"x".repeat(300)}`,
    ])
      expect(isGoogleReviewUrl(bad)).toBe(false);
  });

  it("stores the delay and an empty or Google link, every field", () => {
    expect(reviewRulesValue.safeParse(defaultReviewRules).success).toBe(true);
    expect(
      reviewRulesValue.safeParse({ delayMinutes: 0, googleReviewUrl: "https://g.page/r/x" }).success,
    ).toBe(true);
    expect(reviewRulesValue.safeParse({ delayMinutes: 1441, googleReviewUrl: "" }).success).toBe(false);
    expect(reviewRulesValue.safeParse({ delayMinutes: 120 }).success).toBe(false);
    expect(reviewRulesValue.safeParse({ ...defaultReviewRules, extra: 1 }).success).toBe(false);
  });

  it("greets the client by first name and ends with the link", () => {
    expect(firstNameOf("  Beatriz Almeida ")).toBe("Beatriz");
    const text = reviewRequestText("Beatriz", "https://g.page/r/x/review");
    expect(text).toMatch(/^Olá, Beatriz! /);
    expect(text.endsWith(" https://g.page/r/x/review")).toBe(true);
  });
});
