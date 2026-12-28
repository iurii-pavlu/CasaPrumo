"use client";

import { createContext, useCallback, useContext, useReducer, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { jobAction } from "./actions";
import type { InstallerData } from "./data";
import {
  workdayFrom,
  workdayReducer,
  type JobProgress,
  type PhotoKind,
  type Workday,
  type WorkdayAction,
} from "./job-flow";

export type PhotoErrorCode =
  | "TOO_LARGE"
  | "UNSUPPORTED_IMAGE"
  | "NOT_AN_IMAGE"
  | "EMPTY"
  | "FILE_STORAGE_OFF"
  | "TOO_MANY_PHOTOS"
  | "NOT_STARTED"
  | "ALREADY_FINISHED"
  | "JOB_NOT_FOUND"
  | "ORDER_NOT_READY"
  | "ORDER_CLOSED";

/** Photos on their way to the server: which kind and how many of how many. */
export interface PhotoUpload {
  kind: PhotoKind;
  done: number;
  total: number;
}

/** Codes the photo upload answers (BACKEND §6), each with its message under `installer.photos.errors`. */
export const PHOTO_ERRORS: ReadonlySet<string> = new Set<PhotoErrorCode>([
  "TOO_LARGE",
  "UNSUPPORTED_IMAGE",
  "NOT_AN_IMAGE",
  "EMPTY",
  "FILE_STORAGE_OFF",
  "TOO_MANY_PHOTOS",
  "NOT_STARTED",
  "ALREADY_FINISHED",
  "JOB_NOT_FOUND",
  "ORDER_NOT_READY",
  "ORDER_CLOSED",
]);

interface WorkdayContextValue {
  data: InstallerData;
  state: Workday;
  /**
   * One step of the day. In the demo it runs on the device (Phase A); with the
   * database Start, a tick, a photo and Finish go to the server, and the
   * screen shows the job as the server stored it.
   */
  dispatch: (action: WorkdayAction) => void;
  /** A step is on its way to the server. */
  pending: boolean;
  /**
   * Database only (B-21b): uploads the chosen pictures of the current job one
   * after another; the screen shows each as the server stored it.
   */
  uploadPhotos: (kind: PhotoKind, files: readonly File[]) => void;
  /** Photos on their way, or null. */
  uploading: PhotoUpload | null;
}

const WorkdayContext = createContext<WorkdayContextValue | null>(null);

const workdayOf = (data: InstallerData): Workday =>
  workdayFrom(
    data.jobs.map((j) => j.id),
    data.progress,
    data.doneThisMonth,
    data.minPhotosAfter,
  );

/** Holds the installer's day for every tab and the assistant. */
export function WorkdayProvider({ data, children }: { data: InstallerData; children: React.ReactNode }) {
  const t = useTranslations("installer.errors");
  const tPhotos = useTranslations("installer.photos");
  const router = useRouter();
  const [state, localDispatch] = useReducer(workdayReducer, data, workdayOf);
  // New data from the server (a reload): the day starts again from it.
  const [seen, setSeen] = useState(data);
  if (seen !== data) {
    setSeen(data);
    localDispatch({ type: "reset", workday: workdayOf(data) });
  }
  const [pending, startTransition] = useTransition();
  // A second tap while the first is on its way is dropped, never sent twice.
  const busy = useRef(false);

  const dispatch = useCallback(
    (action: WorkdayAction) => {
      if (data.source === "demo") return localDispatch(action);
      const jobId = state.currentId;
      const job = jobId ? state.jobs[jobId] : undefined;
      const command =
        action.type === "start"
          ? { type: "start" as const }
          : action.type === "finish"
            ? { type: "finish" as const }
            : action.type === "toggleCheck" && job
              ? { type: "check" as const, item: action.item, checked: !job.checked.includes(action.item) }
              : action.type === "photoConsent"
                ? { type: "photoConsent" as const, answer: action.answer }
                : null;
      // Moving between jobs stays on the screen; a payment is confirmed by the bank, never here.
      if (!command) {
        if (action.type === "next" || action.type === "select") localDispatch(action);
        return;
      }
      if (!jobId || busy.current) return;
      busy.current = true;
      startTransition(async () => {
        try {
          const answer = await jobAction(jobId, command);
          if (answer.status === "ok") {
            const { id, ...progress } = answer.job;
            localDispatch({ type: "sync", id, progress });
            return;
          }
          if (answer.status === "signed_out") {
            router.push("/login");
            return;
          }
          toast.error(
            answer.status === "refused"
              ? t(answer.code)
              : t(answer.status === "forbidden" ? "forbidden" : "failed"),
          );
          // The screen may be behind the server (another phone, a lost answer): read the day again.
          router.refresh();
        } catch {
          toast.error(t("offline"));
        } finally {
          busy.current = false;
        }
      });
    },
    [data.source, state, router, t],
  );

  const [uploading, setUploading] = useState<PhotoUpload | null>(null);
  const uploadPhotos = useCallback(
    (kind: PhotoKind, files: readonly File[]) => {
      const jobId = state.currentId;
      if (data.source !== "db" || !jobId || files.length === 0 || busy.current) return;
      busy.current = true;
      void (async () => {
        let stored = 0;
        try {
          for (const [i, file] of files.entries()) {
            setUploading({ kind, done: i, total: files.length });
            const form = new FormData();
            form.set("kind", kind);
            form.set("file", file);
            const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/photos`, {
              method: "POST",
              body: form,
            });
            if (response.status === 401) {
              router.push("/login");
              return;
            }
            const body = (await response.json().catch(() => null)) as {
              job?: JobProgress & { id: string };
              error?: { code?: string };
            } | null;
            if (response.ok && body?.job) {
              const { id, ...progress } = body.job;
              localDispatch({ type: "sync", id, progress });
              stored += 1;
              continue;
            }
            const code = body?.error?.code ?? "";
            toast.error(
              tPhotos(`errors.${PHOTO_ERRORS.has(code) ? (code as PhotoErrorCode) : "failed"}`, {
                name: file.name,
              }),
            );
            // The next pictures of the same batch would meet the same refusal.
            if (code !== "TOO_LARGE" && code !== "UNSUPPORTED_IMAGE" && code !== "NOT_AN_IMAGE") break;
          }
          if (stored > 0) toast.success(tPhotos("saved", { count: stored }));
        } catch {
          toast.error(t("offline"));
        } finally {
          busy.current = false;
          setUploading(null);
        }
      })();
    },
    [data.source, state.currentId, router, t, tPhotos],
  );

  return (
    <WorkdayContext value={{ data, state, dispatch, pending, uploadPhotos, uploading }}>
      {children}
    </WorkdayContext>
  );
}

export function useWorkday(): WorkdayContextValue {
  const ctx = useContext(WorkdayContext);
  if (!ctx) throw new Error("useWorkday must be used inside WorkdayProvider");
  return ctx;
}
