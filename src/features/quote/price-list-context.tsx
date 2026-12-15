"use client";

import { createContext, useContext, type ReactNode } from "react";
import { demoPriceList, type PriceList } from "./price-list";

const PriceListContext = createContext<PriceList | null>(null);

/** The price list the server loaded (B-06c); with `value` null (the demo) the demo list is used. */
export function PriceListProvider({ value, children }: { value: PriceList | null; children: ReactNode }) {
  if (value === null) return children;
  return <PriceListContext.Provider value={value}>{children}</PriceListContext.Provider>;
}

export function usePriceList(): PriceList {
  return useContext(PriceListContext) ?? demoPriceList;
}
