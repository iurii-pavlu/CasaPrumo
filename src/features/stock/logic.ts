import type { InventoryItem, ToolRecord } from "@/demo/stock";

/** Changes made in the prototype on top of the seed, kept in the browser. */
export interface StockChanges {
  /** On-hand quantity by item id. */
  qty: Record<string, number>;
  /** Tool state by tool id. */
  tools: Record<string, Pick<ToolRecord, "issuedTo" | "issuedAt" | "returnedAt">>;
}

export const NO_CHANGES: StockChanges = { qty: {}, tools: {} };

export function applyStockChanges(
  items: readonly InventoryItem[],
  tools: readonly ToolRecord[],
  changes: StockChanges,
): { items: InventoryItem[]; tools: ToolRecord[] } {
  return {
    items: items.map((i) => (i.id in changes.qty ? { ...i, qty: changes.qty[i.id] } : i)),
    tools: tools.map((t) => (changes.tools[t.id] ? { ...t, ...changes.tools[t.id] } : t)),
  };
}

/** Amber when on hand is at or below the minimum. */
export function isBelowMin(item: Pick<InventoryItem, "qty" | "minQty">): boolean {
  return item.qty <= item.minQty;
}

/** What the consumables on hand cost, integer centavos. */
export function stockValueCents(items: readonly InventoryItem[]): number {
  return items.reduce((sum, i) => sum + i.qty * i.unitCostCents, 0);
}

/** The tool is out with someone. */
export function isOut(tool: ToolRecord): boolean {
  return tool.issuedTo !== null && tool.returnedAt === null;
}

/** Tools a person holds now (the installer app shows these). */
export function toolsHeldBy(tools: readonly ToolRecord[], personId: string): ToolRecord[] {
  return tools.filter((t) => isOut(t) && t.issuedTo === personId);
}

export function issueTool(tool: ToolRecord, personId: string, date: string): ToolRecord {
  if (isOut(tool)) throw new Error(`Tool ${tool.id} is already issued`);
  return { ...tool, issuedTo: personId, issuedAt: date, returnedAt: null };
}

export function returnTool(tool: ToolRecord, date: string): ToolRecord {
  if (!isOut(tool)) throw new Error(`Tool ${tool.id} is not issued`);
  return { ...tool, returnedAt: date };
}

/** One unit written off; never below zero. */
export function writeOffOne(qty: number): number {
  return Math.max(0, qty - 1);
}
