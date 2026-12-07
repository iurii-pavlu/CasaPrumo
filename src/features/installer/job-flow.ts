/**
 * Installer workday state for the Phase A prototype (docs/BACKEND.md 4.4):
 * ready → Start (records started_at) → after photos → Finish → Pix QR →
 * paid (in Phase B the Banco Inter webhook confirms it; here a demo button).
 * Pure functions so the rules are unit-tested and reusable in Phase B.
 */

import type { ChecklistItemId } from "@/demo/types";

/** Setting "min photos after" (docs/BACKEND.md 4.4), default 2. */
export const MIN_PHOTOS_AFTER = 2;

export type JobStatus = "ready" | "running" | "awaitingPayment" | "paid";

export interface JobProgress {
  status: JobStatus;
  /** Items that must be ticked before Finish. */
  required: ChecklistItemId[];
  checked: ChecklistItemId[];
  photosAfter: number;
  startedAt?: string;
  finishedAt?: string;
  paidAt?: string;
}

export interface Workday {
  jobs: Record<string, JobProgress>;
  order: string[];
  currentId: string | null;
  /** Monthly target counter, increments when a job is paid. */
  doneThisMonth: number;
}

export type WorkdayAction =
  | { type: "toggleCheck"; item: ChecklistItemId }
  | { type: "start"; at: string }
  | { type: "addPhoto" }
  | { type: "finish"; at: string }
  | { type: "paymentReceived"; at: string }
  | { type: "next" };

export function createWorkday(
  jobs: readonly { id: string; checklist: readonly ChecklistItemId[] }[],
  doneThisMonth: number,
  initialChecked: ChecklistItemId[] = [],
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
  return { jobs: progress, order, currentId: order[0] ?? null, doneThisMonth };
}

export function missingChecklist(job: JobProgress): ChecklistItemId[] {
  return job.required.filter((i) => !job.checked.includes(i));
}

/** Finish needs the after-photos (setting) and the full checklist (docs/03_screens.md S-26). */
export function canFinish(job: JobProgress): boolean {
  return (
    job.status === "running" && job.photosAfter >= MIN_PHOTOS_AFTER && missingChecklist(job).length === 0
  );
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
    case "finish":
      return updateCurrent(state, (job) =>
        canFinish(job) ? { ...job, status: "awaitingPayment", finishedAt: action.at } : null,
      );
    case "paymentReceived": {
      const current = state.currentId ? state.jobs[state.currentId] : undefined;
      if (!current || current.status !== "awaitingPayment") return state;
      const next = updateCurrent(state, (job) => ({ ...job, status: "paid", paidAt: action.at }));
      return { ...next, doneThisMonth: state.doneThisMonth + 1 };
    }
    case "next": {
      const current = state.currentId ? state.jobs[state.currentId] : undefined;
      if (!current || current.status !== "paid") return state;
      const nextId = state.order.find((id) => state.jobs[id].status !== "paid") ?? null;
      return { ...state, currentId: nextId };
    }
  }
}
