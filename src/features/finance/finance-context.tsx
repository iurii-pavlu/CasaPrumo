"use client";

import { createContext, useContext, type ReactNode } from "react";
import { demoFinanceCalendar, type FinanceData } from "./data";

const empty: FinanceData = {
  ledger: [],
  payouts: [],
  payModels: [],
  unmatchedPix: [],
  nfseByOrder: {},
  accountantPackages: [],
  orders: [],
  clients: [],
  people: [],
  calendar: demoFinanceCalendar,
  payments: {},
  onServer: false,
};

const FinanceDataContext = createContext<FinanceData>(empty);

/** Finance data loaded on the server (B-06b: the demo set or the database). */
export function FinanceDataProvider({ data, children }: { data: FinanceData; children: ReactNode }) {
  return <FinanceDataContext.Provider value={data}>{children}</FinanceDataContext.Provider>;
}

export function useFinanceData(): FinanceData {
  return useContext(FinanceDataContext);
}
