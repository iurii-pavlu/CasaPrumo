import { describe, expect, it } from "vitest";
import { isUnsettled, siteFigures, type SiteDay } from "./site-traffic";

const day = (date: string, more: Partial<SiteDay> = {}): SiteDay => ({
  date,
  cityId: null,
  sessions: 10,
  whatsappClicks: 1,
  aiSessions: 2,
  aiWhatsappClicks: 0,
  ...more,
});
const WEEK = { from: "2027-01-04", to: "2027-01-10" };

describe("the site card's figures (C-24)", () => {
  it("adds up the period's days only, for any city when the site is counted whole", () => {
    const days = [day("2027-01-03"), day("2027-01-04"), day("2027-01-10"), day("2027-01-11")];
    const week = { days: 2, sessions: 20, whatsappClicks: 2, clickSessions: 20, aiSessions: 4 };
    expect(siteFigures(days, WEEK, "all")).toEqual(week);
    expect(siteFigures(days, WEEK, "blumenau")).toEqual(week);
    const own = [
      day("2027-01-05", { cityId: "blumenau" }),
      day("2027-01-05", { cityId: "balneario-camboriu" }),
    ];
    expect(siteFigures(own, WEEK, "blumenau")).toMatchObject({ sessions: 10 });
  });

  it("keeps «not known» apart from zero, and counts the conversion from the days it is known for", () => {
    expect(siteFigures([day("2027-01-11")], WEEK, "all")).toBeNull();
    const silent = day("2027-01-05", { whatsappClicks: null, aiSessions: null });
    expect(siteFigures([silent], WEEK, "all")).toMatchObject({
      sessions: 10,
      whatsappClicks: null,
      aiSessions: null,
    });
    expect(siteFigures([silent, day("2027-01-06")], WEEK, "all")).toMatchObject({
      sessions: 20,
      whatsappClicks: 1,
      clickSessions: 10,
      aiSessions: 2,
    });
  });

  it("says that the last two days are still being counted", () => {
    expect(["2027-01-14", "2027-01-13", "2027-01-12"].map((to) => isUnsettled(to, "2027-01-14"))).toEqual([
      true,
      true,
      false,
    ]);
  });
});
