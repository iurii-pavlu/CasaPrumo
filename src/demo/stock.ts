import { installerProfile, installerStock } from "./installer";
import type { LocalizedText } from "./types";

/** A consumable on the owner's stock list (`inventory_items` in docs/BACKEND.md). */
export interface InventoryItem {
  id: string;
  name: LocalizedText;
  unit: LocalizedText;
  /** On hand. */
  qty: number;
  /** Amber at or below this quantity. */
  minQty: number;
  /** Purchase cost of one unit, integer centavos. */
  unitCostCents: number;
}

/** A tool with its serial and who holds it (`tool_assignments` in docs/BACKEND.md). */
export interface ToolRecord {
  id: string;
  name: LocalizedText;
  serial: string;
  /** Person holding it, or who held it last when returned; null = never issued. */
  issuedTo: string | null;
  /** ISO date. */
  issuedAt: string | null;
  /** ISO date; null while the tool is out. */
  returnedAt: string | null;
}

/** Invented purchase prices per unit. */
const unitCostCents: Record<string, number> = {
  "anchor-s6": 15,
  "screw-42x40": 12,
  "anchor-duopower-6": 45,
  "anchor-toggle-8": 180,
  "shoe-covers": 90,
};

/**
 * Consumables. ASSUMPTION: Phase A has one installer and the materials travel
 * in his car, so the company stock is the installer's stock; quantities and
 * low thresholds come from the same seed as the installer app (S-28 Estoque).
 */
export const inventoryItems: readonly InventoryItem[] = installerStock
  .filter((i) => i.kind === "material")
  .map((i) => ({
    id: i.id,
    name: i.name,
    unit: i.unit,
    qty: i.qty,
    minQty: i.lowAt ?? 0,
    unitCostCents: unitCostCents[i.id] ?? 0,
  }));

const installer = installerProfile.personId;

/** Tools. The first three are out with the installer and show in his app; serials invented. */
export const toolRecords: readonly ToolRecord[] = [
  {
    id: "drill",
    name: { ru: "Перфоратор Bosch", "pt-BR": "Furadeira Bosch" },
    serial: "GBH-2-26-0412",
    issuedTo: installer,
    issuedAt: "2026-11-02",
    returnedAt: null,
  },
  {
    id: "vacuum",
    name: { ru: "Пылесос", "pt-BR": "Aspirador" },
    serial: "WAP-GT30-118",
    issuedTo: installer,
    issuedAt: "2026-11-02",
    returnedAt: null,
  },
  {
    id: "laser-level",
    name: { ru: "Лазерный уровень", "pt-BR": "Nível a laser" },
    serial: "GLL-3-80-207",
    issuedTo: installer,
    issuedAt: "2026-11-16",
    returnedAt: null,
  },
  {
    id: "jigsaw",
    name: { ru: "Лобзик Makita", "pt-BR": "Serra tico-tico Makita" },
    serial: "4329-055",
    issuedTo: installer,
    issuedAt: "2026-11-20",
    returnedAt: "2026-11-27",
  },
  {
    id: "ladder",
    name: { ru: "Стремянка, 6 ступеней", "pt-BR": "Escada, 6 degraus" },
    serial: "ESC-06-01",
    issuedTo: null,
    issuedAt: null,
    returnedAt: null,
  },
];
