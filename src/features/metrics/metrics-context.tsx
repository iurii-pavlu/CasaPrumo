"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { MetricsData } from "./data";

const MetricsDataContext = createContext<MetricsData | null>(null);

/** Metrics data loaded on the server (B-06c: the demo set or the database). */
export function MetricsDataProvider({ data, children }: { data: MetricsData; children: ReactNode }) {
  return <MetricsDataContext.Provider value={data}>{children}</MetricsDataContext.Provider>;
}

export function useMetricsData(): MetricsData {
  const data = useContext(MetricsDataContext);
  if (!data) throw new Error("useMetricsData outside MetricsDataProvider");
  return data;
}
