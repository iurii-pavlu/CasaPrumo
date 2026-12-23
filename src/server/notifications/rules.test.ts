import { describe, expect, it } from "vitest";
import { afterQuietHours, DEFAULT_RULES, dueAt, localClock, ruleFromRow, type Rule } from "./rules";

// São Paulo is UTC−03:00 all year: 12:00Z is 09:00 there.
const sp = (local: string) => new Date(`${local}-03:00`);
const rule = (patch: Partial<Rule>): Rule => ({
  event: "pixReceived",
  enabled: true,
  recipients: "owner",
  delivery: "instant",
  at: null,
  urgent: false,
  ...patch,
});

describe("notification rules (B-32a)", () => {
  it("has a default for every event, the journal alert urgent and fixed", () => {
    expect(DEFAULT_RULES.get("pixReceived")).toMatchObject({ delivery: "instant", urgent: false });
    expect(DEFAULT_RULES.get("unmatchedPayment")).toMatchObject({ urgent: true });
    expect(DEFAULT_RULES.get("auditChainBroken")).toMatchObject({ enabled: true, urgent: true });
    // B-47 S2: a refund or a Pix left out reaches the owner at once, whatever is stored.
    expect(DEFAULT_RULES.get("pixAttention")).toMatchObject({ recipients: "owner", urgent: true });
    expect(
      ruleFromRow("pixAttention", {
        enabled: false,
        recipients: "owner",
        delivery: "daily",
        at: "09:00",
        urgent: false,
      }),
    ).toMatchObject({ enabled: true, delivery: "instant", urgent: true });
    // A stored row cannot switch the journal alert off.
    expect(
      ruleFromRow("auditChainBroken", {
        enabled: false,
        recipients: "owner",
        delivery: "daily",
        at: "09:00",
        urgent: false,
      }),
    ).toMatchObject({ enabled: true, urgent: true, delivery: "instant" });
  });

  it("takes a stored row, and falls back to the default for one that does not make sense", () => {
    expect(
      ruleFromRow("pixReceived", {
        enabled: false,
        recipients: "owner",
        delivery: "daily",
        at: "18:00",
        urgent: false,
      }),
    ).toMatchObject({ enabled: false, delivery: "daily", at: "18:00" });
    const fallback = DEFAULT_RULES.get("pixReceived");
    expect(
      ruleFromRow("pixReceived", {
        enabled: false,
        recipients: "all",
        delivery: "daily",
        at: "18:00",
        urgent: false,
      }),
    ).toEqual(fallback);
    expect(
      ruleFromRow("pixReceived", {
        enabled: true,
        recipients: "owner",
        delivery: "daily",
        at: "25:00",
        urgent: false,
      }),
    ).toEqual(fallback);
    expect(
      ruleFromRow("pixReceived", {
        enabled: true,
        recipients: "owner",
        delivery: "weekly",
        at: "sun",
        urgent: false,
      }),
    ).toEqual(fallback);
    expect(() => ruleFromRow("nope" as never, undefined)).toThrow(/Unknown/);
  });

  it("reads the São Paulo clock", () => {
    expect(localClock(sp("2026-12-21T09:05:00"))).toEqual({ day: "2026-12-21", minutes: 545, weekday: 1 });
    expect(localClock(sp("2026-12-20T23:59:00"))).toEqual({ day: "2026-12-20", minutes: 1439, weekday: 7 });
  });

  it("holds a message in quiet hours (21:00–07:00) until they end", () => {
    expect(afterQuietHours(sp("2026-12-21T15:00:00"))).toEqual(sp("2026-12-21T15:00:00"));
    expect(afterQuietHours(sp("2026-12-21T22:30:00"))).toEqual(sp("2026-12-22T07:00:00"));
    expect(afterQuietHours(sp("2026-12-22T03:10:00"))).toEqual(sp("2026-12-22T07:00:00"));
    expect(afterQuietHours(sp("2026-12-22T07:00:00"))).toEqual(sp("2026-12-22T07:00:00"));
    // A window that does not cross midnight.
    expect(afterQuietHours(sp("2026-12-22T13:30:00"), { from: "12:00", to: "14:00" })).toEqual(
      sp("2026-12-22T14:00:00"),
    );
  });

  it("sends urgent at once, instant at once or after quiet hours, a digest at its slot", () => {
    const night = sp("2026-12-21T23:00:00");
    expect(dueAt(rule({ urgent: true }), night)).toEqual(night);
    expect(dueAt(rule({}), night)).toEqual(sp("2026-12-22T07:00:00"));
    expect(dueAt(rule({}), sp("2026-12-21T10:00:00"))).toEqual(sp("2026-12-21T10:00:00"));
    expect(dueAt(rule({ delivery: "hourly" }), sp("2026-12-21T10:20:00"))).toEqual(sp("2026-12-21T11:00:00"));
    expect(dueAt(rule({ delivery: "hourly" }), sp("2026-12-21T20:30:00"))).toEqual(sp("2026-12-22T07:00:00"));
    expect(dueAt(rule({ delivery: "daily", at: "09:00" }), sp("2026-12-21T08:00:00"))).toEqual(
      sp("2026-12-21T09:00:00"),
    );
    expect(dueAt(rule({ delivery: "daily", at: "09:00" }), sp("2026-12-21T09:00:00"))).toEqual(
      sp("2026-12-22T09:00:00"),
    );
    // Monday 2026-12-21: Monday 07:30 is past, so Friday 16:00 comes first for the two-slot rule.
    expect(dueAt(rule({ delivery: "weekly", at: "mon0730fri1600" }), sp("2026-12-21T10:00:00"))).toEqual(
      sp("2026-12-25T16:00:00"),
    );
    expect(dueAt(rule({ delivery: "weekly", at: "mon0730" }), sp("2026-12-21T10:00:00"))).toEqual(
      sp("2026-12-28T07:30:00"),
    );
    expect(dueAt(rule({ delivery: "weekly", at: "mon0730" }), sp("2026-12-20T10:00:00"))).toEqual(
      sp("2026-12-21T07:30:00"),
    );
  });
});
