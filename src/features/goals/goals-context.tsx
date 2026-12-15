"use client";

import { createContext, useContext, type ReactNode } from "react";
import { demoGoalsOverview, type GoalsData } from "./data";

const empty: GoalsData = {
  objectives: [],
  weekTasks: [],
  week: { from: "", to: "" },
  people: [],
  assigneeLines: {},
  assigneeInitials: {},
  krShortLabels: {},
  planner: null,
  overview: demoGoalsOverview,
};

const GoalsDataContext = createContext<GoalsData>(empty);

/** Goals data loaded on the server (B-06b: the demo set or the database). */
export function GoalsDataProvider({ data, children }: { data: GoalsData; children: ReactNode }) {
  return <GoalsDataContext.Provider value={data}>{children}</GoalsDataContext.Provider>;
}

export function useGoalsData(): GoalsData {
  return useContext(GoalsDataContext);
}
