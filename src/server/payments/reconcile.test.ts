import { describe, expect, it } from "vitest";
import { MAX_LIST_WINDOW_MS } from "./format";
import { reconcileWindow, RECONCILE_LOOKBACK_MS, RECONCILE_OVERLAP_MS } from "./reconcile";

const now = new Date("2026-12-20T15:00:00Z");
const hours = (n: number) => n * 60 * 60 * 1000;

describe("reconcile window (B-25a)", () => {
  it("looks back 24 hours, ending now", () => {
    const w = reconcileWindow(now, null);
    expect(w.to).toEqual(now);
    expect(now.getTime() - w.from.getTime()).toBe(RECONCILE_LOOKBACK_MS);
    expect(reconcileWindow(now, new Date(now.getTime() - hours(1)))).toEqual(w);
  });

  it("after a pause, starts an hour before the last good run, at most 7 days back", () => {
    const last = new Date(now.getTime() - hours(50));
    expect(reconcileWindow(now, last).from.getTime()).toBe(last.getTime() - RECONCILE_OVERLAP_MS);
    expect(reconcileWindow(now, last).capped).toBe(false);
    const longAgo = new Date(now.getTime() - hours(24 * 30));
    expect(now.getTime() - reconcileWindow(now, longAgo).from.getTime()).toBe(MAX_LIST_WINDOW_MS);
    // The owner is told when Pix before the window can no longer be listed.
    expect(reconcileWindow(now, longAgo).capped).toBe(true);
    const justInside = new Date(now.getTime() - MAX_LIST_WINDOW_MS + RECONCILE_OVERLAP_MS);
    expect(reconcileWindow(now, justInside)).toMatchObject({ capped: false });
    expect(reconcileWindow(now, null).capped).toBe(false);
    expect(reconcileWindow(now, new Date(Number.NaN)).from.getTime()).toBe(
      now.getTime() - RECONCILE_LOOKBACK_MS,
    );
  });
});
