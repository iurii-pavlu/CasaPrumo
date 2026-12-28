/**
 * What the installer phone app (`/m`) reads (B-21a): today's jobs with their
 * progress, the next 7 days, the month and the payout. One shape for both
 * sources: the Phase A demo set below, or PostgreSQL through
 * `src/server/installer/day.ts` (the person's own jobs only, B-11).
 */
import { company } from "@/demo/company";
import { installerAgenda, installerJobsToday, installerProfile } from "@/demo/installer";
import { defaultMeasurementTemplates } from "@/lib/measurements";
import type { InstallerAgendaJob, InstallerJob, InstallerSkillId } from "@/demo/types";
import { createWorkday, MIN_PHOTOS_AFTER, type JobProgress } from "./job-flow";
import type { PhoneMeasurements } from "./measure-form";

export interface InstallerProfileView {
  /** The signed-in person's name; null in the demo ("Мастер 1"). */
  name: string | null;
  /** Null with the database: grade, target and skills have no columns yet (team.ts). */
  grade: "junior" | "pleno" | "senior" | null;
  monthlyTarget: number | null;
  skills: { id: InstallerSkillId; confirmed: boolean }[];
  month: {
    /** Jobs finished this month (the "on time" line counts out of these). */
    jobsWorked: number;
    minutesWorked: number;
    onTimeJobs: number;
    /** Null when the reader may not see reviews (an installer reads no review rows, B-11). */
    fiveStarReviews: number | null;
  };
  /** The next payout that is due; null when none is open. */
  payout: { accruedCents: number; nextPayoutDate: string } | null;
}

/** A visit of another installer that the person helps on: what they need to get there. */
export interface InstallerHelpVisit {
  id: string;
  orderNumber: string;
  /** São Paulo date "2026-12-23". */
  date: string;
  /** Local time HH:mm. */
  time: string;
  clientFirstName: string;
  place: string;
  district: string;
  cityId: InstallerJob["cityId"];
  accessStatus: InstallerJob["accessStatus"];
  summary: string;
  /** The lead's name: the one who starts and finishes the visit. */
  leadName: string;
  /** The lead started it and has not finished. */
  running: boolean;
}

export interface InstallerData {
  source: "demo" | "db";
  /** São Paulo date "2026-12-07". */
  today: string;
  /** Today's jobs in route order (a job started earlier and not finished comes too). */
  jobs: InstallerJob[];
  progress: Record<string, JobProgress>;
  /** What was measured on the orders of today's jobs, and the forms to measure with (C-08). */
  measurements: PhoneMeasurements;
  /** The next 7 days after today. */
  agenda: InstallerAgendaJob[];
  /**
   * Visits the person helps on (B1c, owner's decision of 22/12/2026): read-only, today and the
   * next 7 days. Only the lead starts, finishes and shows the Pix. Empty in the demo.
   */
  helping?: InstallerHelpVisit[];
  /** Paid orders this month the person worked on. */
  doneThisMonth: number;
  /** Setting `jobs.rules` (BACKEND §4.4). */
  minPhotosAfter: number;
  /** Pix runs on the bank mock (no Banco Inter account yet): the app shows "Pix test mode" (B-23). */
  pixTestMode: boolean;
  profile: InstallerProfileView;
}

/** The Phase A prototype: three jobs in BC, two checklist items already ticked (mockup state). */
export const demoInstallerData: InstallerData = {
  source: "demo",
  today: company.today,
  jobs: [...installerJobsToday],
  progress: createWorkday(installerJobsToday, installerProfile.monthlyTarget.done, [
    "vacuum",
    "floorProtection",
  ]).jobs,
  // Measured on the device only, until the page is reloaded.
  measurements: { templates: defaultMeasurementTemplates, byJob: {} },
  agenda: [...installerAgenda],
  doneThisMonth: installerProfile.monthlyTarget.done,
  minPhotosAfter: MIN_PHOTOS_AFTER,
  // The demo makes no charge at all: its QR is a drawing and its payment a button.
  pixTestMode: false,
  profile: {
    name: null,
    grade: installerProfile.grade,
    monthlyTarget: installerProfile.monthlyTarget.target,
    skills: installerProfile.skills,
    month: { ...installerProfile.month, jobsWorked: installerProfile.monthlyTarget.done },
    payout: installerProfile.payout,
  },
};
