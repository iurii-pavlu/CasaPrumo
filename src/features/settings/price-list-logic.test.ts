import { describe, expect, it } from "vitest";
import { demoPriceList } from "@/features/quote/price-list";
import { changedFields, parsePriceDraft, priceDraftFrom, priceRowsFrom } from "./price-list-logic";

const rows = priceRowsFrom(demoPriceList);

describe("price list editor (B-48b)", () => {
  it("opens with every service as typed money and sends only what changed", () => {
    const draft = priceDraftFrom(rows);
    expect(draft["tv-hidden-cable"]).toEqual({ base: "380", b2b: "320", consumables: "15", active: true });
    expect(parsePriceDraft(rows, draft)).toEqual({ ok: true, changes: [] });

    draft["tv-hidden-cable"] = { base: "400,50", b2b: "320", consumables: "0", active: true };
    draft["roller-blind"] = { ...draft["roller-blind"]!, active: false };
    const parsed = parsePriceDraft(rows, draft);
    expect(parsed).toEqual({
      ok: true,
      changes: [
        {
          code: "tv-hidden-cable",
          from: { basePriceCents: 38_000, b2bPriceCents: 32_000, consumablesCents: 1_500, active: true },
          to: { basePriceCents: 40_050, b2bPriceCents: 32_000, consumablesCents: 0, active: true },
        },
        {
          code: "roller-blind",
          from: { basePriceCents: 15_000, b2bPriceCents: 12_000, consumablesCents: 700, active: true },
          to: { basePriceCents: 15_000, b2bPriceCents: 12_000, consumablesCents: 700, active: false },
        },
      ],
    });
    if (parsed.ok) expect(parsed.changes.map(changedFields)).toEqual([["base", "consumables"], ["active"]]);
  });

  it("refuses a zero or unreadable price, an amount above R$ 1.000.000 and taking every service off sale", () => {
    const draft = priceDraftFrom(rows);
    draft["tv-hidden-cable"] = { ...draft["tv-hidden-cable"]!, base: "0", b2b: "abc" };
    draft["roller-blind"] = { ...draft["roller-blind"]!, consumables: "1000000,01" };
    expect(parsePriceDraft(rows, draft)).toEqual({
      ok: false,
      errors: {
        "tv-hidden-cable.base": "amount",
        "tv-hidden-cable.b2b": "amount",
        "roller-blind.consumables": "range",
      },
    });

    const off = priceDraftFrom(rows);
    for (const row of rows) if (!row.combo) off[row.code] = { ...off[row.code]!, active: false };
    expect(parsePriceDraft(rows, off)).toEqual({ ok: false, errors: { list: "lastService" } });
  });

  it("lets the owner fix a service stored at R$ 0 and save the others around it", () => {
    const broken = rows.map((r) => (r.code === "roller-blind" ? { ...r, basePriceCents: 0 } : r));
    const draft = priceDraftFrom(broken);
    draft["tv-hidden-cable"] = { ...draft["tv-hidden-cable"]!, base: "390" };
    const others = parsePriceDraft(broken, draft);
    expect(others.ok && others.changes.map((c) => c.code)).toEqual(["tv-hidden-cable"]);
    draft["roller-blind"] = { ...draft["roller-blind"]!, base: "150" };
    const fixed = parsePriceDraft(broken, draft);
    expect(fixed.ok && fixed.changes.find((c) => c.code === "roller-blind")).toEqual({
      code: "roller-blind",
      from: { basePriceCents: 0, b2bPriceCents: 12_000, consumablesCents: 700, active: true },
      to: { basePriceCents: 15_000, b2bPriceCents: 12_000, consumablesCents: 700, active: true },
    });
  });
});
