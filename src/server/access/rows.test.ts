import { describe, expect, it } from "vitest";
import { demoSocialData } from "@/server/repositories/demo";
import { scopeSocialData } from "@/server/repositories/db/social";
import { AccessDenied } from "./errors";
import {
  assertSection,
  canReadSection,
  ownJobsOf,
  rowScopeOf,
  seesEveryonesTasks,
  systemScope,
} from "./rows";

const ID = "0193b2c4-0000-7000-8000-000000000001";

describe("row scope (B-11)", () => {
  it("takes the person's role and id, and refuses an id that is not a user id", () => {
    expect(rowScopeOf({ role: "installer", personId: ID })).toEqual({ role: "installer", personId: ID });
    expect(() => rowScopeOf({ role: "owner", personId: "owner" })).toThrow(/not a user id/);
    expect(() => rowScopeOf({ role: "owner", personId: "" })).toThrow(/not a user id/);
  });

  it("limits installers to Jobs and contractors to their panel, Goals and Social", () => {
    const installer = rowScopeOf({ role: "installer", personId: ID });
    const contractor = rowScopeOf({ role: "contractor", personId: ID });
    expect(canReadSection(installer, "jobs")).toBe(true);
    for (const section of ["orders", "quotes", "finance", "team", "goals", "reports", "contractor"] as const)
      expect(canReadSection(installer, section), section).toBe(false);
    expect(canReadSection(contractor, "contractor")).toBe(true);
    expect(canReadSection(contractor, "goals")).toBe(true);
    expect(canReadSection(contractor, "social")).toBe(true);
    for (const section of [
      "orders",
      "jobs",
      "finance",
      "marketing",
      "metrics",
      "partners",
      "mailing",
    ] as const)
      expect(canReadSection(contractor, section), section).toBe(false);
    expect(() => assertSection(contractor, "orders")).toThrow(AccessDenied);
    for (const role of ["owner", "manager", "accountant"] as const)
      expect(canReadSection(rowScopeOf({ role, personId: ID }), "orders"), role).toBe(true);
  });

  it("reads everyone's tasks for the owner and the system only, own jobs for an installer", () => {
    expect(seesEveryonesTasks(rowScopeOf({ role: "owner", personId: ID }))).toBe(true);
    expect(seesEveryonesTasks(systemScope)).toBe(true);
    for (const role of ["manager", "installer", "contractor", "accountant"] as const)
      expect(seesEveryonesTasks(rowScopeOf({ role, personId: ID })), role).toBe(false);
    expect(ownJobsOf(rowScopeOf({ role: "installer", personId: ID }))).toBe(ID);
    expect(ownJobsOf(rowScopeOf({ role: "manager", personId: ID }))).toBeNull();
  });
});

describe("Social on the server (B-11, A-34b)", () => {
  const author = demoSocialData.posts.find((p) => p.authorId)!.authorId!;

  it("gives a contractor only their own posts, no client names, accounts or followers", () => {
    // The demo posts carry demo ids; a scope with such an id stands in for a signed-in contractor.
    const view = scopeSocialData(demoSocialData, { role: "contractor", personId: author });
    expect(view.posts.length).toBeGreaterThan(0);
    expect(view.posts.every((p) => p.authorId === author)).toBe(true);
    const used = new Set(view.posts.flatMap((p) => p.mediaIds));
    expect(view.media.every((m) => used.has(m.id) && m.label.ru === "" && m.label["pt-BR"] === "")).toBe(
      true,
    );
    expect(view.accounts).toEqual([]);
    expect(view.followerWeeks).toEqual([]);
  });

  it("gives another contractor nothing, and the owner and the manager the whole calendar", () => {
    expect(scopeSocialData(demoSocialData, { role: "contractor", personId: ID }).posts).toEqual([]);
    expect(scopeSocialData(demoSocialData, { role: "installer", personId: ID }).posts).toEqual([]);
    expect(scopeSocialData(demoSocialData, { role: "owner", personId: ID })).toBe(demoSocialData);
    expect(scopeSocialData(demoSocialData, { role: "manager", personId: ID })).toBe(demoSocialData);
  });
});
