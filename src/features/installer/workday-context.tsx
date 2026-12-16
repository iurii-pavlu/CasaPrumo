"use client";

import { createContext, useCallback, useContext, useReducer, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { jobAction } from "./actions";
import type { InstallerData } from "./data";
import { workdayFrom, workdayReducer, type Workday, type WorkdayAction } from "./job-flow";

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
            : action.type === "addPhoto"
              ? { type: "photo" as const }
              : action.type === "toggleCheck" && job
                ? { type: "check" as const, item: action.item, checked: !job.checked.includes(action.item) }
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

  return <WorkdayContext value={{ data, state, dispatch, pending }}>{children}</WorkdayContext>;
}

export function useWorkday(): WorkdayContextValue {
  const ctx = useContext(WorkdayContext);
  if (!ctx) throw new Error("useWorkday must be used inside WorkdayProvider");
  return ctx;
}
