import { describe, expect, it } from "vitest";
import { socialMedia, socialPosts, type SocialPost } from "@/demo/social";
import type { Role } from "@/demo/types";
import { demoViewer } from "@/lib/viewer";
import { socialFor } from "./access";

const contentContractor = demoViewer("contractor", "contractor-content");
const adContractor = demoViewer("contractor", "contractor-ads");

describe("social access (S-18, A-34b)", () => {
  it("gives the owner and the manager the whole calendar", () => {
    for (const role of ["owner", "manager"] as Role[]) {
      const view = socialFor(demoViewer(role), socialPosts);
      expect(view?.scope, role).toBe("company");
      expect(view?.posts, role).toHaveLength(socialPosts.length);
      expect(view?.accounts, role).not.toBeNull();
      expect(
        view?.media.every((m) => m.label !== null),
        role,
      ).toBe(true);
    }
    expect(socialFor(demoViewer("owner"), socialPosts)?.canCompose).toBe(true);
    expect(socialFor(demoViewer("manager"), socialPosts)?.canCompose).toBe(false);
  });

  it("gives the content contractor only own posts, read-only", () => {
    const view = socialFor(contentContractor, socialPosts);
    expect(view?.scope).toBe("ownPosts");
    expect(view?.posts.map((p) => p.id)).toEqual(["p-02", "p-12", "p-13", "p-15", "p-17"]);
    expect(view?.posts.every((p) => p.authorId === "contractor-content")).toBe(true);
    expect(view?.canCompose).toBe(false);
  });

  it("shows the contractor no client names, accounts or followers", () => {
    const view = socialFor(contentContractor, socialPosts);
    expect(view?.accounts).toBeNull();
    expect(view?.media.map((m) => m.id)).toEqual(["m-0147-video"]);
    expect(view?.media.every((m) => m.label === null)).toBe(true);
    const json = JSON.stringify(view);
    for (const m of socialMedia) expect(json).not.toContain(m.label.ru.split(" · ")[0]);
  });

  it("never returns another contractor's or the company's posts to a contractor", () => {
    const other: SocialPost = { ...socialPosts[0], id: "x-1", authorId: "contractor-other" };
    const view = socialFor(contentContractor, [...socialPosts, other]);
    expect(view?.posts.some((p) => p.id === "x-1" || p.authorId === undefined)).toBe(false);
  });

  it("gives nothing to the ad contractor, the installer and the accountant", () => {
    expect(socialFor(adContractor, socialPosts)).toBeNull();
    expect(socialFor(demoViewer("installer"), socialPosts)).toBeNull();
    expect(socialFor(demoViewer("accountant"), socialPosts)).toBeNull();
  });
});
