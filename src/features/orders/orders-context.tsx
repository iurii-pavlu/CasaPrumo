"use client";

import { createContext, useContext } from "react";
import type { CardLine } from "@/demo/orders-board";
import type { Person } from "@/demo/types";

/** Lookups the Orders parts read (B-06a): card lines and the people cases name. */
export interface OrdersLookups {
  cardLines: Readonly<Record<string, CardLine>>;
  people: readonly Person[];
}

const OrdersLookupsContext = createContext<OrdersLookups>({ cardLines: {}, people: [] });

export const OrdersLookupsProvider = OrdersLookupsContext.Provider;

export function useOrdersLookups(): OrdersLookups {
  return useContext(OrdersLookupsContext);
}
