"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Person } from "@/demo/types";
import type { JobsData } from "./data";

const JobsDataContext = createContext<JobsData>({ today: "", jobs: [], people: [], orderNumbers: [] });

/** Jobs data loaded on the server (B-06a: the demo set or the database). */
export function JobsDataProvider({ data, children }: { data: JobsData; children: ReactNode }) {
  return <JobsDataContext.Provider value={data}>{children}</JobsDataContext.Provider>;
}

export function useJobsData(): JobsData {
  return useContext(JobsDataContext);
}

/** Rows of the week grid and choices in «Передать»: people with the installer role. */
export function useInstallers(): readonly Person[] {
  const { people } = useJobsData();
  return useMemo(() => people.filter((p) => p.role === "installer"), [people]);
}
