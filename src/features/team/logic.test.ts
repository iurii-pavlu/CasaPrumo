import { describe, expect, it } from "vitest";
import { people } from "@/demo/company";
import { payModels } from "@/demo/finance";
import { toolRecords } from "@/demo/stock";
import { teamMembers } from "@/demo/team";
import { roles } from "@/lib/permissions";
import type { TeamData } from "./data";
import { deriveStats, installerSkillsAgree, personCardFor, skillRows, teamFor } from "./logic";

const data: TeamData = { people, members: teamMembers, payModels, tools: toolRecords };
const teamIds = teamMembers.map((m) => m.personId);

describe("team access", () => {
  it("only the owner reads the team", () => {
    for (const role of roles) {
      const rows = teamFor(role, data);
      if (role === "owner") expect(rows).toHaveLength(5);
      else expect(rows).toEqual([]);
    }
  });

  it("person cards follow the same rule", () => {
    for (const role of roles) {
      const card = personCardFor(role, "installer-1", data);
      if (role === "owner") expect(card?.person.id).toBe("installer-1");
      else expect(card).toBeNull();
    }
    expect(personCardFor("owner", "nobody", data)).toBeNull();
  });

  it("has a page id for every member", () => {
    expect(teamIds).toEqual(["owner", "installer-1", "contractor-ads", "contractor-content", "accountant"]);
  });
});

describe("rankings", () => {
  it("are hidden by default: seed order, no places", () => {
    const rows = teamFor("owner", data);
    expect(rows.map((r) => r.person.id)).toEqual(teamIds);
    expect(rows.every((r) => r.place === undefined)).toBe(true);
  });

  it("give places only to people with stats when switched on", () => {
    const rows = teamFor("owner", data, true);
    expect(rows.find((r) => r.person.id === "installer-1")?.place).toBe(1);
    expect(rows.filter((r) => r.place !== undefined)).toHaveLength(1);
  });
});

describe("person card", () => {
  const card = personCardFor("owner", "installer-1", data)!;

  it("derives stats from verified events", () => {
    expect(card.stats).toEqual({
      jobsDone: 11,
      revenueCents: 605_000,
      averageTicketCents: 55_000,
      ratingTenths: 48,
      reviews: 5,
      punctualityPct: 91,
      reworkPct: 0,
    });
  });

  it("handles a month without jobs or reviews", () => {
    expect(
      deriveStats({ jobsDone: 0, revenueCents: 0, reviewStars: [], onTimeJobs: 0, reworkJobs: 0 }),
    ).toMatchObject({ averageTicketCents: 0, ratingTenths: null, punctualityPct: 0, reworkPct: 0 });
  });

  it("confirms a skill from the paid 5★ job threshold", () => {
    expect(card.skills.map((s) => [s.id, s.jobs, s.confirmed])).toEqual([
      ["curtains", 7, true],
      ["blinds", 4, true],
      ["tvMount", 3, true],
      ["shelves", 3, true],
      ["drywall", 1, false],
    ]);
    const member = teamMembers[1];
    expect(skillRows(member, 4).filter((s) => s.confirmed)).toHaveLength(2);
  });

  it("agrees with the installer app's skills", () => {
    expect(installerSkillsAgree(teamMembers)).toBe(true);
  });

  it("shows the pay model type and tools held now", () => {
    expect(card.payModel?.type).toBe("pct_of_job");
    expect(card.tools.map((t) => t.id)).toEqual(["drill", "vacuum", "laser-level"]);
  });

  it("has no grade, stats or pay model for external people", () => {
    const accountant = personCardFor("owner", "accountant", data)!;
    expect(accountant.member.grade).toBeUndefined();
    expect(accountant.stats).toBeNull();
    expect(accountant.payModel).toBeNull();
    expect(accountant.skills).toEqual([]);
  });
});
