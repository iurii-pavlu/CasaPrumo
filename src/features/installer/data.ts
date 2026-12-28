/**
 * What the installer phone app (`/m`) reads (B-21a): today's jobs with their
 * progress, the next 7 days, the month and the payout. One shape for both
 * sources: the Phase A demo set below, or PostgreSQL through
 * `src/server/installer/day.ts` (the person's own jobs only, B-11).
 */
import { company } from "@/demo/company";
import { scheduledJobs } from "@/demo/jobs";
import { installerAgenda, installerJobsToday, installerProfile } from "@/demo/installer";
import { demoPoints } from "@/demo/places";
import { mapsTarget } from "@/features/orders/client-place";
import { cityNamePt } from "@/lib/city-names";
import type { GeoPoint } from "@/lib/geo";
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

/** One visit of the day's route (MAP-2): where to go and when. */
export interface RouteStop {
  /** The visit's id (`jobs.id`); today's own ones are also in `jobs`. */
  id: string;
  orderNumber: string;
  /** São Paulo date; a visit started earlier and still running counts for today. */
  date: string;
  /** Local time HH:mm. */
  time: string;
  clientFirstName: string;
  place: string;
  district: string;
  cityId: InstallerJob["cityId"];
  accessStatus: InstallerJob["accessStatus"];
  summary: string;
  /** Where the pin stands; null when the office entered no point. */
  point: GeoPoint | null;
  /** What the navigator looks for (`mapsTarget`); null when no address is known. */
  target: string | null;
  /** The lead's name on a visit the person only helps on; null on their own. */
  leadName: string | null;
  state: "planned" | "running" | "done";
}

/** The order the visits are driven in: day by day, by the agreed time. */
export const inRouteOrder = (stops: readonly RouteStop[]): RouteStop[] =>
  [...stops].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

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
  /** The visits of today and the next 7 days in driving order, helping ones included (MAP-2). */
  route: RouteStop[];
  /** Paid orders this month the person worked on. */
  doneThisMonth: number;
  /** Setting `jobs.rules` (BACKEND §4.4). */
  minPhotosAfter: number;
  /** Pix runs on the bank mock (no Banco Inter account yet): the app shows "Pix test mode" (B-23). */
  pixTestMode: boolean;
  profile: InstallerProfileView;
}

/** Only what the route needs of the demo's jobs: today's from the phone, later days from the schedule. */
const demoRoute: RouteStop[] = inRouteOrder(
  [
    ...installerJobsToday.map((j) => ({ ...j, date: company.today, time: j.scheduledTime })),
    ...scheduledJobs
      .filter((j) => j.installerId === installerProfile.personId && j.date > company.today)
      .map((j) => ({ ...j, summary: `${j.title["pt-BR"]} · ${j.district}` })),
  ].map((j) => {
    const point = demoPoints[j.orderNumber] ?? null;
    return {
      id: j.id,
      orderNumber: j.orderNumber,
      date: j.date,
      time: j.time,
      clientFirstName: j.clientFirstName,
      place: j.place,
      district: j.district,
      cityId: j.cityId,
      accessStatus: j.accessStatus,
      summary: j.summary,
      point,
      target: mapsTarget({ condo: j.place, district: j.district, point }, cityNamePt[j.cityId]),
      leadName: null,
      state: "planned" as const,
    };
  }),
);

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
  route: demoRoute,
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
