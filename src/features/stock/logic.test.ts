import { describe, expect, it } from "vitest";
import { installerProfile, installerStock } from "@/demo/installer";
import { inventoryItems, toolRecords } from "@/demo/stock";
import {
  applyStockChanges,
  isBelowMin,
  isOut,
  issueTool,
  NO_CHANGES,
  returnTool,
  stockValueCents,
  toolsHeldBy,
  writeOffOne,
} from "./logic";

const me = installerProfile.personId;

describe("stock seed", () => {
  it("agrees with the installer app: same items, quantities and low flags", () => {
    expect(inventoryItems.map((i) => [i.id, i.qty, i.minQty])).toEqual(
      installerStock.map((i) => [i.id, i.qty, i.lowAt]),
    );
    expect(inventoryItems.filter(isBelowMin).map((i) => i.id)).toEqual(["screw-42x40", "anchor-toggle-8"]);
  });

  it("puts three tools in the installer's hands and two in the warehouse", () => {
    expect(toolsHeldBy(toolRecords, me).map((t) => t.id)).toEqual(["drill", "vacuum", "laser-level"]);
    expect(toolRecords.filter((t) => !isOut(t)).map((t) => t.id)).toEqual(["jigsaw", "ladder"]);
  });

  it("values the consumables on hand", () => {
    // 120×0,15 + 35×0,12 + 40×0,45 + 6×1,80 + 18×0,90 = R$ 67,20
    expect(stockValueCents(inventoryItems)).toBe(6_720);
  });
});

describe("tools", () => {
  const ladder = toolRecords.find((t) => t.id === "ladder")!;
  const drill = toolRecords.find((t) => t.id === "drill")!;

  it("issues a tool from the warehouse", () => {
    const out = issueTool(ladder, me, "2026-12-07");
    expect(out).toMatchObject({ issuedTo: me, issuedAt: "2026-12-07", returnedAt: null });
    expect(isOut(out)).toBe(true);
  });

  it("returns a tool and keeps who had it", () => {
    const back = returnTool(drill, "2026-12-07");
    expect(back).toMatchObject({ issuedTo: me, issuedAt: "2026-11-02", returnedAt: "2026-12-07" });
    expect(isOut(back)).toBe(false);
  });

  it("refuses to issue a tool that is out or return one that is in", () => {
    expect(() => issueTool(drill, me, "2026-12-07")).toThrow();
    expect(() => returnTool(ladder, "2026-12-07")).toThrow();
  });
});

describe("changes", () => {
  it("applies saved quantities and tool states over the seed", () => {
    const { items, tools } = applyStockChanges(inventoryItems, toolRecords, {
      qty: { "anchor-s6": 49 },
      tools: { drill: { issuedTo: me, issuedAt: "2026-11-02", returnedAt: "2026-12-07" } },
    });
    expect(items.find((i) => i.id === "anchor-s6")?.qty).toBe(49);
    expect(isBelowMin(items.find((i) => i.id === "anchor-s6")!)).toBe(true);
    expect(toolsHeldBy(tools, me).map((t) => t.id)).toEqual(["vacuum", "laser-level"]);
  });

  it("leaves the seed alone without changes", () => {
    expect(applyStockChanges(inventoryItems, toolRecords, NO_CHANGES).items).toEqual(inventoryItems);
  });

  it("never writes off below zero", () => {
    expect(writeOffOne(1)).toBe(0);
    expect(writeOffOne(0)).toBe(0);
  });
});
