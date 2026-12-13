"use client";

import { useSyncExternalStore } from "react";
import { company } from "@/demo/company";
import { inventoryItems, toolRecords, type InventoryItem, type ToolRecord } from "@/demo/stock";
import {
  applyStockChanges,
  issueTool,
  NO_CHANGES,
  returnTool,
  writeOffOne,
  type StockChanges,
} from "./logic";

const KEY = "cp:stock:changes";
const listeners = new Set<() => void>();
let cache: { raw: string | null; changes: StockChanges } = { raw: null, changes: NO_CHANGES };

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function read(): StockChanges {
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    let changes: StockChanges = NO_CHANGES;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && "qty" in parsed && "tools" in parsed) {
        changes = parsed as StockChanges;
      }
    } catch {
      changes = NO_CHANGES;
    }
    cache = { raw, changes };
  }
  return cache.changes;
}

function write(next: StockChanges) {
  window.localStorage.setItem(KEY, JSON.stringify(next));
  listeners.forEach((l) => l());
}

export interface UseStock {
  items: InventoryItem[];
  tools: ToolRecord[];
  /** The installer used one unit. */
  writeOff: (itemId: string) => void;
  issue: (toolId: string, personId: string) => void;
  giveBack: (toolId: string) => void;
}

/**
 * Consumables and tools shared by the owner's Jobs → stock tab and the
 * installer app, so both show the same numbers. Prototype only: changes stay
 * in this browser (Phase B writes `stock_movements` and `tool_assignments`).
 */
export function useStock(): UseStock {
  const changes = useSyncExternalStore(subscribe, read, () => NO_CHANGES);
  const { items, tools } = applyStockChanges(inventoryItems, toolRecords, changes);

  const setTool = (tool: ToolRecord) => {
    const current = read();
    const { issuedTo, issuedAt, returnedAt } = tool;
    write({ ...current, tools: { ...current.tools, [tool.id]: { issuedTo, issuedAt, returnedAt } } });
  };
  const toolById = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (!tool) throw new Error(`Unknown tool ${id}`);
    return tool;
  };

  return {
    items,
    tools,
    writeOff: (itemId) => {
      const item = items.find((i) => i.id === itemId);
      if (!item) return;
      const current = read();
      write({ ...current, qty: { ...current.qty, [itemId]: writeOffOne(item.qty) } });
    },
    issue: (toolId, personId) => setTool(issueTool(toolById(toolId), personId, company.today)),
    giveBack: (toolId) => setTool(returnTool(toolById(toolId), company.today)),
  };
}
