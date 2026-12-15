/**
 * Team (S-15): the only way screens read the team. Everything goes through
 * `canAccess(role, "team")` of the shared role matrix, so a role without
 * access gets no rows even if a screen forgets to hide the section. The
 * installer sees their own card in the app (S-28 Perfil), not here. Phase B
 * keeps the same check in the team service (docs/BACKEND.md §7).
 */
import type { PayModel } from "@/demo/finance";
import { installerProfile } from "@/demo/installer";
import type { ToolRecord } from "@/demo/stock";
import { teamSettings, type MemberStats, type TeamMember } from "@/demo/team";
import type { InstallerSkillId, Person } from "@/demo/types";
import type { Role } from "@/demo/types";
import { wholePercent } from "@/lib/money";
import { canAccess } from "@/lib/permissions";
import type { TeamData } from "./data";

export interface TeamRow {
  person: Person;
  member: TeamMember;
  /** Place by jobs done; only when rankings are switched on. */
  place?: number;
}

export interface SkillRow {
  id: InstallerSkillId;
  /** Paid 5★ jobs of this type. */
  jobs: number;
  confirmed: boolean;
}

export interface DerivedStats {
  jobsDone: number;
  revenueCents: number;
  /** Integer centavos; 0 without jobs. */
  averageTicketCents: number;
  /** Average stars × 10 (48 = 4,8); null without reviews. */
  ratingTenths: number | null;
  reviews: number;
  /** Whole percent of jobs started on time. */
  punctualityPct: number;
  /** Whole percent of jobs that needed a return visit. */
  reworkPct: number;
}

export interface PersonCard extends TeamRow {
  skills: SkillRow[];
  stats: DerivedStats | null;
  payModel: PayModel | null;
  tools: ToolRecord[];
}

const none: readonly never[] = Object.freeze([]);

function rowsOf({ members, people }: TeamData, showRankings: boolean): TeamRow[] {
  const rows = members.flatMap((member) => {
    const person = people.find((p) => p.id === member.personId);
    return person ? [{ person, member }] : [];
  });
  if (!showRankings) return rows;
  const ranked = rows
    .filter((r) => r.member.stats)
    .sort((a, b) => (b.member.stats?.jobsDone ?? 0) - (a.member.stats?.jobsDone ?? 0));
  return rows.map((r) => {
    const i = ranked.indexOf(r);
    return i === -1 ? r : { ...r, place: i + 1 };
  });
}

/**
 * Team list for a role: everyone in seed order for the owner, nothing for
 * the other roles. Rankings (a place per person) only when the setting is on.
 */
export function teamFor(
  role: Role,
  data: TeamData,
  showRankings: boolean = teamSettings.showRankings,
): readonly TeamRow[] {
  return canAccess(role, "team") ? rowsOf(data, showRankings) : none;
}

/** Skills with the paid 5★ jobs behind them; confirmed from the threshold on. */
export function skillRows(member: TeamMember, threshold: number = teamSettings.skillConfirmJobs): SkillRow[] {
  return Object.entries(member.skillJobs ?? {}).map(([id, jobs = 0]) => ({
    id: id as InstallerSkillId,
    jobs,
    confirmed: jobs >= threshold,
  }));
}

export function deriveStats(stats: MemberStats): DerivedStats {
  const { jobsDone, revenueCents, reviewStars, onTimeJobs, reworkJobs } = stats;
  const starSum = reviewStars.reduce((s, v) => s + v, 0);
  return {
    jobsDone,
    revenueCents,
    averageTicketCents: jobsDone === 0 ? 0 : Math.round(revenueCents / jobsDone),
    ratingTenths: reviewStars.length === 0 ? null : Math.round((starSum * 10) / reviewStars.length),
    reviews: reviewStars.length,
    punctualityPct: wholePercent(onTimeJobs, jobsDone),
    reworkPct: wholePercent(reworkJobs, jobsDone),
  };
}

/** Tools the person holds now (issued and not returned). */
export function toolsHeldBy(personId: string, tools: readonly ToolRecord[]): ToolRecord[] {
  return tools.filter((t) => t.issuedTo === personId && t.returnedAt === null);
}

/** Person card for a role, or null when the role may not see Team or the id is unknown. */
export function personCardFor(role: Role, personId: string, data: TeamData): PersonCard | null {
  const row = teamFor(role, data).find((r) => r.person.id === personId);
  if (!row) return null;
  return {
    ...row,
    skills: skillRows(row.member),
    stats: row.member.stats ? deriveStats(row.member.stats) : null,
    payModel: data.payModels.find((m) => m.personId === personId) ?? null,
    tools: toolsHeldBy(personId, data.tools),
  };
}

/** The installer app's skills must agree with the matrix (S-28 Perfil, demo set). */
export function installerSkillsAgree(members: readonly TeamMember[]): boolean {
  const member = members.find((m) => m.personId === installerProfile.personId);
  if (!member) return false;
  const rows = skillRows(member);
  return installerProfile.skills.every((s) => rows.find((r) => r.id === s.id)?.confirmed === s.confirmed);
}
