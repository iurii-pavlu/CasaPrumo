"use client";

import { createContext, useContext, useReducer } from "react";
import { installerJobsToday, installerProfile } from "@/demo/installer";
import { createWorkday, workdayReducer, type Workday, type WorkdayAction } from "./job-flow";

interface WorkdayContextValue {
  state: Workday;
  dispatch: React.Dispatch<WorkdayAction>;
}

const WorkdayContext = createContext<WorkdayContextValue | null>(null);

/** Holds the installer's day for every tab and the assistant (prototype: in memory). */
export function WorkdayProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(workdayReducer, undefined, () =>
    // Mockup state: two items already ticked, photos still to do.
    createWorkday(installerJobsToday, installerProfile.monthlyTarget.done, ["vacuum", "floorProtection"]),
  );
  return <WorkdayContext value={{ state, dispatch }}>{children}</WorkdayContext>;
}

export function useWorkday(): WorkdayContextValue {
  const ctx = useContext(WorkdayContext);
  if (!ctx) throw new Error("useWorkday must be used inside WorkdayProvider");
  return ctx;
}
