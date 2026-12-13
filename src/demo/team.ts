/**
 * Demo seed for Team (S-15, A-29). One record per person of `people` in
 * company.ts, shaped like `users` plus the person-card fields of
 * docs/PLANNER_DEV.md §5.6. Everything is invented (LGPD).
 *
 * Only installers carry a grade, a monthly target, skills and stats; the
 * contractor and the accountant are external and have none.
 */
import { installerProfile } from "./installer";
import type { InstallerSkillId, LocalizedText } from "./types";

export type MemberStatus = "active" | "inactive";

/** Month-to-date stats from verified events only (docs/PLANNER_DEV.md §5.6). */
export interface MemberStats {
  /** Jobs closed: order paid (Pix confirmed). */
  jobsDone: number;
  /** Revenue of those jobs, integer centavos. */
  revenueCents: number;
  /** Stars of confirmed client reviews. */
  reviewStars: readonly number[];
  /** Jobs started on time (start time recorded). */
  onTimeJobs: number;
  /** Jobs that needed a return visit. */
  reworkJobs: number;
}

export interface TeamMember {
  /** `people[].id` from company.ts. */
  personId: string;
  position: LocalizedText;
  status: MemberStatus;
  /** ISO date the person started. */
  since: string;
  grade?: "junior" | "pleno" | "senior";
  monthlyTarget?: { done: number; target: number };
  /** Paid 5★ jobs of each skill type, all time. */
  skillJobs?: Partial<Record<InstallerSkillId, number>>;
  stats?: MemberStats;
}

/**
 * Team settings. Rankings between people are off by default
 * (docs/PLANNER_DEV.md §5.6); the switch lives in Settings → Company (A-28).
 * A skill is confirmed by this many paid 5★ jobs of its type (configurable).
 */
export const teamSettings = { showRankings: false, skillConfirmJobs: 3 } as const;

/**
 * December month to date (01–07/12). Jobs, on-time count and the target are
 * the installer app's figures (S-28 Perfil). The ledger holds fewer paid
 * installer jobs in December (5): the same seed gap as the payout, left to
 * the A-36 cross-screen check.
 */
export const teamMembers: readonly TeamMember[] = [
  {
    personId: "owner",
    position: { ru: "Основатель, продажи и замеры", "pt-BR": "Fundador, vendas e medições" },
    status: "active",
    since: "2026-11-01",
  },
  {
    personId: installerProfile.personId,
    position: { ru: "Монтажник", "pt-BR": "Instalador" },
    status: "active",
    since: "2026-11-01",
    grade: installerProfile.grade,
    monthlyTarget: installerProfile.monthlyTarget,
    skillJobs: { curtains: 7, blinds: 4, tvMount: 3, shelves: 3, drywall: 1 },
    stats: {
      jobsDone: installerProfile.monthlyTarget.done,
      revenueCents: 605_000,
      reviewStars: [5, 5, 5, 5, 4],
      onTimeJobs: installerProfile.month.onTimeJobs,
      reworkJobs: 0,
    },
  },
  {
    personId: "contractor-ads",
    position: { ru: "Реклама Meta и Google, подрядчик", "pt-BR": "Anúncios Meta e Google, terceirizado" },
    status: "active",
    since: "2026-11-20",
  },
  {
    personId: "contractor-content",
    position: { ru: "Видео для соцсетей, подрядчик", "pt-BR": "Vídeos para redes sociais, terceirizado" },
    status: "active",
    since: "2026-11-23",
  },
  {
    personId: "accountant",
    position: { ru: "Бухгалтер, внешний", "pt-BR": "Contador, externo" },
    status: "active",
    since: "2026-11-01",
  },
];
