import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import { scheduledJobs } from "@/demo/jobs";
import { marketingPeriod, socialWeek } from "@/demo/marketing";
import { orders } from "@/demo/orders";
import {
  followerWeeks,
  socialAccounts,
  socialMedia,
  socialNetworks,
  socialPosts,
  type SocialPost,
} from "@/demo/social";
import { integrations } from "@/features/settings/integrations";
import { moduleAccess, roles } from "@/lib/permissions";
import {
  canComposePosts,
  canSaveDraft,
  canSchedule,
  checkComposer,
  createPosts,
  engagementPercent,
  followerChange,
  localMinute,
  monthGrid,
  networkPeriod,
  postDate,
  postsByDay,
  postsInMonth,
  postTime,
  publishedPosts,
  shiftMonth,
  statTotals,
  textLength,
  textLimit,
  type ComposerForm,
} from "./logic";

const now = localMinute(company.now);
const form = (patch: Partial<ComposerForm> = {}): ComposerForm => ({
  networks: ["instagram"],
  text: "Antes e depois: trilho no cortineiro.",
  mediaIds: ["m-0147-after"],
  date: "2026-12-08",
  time: "18:30",
  ...patch,
});
const check = (f: ComposerForm) => checkComposer(f, socialMedia, socialAccounts, now);
const codes = (f: ComposerForm) => check(f).errors.map((e) => `${e.code}${e.network ? `:${e.network}` : ""}`);
const warnings = (f: ComposerForm) => check(f).warnings.map((w) => `${w.code}:${w.network}`);
const context = {
  media: socialMedia,
  accounts: socialAccounts,
  now,
  existingIds: socialPosts.map((p) => p.id),
};

describe("seed agrees with the rest of the demo", () => {
  it("the week 30/11–06/12 equals Marketing → Соцсети, network by network", () => {
    const week = networkPeriod(socialPosts, marketingPeriod);
    expect(week.map(({ network, posts, reach }) => ({ network, posts, reach }))).toEqual(
      socialWeek.map(({ network, posts, reach }) => ({ network, posts, reach })),
    );
  });

  it("every network has one account, served by a Settings integration", () => {
    expect(socialAccounts.map((a) => a.network)).toEqual([...socialNetworks]);
    for (const account of socialAccounts) {
      expect(integrations.some((i) => i.id === account.provider)).toBe(true);
    }
  });

  it("the last follower week is today and equals the accounts", () => {
    expect(followerWeeks.at(-1)?.week).toBe(company.today);
    for (const account of socialAccounts) {
      expect(followerWeeks.at(-1)?.counts[account.network]).toBe(account.followers);
    }
  });

  it("media come from known orders; post media exist", () => {
    const numbers = new Set([...orders.map((o) => o.number), ...scheduledJobs.map((j) => j.orderNumber)]);
    for (const m of socialMedia) expect(numbers.has(m.orderNumber)).toBe(true);
    const ids = new Set(socialMedia.map((m) => m.id));
    for (const p of socialPosts) for (const id of p.mediaIds) expect(ids.has(id)).toBe(true);
  });

  it("no published post uses a photo without consent; past posts are published, future ones are not", () => {
    const noConsent = new Set(socialMedia.filter((m) => !m.clientConsent).map((m) => m.id));
    for (const p of socialPosts) {
      expect(p.mediaIds.some((id) => noConsent.has(id))).toBe(false);
      const past = localMinute(p.at) <= now;
      expect(p.status === "published").toBe(past);
      expect(p.stats !== undefined).toBe(p.status === "published");
    }
  });

  it("TikTok posts are private until the audit", () => {
    for (const p of socialPosts.filter((x) => x.network === "tiktok")) expect(p.privateOnly).toBe(true);
  });
});

describe("calendar", () => {
  it("December 2026 starts on Tuesday 01/12 and fills whole Monday-first weeks", () => {
    const weeks = monthGrid("2026-12");
    expect(weeks).toHaveLength(5);
    expect(weeks[0][0]).toEqual({ date: "2026-11-30", inMonth: false });
    expect(weeks[0][1]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(weeks[1][0].date).toBe("2026-12-07");
    expect(weeks.at(-1)?.at(-1)).toEqual({ date: "2027-01-03", inMonth: false });
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("shifts months across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(shiftMonth("2026-12", -12)).toBe("2025-12");
  });

  it("groups posts per local day in time order", () => {
    const byDay = postsByDay(socialPosts);
    expect(byDay.get("2026-12-09")?.map((p) => p.network)).toEqual(["instagram", "facebook"]);
    expect(postDate(socialPosts[0])).toBe("2026-11-24");
    expect(postTime(socialPosts[0])).toBe("18:30");
    expect(postsInMonth(socialPosts, "2026-12").every((p) => p.at.startsWith("2026-12"))).toBe(true);
  });
});

describe("statistics", () => {
  it("lists published posts newest first and filters by network", () => {
    const all = publishedPosts(socialPosts);
    expect(all[0].id).toBe("p-11");
    expect(all.every((p) => p.status === "published")).toBe(true);
    expect(publishedPosts(socialPosts, "tiktok")).toEqual([]);
    expect(publishedPosts(socialPosts, "googleBusiness").map((p) => p.id)).toEqual(["p-08"]);
  });

  it("totals skip counters a network lacks and stay null when none has them", () => {
    const google = publishedPosts(socialPosts, "googleBusiness");
    expect(statTotals(google)).toEqual({
      views: 310,
      reach: 310,
      likes: null,
      comments: null,
      saves: null,
      shares: null,
    });
    const facebook = statTotals(publishedPosts(socialPosts, "facebook"));
    expect(facebook.saves).toBeNull();
    expect(facebook.reach).toBe(430 + 470 + 350);
  });

  it("engagement is whole percent of reach, null without reach", () => {
    expect(
      engagementPercent({ views: 2_580, reach: 1_640, likes: 102, comments: 9, saves: 27, shares: 6 }),
    ).toBe(9);
    expect(
      engagementPercent({ views: 1_340, reach: null, likes: 41, comments: 3, saves: null, shares: 6 }),
    ).toBeNull();
  });

  it("followers: change against last week; none for the Google profile", () => {
    expect(followerChange(followerWeeks, "instagram")).toEqual({ now: 1_284, change: 45 });
    expect(followerChange(followerWeeks, "googleBusiness")).toBeNull();
  });
});

describe("composer checks", () => {
  it("a complete Instagram post can be scheduled", () => {
    expect(codes(form())).toEqual([]);
    expect(canSchedule(check(form()))).toBe(true);
  });

  it("names what is missing", () => {
    expect(codes(form({ networks: [], text: " " }))).toEqual(["noNetwork", "emptyText"]);
    expect(codes(form({ mediaIds: [] }))).toEqual(["mediaRequired:instagram"]);
    expect(codes(form({ networks: ["tiktok", "youtube"] }))).toEqual([
      "videoRequired:tiktok",
      "videoRequired:youtube",
    ]);
    expect(codes(form({ networks: ["tiktok"], mediaIds: ["m-0147-video"] }))).toEqual([]);
  });

  it("refuses a photo without the client's consent, even for a draft", () => {
    const f = form({ mediaIds: ["m-0148-after"] });
    expect(codes(f)).toEqual(["noConsent"]);
    expect(canSaveDraft(check(f))).toBe(false);
  });

  it("checks the text length of each network", () => {
    const text = "a".repeat(textLimit.googleBusiness + 1);
    expect(codes(form({ networks: ["facebook", "googleBusiness"], text, mediaIds: [] }))).toEqual([
      "textTooLong:googleBusiness",
    ]);
    expect(textLength("👍🏽 ok")).toBe(5);
  });

  it("refuses a time that has passed or is missing", () => {
    expect(codes(form({ date: "2026-12-07", time: "17:42" }))).toEqual(["pastTime"]);
    expect(codes(form({ date: "2026-12-07", time: "17:43" }))).toEqual([]);
    expect(codes(form({ time: "" }))).toEqual(["badTime"]);
  });

  it("warns per network: TikTok private, Google waits for API access, YouTube quota", () => {
    const f = form({ networks: [...socialNetworks], mediaIds: ["m-0147-video"] });
    expect(warnings(f)).toEqual([
      "apiAccess:googleBusiness",
      "privateUntilAudit:tiktok",
      "uploadQuota:youtube",
    ]);
    expect(codes(f)).toEqual([]);
  });

  it("a draft needs only a network and a text", () => {
    const f = form({ networks: ["youtube"], mediaIds: [], date: "2026-12-01" });
    expect(canSchedule(check(f))).toBe(false);
    expect(canSaveDraft(check(f))).toBe(true);
  });
});

describe("createPosts", () => {
  it("makes one post per network with new ids; TikTok is private", () => {
    const created = createPosts(
      "owner",
      form({ networks: ["tiktok", "instagram"], mediaIds: ["m-0147-video"] }),
      "schedule",
      context,
    );
    expect(created.map((p) => [p.network, p.status])).toEqual([
      ["instagram", "scheduled"],
      ["tiktok", "scheduled"],
    ]);
    expect(created.map((p) => p.id)).toEqual(["p-20", "p-21"]);
    expect(created[1].privateOnly).toBe(true);
    expect(created[0].privateOnly).toBeUndefined();
    expect(created[0].at).toBe("2026-12-08T18:30:00-03:00");
    expect(created[0].stats).toBeUndefined();
  });

  it("shortens a long first line for the calendar chip", () => {
    const [post] = createPosts(
      "owner",
      form({ text: "Instalação completa de trilhos em Balneário\nsegunda linha" }),
      "draft",
      context,
    );
    expect(post.status).toBe("draft");
    expect(post.title.ru).toBe("Instalação completa de tril…");
    expect([...post.title.ru]).toHaveLength(28);
  });

  it("refuses an invalid form even if the screen lets it through", () => {
    expect(() => createPosts("owner", form({ mediaIds: [] }), "schedule", context)).toThrow(/mediaRequired/);
    expect(() => createPosts("owner", form({ mediaIds: ["m-0148-after"] }), "draft", context)).toThrow(
      /noConsent/,
    );
  });

  it("only the roles that edit Social in the role matrix compose posts", () => {
    for (const role of roles) {
      expect(canComposePosts(role)).toBe(moduleAccess(role, "social").edit);
      if (!canComposePosts(role)) {
        expect(() => createPosts(role, form(), "schedule", context)).toThrow(/cannot compose/);
      }
    }
    expect(roles.filter(canComposePosts)).toEqual(["owner"]);
  });

  it("skips ids already taken", () => {
    const existing: SocialPost[] = [...socialPosts, { ...socialPosts[0], id: "p-20" }];
    const [post] = createPosts("owner", form(), "schedule", {
      ...context,
      existingIds: existing.map((p) => p.id),
    });
    expect(post.id).toBe("p-21");
  });
});
