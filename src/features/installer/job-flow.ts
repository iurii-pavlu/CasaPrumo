/**
 * Installer workday state (docs/BACKEND.md 4.4): ready → Start (records
 * started_at) → after photos → Finish → Pix QR → paid (the Banco Inter webhook
 * confirms it from B-24; in the demo a button). Pure functions, unit-tested.
 * With the database (B-21a) the server decides every step and the screen
 * applies its answer with `sync`; the local steps run only in the demo.
 */

import type { ChecklistItemId } from "@/demo/types";
import type { PhotoConsentAnswer } from "@/features/photo-consent/consent";

/** Default of the setting "min photos after" (docs/BACKEND.md 4.4, `jobs.rules` from B-21a). */
export const MIN_PHOTOS_AFTER = 2;

/** Items every job's checklist asks for before Finish (docs/03_screens.md S-26). */
export const JOB_CHECKLIST: readonly ChecklistItemId[] = ["vacuum", "floorProtection", "photos"];

export type JobStatus = "ready" | "running" | "awaitingPayment" | "paid";

/**
 * The order's Pix charge as the phone shows it after Finish (B-23,
 * docs/BACKEND.md §4.4). The server decides the amount (what is still due) and
 * the charge; `testMode` is true when the charge came from the bank mock
 * (no Banco Inter account yet), whose QR no bank app can pay.
 */
export type PixView =
  | {
      state: "active";
      amountCents: number;
      /** "Pix Copia e Cola" text the QR encodes. */
      qrPayload: string;
      /** ISO time the QR stops being payable. */
      expiresAt: string;
      testMode: boolean;
    }
  /** The QR ran out before it was paid: Finish again asks for a new one. */
  | { state: "expired"; amountCents: number; testMode: boolean }
  /** The bank has the charge paid; the order turns paid when the payment is booked (B-24). */
  | { state: "confirming"; amountCents: number; testMode: boolean }
  /** No QR yet (the bank did not answer at Finish): Finish again asks for one. */
  | { state: "missing" }
  | { state: "error"; code: PixErrorCode };

/** Why the phone has no QR: the bank was unreachable, the charge no longer matches, or another failure. */
export type PixErrorCode = "PIX_UNAVAILABLE" | "CHARGE_STALE" | "FAILED";

/** A photo of the job before or after the work (B-21b). */
export type PhotoKind = "before" | "after";

/** A stored photo of the job: shown from `/api/jobs/<job>/photos/<id>` (B-21b). */
export interface JobPhoto {
  id: string;
  kind: PhotoKind;
}

export interface JobProgress {
  status: JobStatus;
  /** Items that must be ticked before Finish. */
  required: ChecklistItemId[];
  checked: ChecklistItemId[];
  photosAfter: number;
  /** With the database: photos before the work (optional, never needed for Finish). */
  photosBefore?: number;
  /** With the database: the stored photos, oldest first (B-21b). */
  photos?: JobPhoto[];
  /** What the order's client answered about photos in marketing (C-03); null: not asked, so «no». */
  photoConsent?: PhotoConsentAnswer | null;
  /** The client said «no» to the office: only the owner or a manager changes it (C-03). */
  photoConsentLocked?: boolean;
  startedAt?: string;
  finishedAt?: string;
  paidAt?: string;
  /** With the database: the order's Pix charge while it waits for payment (B-23). */
  pix?: PixView;
}

export interface Workday {
  jobs: Record<string, JobProgress>;
  order: string[];
  currentId: string | null;
  /** Monthly target counter, increments when a job is paid. */
  doneThisMonth: number;
  /** Setting "min photos after" (`jobs.rules`). */
  minPhotosAfter: number;
}

export type WorkdayAction =
  | { type: "toggleCheck"; item: ChecklistItemId }
  | { type: "start"; at: string }
  | { type: "addPhoto" }
  /** The client's answer about the photos, asked before Finish (C-03). */
  | { type: "photoConsent"; answer: PhotoConsentAnswer }
  | { type: "finish"; at: string }
  | { type: "paymentReceived"; at: string }
  | { type: "next" }
  /** The server's answer for one job (B-21a): replaces its progress as it is. */
  | { type: "sync"; id: string; progress: JobProgress }
  /** Fresh data from the server (a reload): the whole day again. */
  | { type: "reset"; workday: Workday }
  /** Open another job of the day (one that waits for its Pix), unless one is running. */
  | { type: "select"; id: string };

export function createWorkday(
  jobs: readonly { id: string; checklist: readonly ChecklistItemId[] }[],
  doneThisMonth: number,
  initialChecked: ChecklistItemId[] = [],
  minPhotosAfter: number = MIN_PHOTOS_AFTER,
): Workday {
  const progress: Record<string, JobProgress> = {};
  for (const job of jobs) {
    progress[job.id] = {
      status: "ready",
      required: [...job.checklist],
      checked: initialChecked.filter((i) => job.checklist.includes(i)),
      photosAfter: 0,
    };
  }
  const order = jobs.map((j) => j.id);
  return { jobs: progress, order, currentId: order[0] ?? null, doneThisMonth, minPhotosAfter };
}

/**
 * The day as the server stored it. The job on screen: the one running, else
 * the first not started, else the first waiting for its Pix (a finished job
 * never blocks the next one after a reload).
 */
export function workdayFrom(
  order: readonly string[],
  progress: Record<string, JobProgress>,
  doneThisMonth: number,
  minPhotosAfter: number,
): Workday {
  const ids = order.filter((id) => progress[id]);
  const first = (status: JobStatus) => ids.find((id) => progress[id].status === status);
  const currentId = first("running") ?? first("ready") ?? first("awaitingPayment") ?? null;
  return { jobs: { ...progress }, order: ids, currentId, doneThisMonth, minPhotosAfter };
}

export function missingChecklist(job: JobProgress): ChecklistItemId[] {
  return job.required.filter((i) => !job.checked.includes(i));
}

/** Finish needs the after-photos (setting) and the full checklist (docs/03_screens.md S-26). */
export function canFinish(job: JobProgress, minPhotosAfter: number = MIN_PHOTOS_AFTER): boolean {
  return job.status === "running" && job.photosAfter >= minPhotosAfter && missingChecklist(job).length === 0;
}

function updateCurrent(state: Workday, patch: (job: JobProgress) => JobProgress | null): Workday {
  if (!state.currentId) return state;
  const job = state.jobs[state.currentId];
  const next = patch(job);
  if (!next || next === job) return state;
  return { ...state, jobs: { ...state.jobs, [state.currentId]: next } };
}

export function workdayReducer(state: Workday, action: WorkdayAction): Workday {
  switch (action.type) {
    case "toggleCheck":
      return updateCurrent(state, (job) => {
        if (job.status === "paid") return null;
        const has = job.checked.includes(action.item);
        return {
          ...job,
          checked: has ? job.checked.filter((i) => i !== action.item) : [...job.checked, action.item],
        };
      });
    case "start":
      return updateCurrent(state, (job) =>
        job.status === "ready" ? { ...job, status: "running", startedAt: action.at } : null,
      );
    case "addPhoto":
      return updateCurrent(state, (job) =>
        job.status === "running" ? { ...job, photosAfter: job.photosAfter + 1 } : null,
      );
    case "photoConsent":
      return updateCurrent(state, (job) =>
        job.status === "running" && !job.photoConsentLocked ? { ...job, photoConsent: action.answer } : null,
      );
    case "finish":
      return updateCurrent(state, (job) =>
        canFinish(job, state.minPhotosAfter)
          ? { ...job, status: "awaitingPayment", finishedAt: action.at }
          : null,
      );
    case "paymentReceived": {
      const current = state.currentId ? state.jobs[state.currentId] : undefined;
      if (!current || current.status !== "awaitingPayment") return state;
      const next = updateCurrent(state, (job) => ({ ...job, status: "paid", paidAt: action.at }));
      return { ...next, doneThisMonth: state.doneThisMonth + 1 };
    }
    case "sync": {
      if (!state.jobs[action.id]) return state;
      return { ...state, jobs: { ...state.jobs, [action.id]: action.progress } };
    }
    case "reset":
      return action.workday;
    case "select": {
      const current = state.currentId ? state.jobs[state.currentId] : undefined;
      if (!state.jobs[action.id] || current?.status === "running") return state;
      return { ...state, currentId: action.id };
    }
    case "next": {
      const current = state.currentId ? state.jobs[state.currentId] : undefined;
      if (!current || current.status !== "paid") return state;
      const nextId = state.order.find((id) => state.jobs[id].status !== "paid") ?? null;
      return { ...state, currentId: nextId };
    }
  }
}
