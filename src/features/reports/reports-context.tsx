"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { ReportsData } from "./data";

const ReportsDataContext = createContext<ReportsData | null>(null);

/** The asked report, built on the server (C-18: the demo set or the database). */
export function ReportsDataProvider({ data, children }: { data: ReportsData; children: ReactNode }) {
  return <ReportsDataContext.Provider value={data}>{children}</ReportsDataContext.Provider>;
}

export function useReportsData(): ReportsData {
  const data = useContext(ReportsDataContext);
  if (!data) throw new Error("useReportsData outside ReportsDataProvider");
  return data;
}
