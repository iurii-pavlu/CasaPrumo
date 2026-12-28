import { describe, expect, it } from "vitest";
import type { ContractorPanelData } from "@/features/contractor/data";
import { panelKpis, toPanelCampaign } from "@/features/contractor/panel";
import { contractorReportFile, parsePanelReportQuery } from "./contractor";

const ID = "0193b2c4-0000-7000-8000-000000000001";
const query = (text: string) => parsePanelReportQuery(new URLSearchParams(text));

const campaigns = [
  toPanelCampaign({
    code: "IG09",
    name: "Cortinas · Reels",
    channel: "meta",
    cityId: "blumenau",
    status: "active",
    spendCents: 15_000,
    leads: 2,
    quotes: 2,
    orders: 2,
    revenueCents: 75_000,
  }),
  toPanelCampaign({
    code: "GA09",
    name: "Pesquisa",
    channel: "google_ads",
    cityId: null,
    status: "closed",
    spendCents: null,
    leads: 1,
    quotes: 0,
    orders: 0,
    revenueCents: 0,
  }),
];
const data = (work: ("ads" | "content")[]): ContractorPanelData => ({
  choices: [{ id: ID, name: { ru: "Ana", "pt-BR": "Ana" } }],
  period: "7",
  shown: {
    panel: {
      contractorId: ID,
      period: { from: "2027-03-10", to: "2027-03-16" },
      kpis: panelKpis(campaigns),
      campaigns,
      tasks: [],
    },
    work,
    krLabels: {},
    spendThrough: [],
  },
});

describe("contractor report export (C-15)", () => {
  it("names its contractor and takes only known periods and cities", () => {
    expect(query(`c=${ID}`)).toEqual({ contractorId: ID, period: "7", city: "all" });
    expect(query(`c=${ID}&period=30&city=blumenau`)).toMatchObject({ period: "30", city: "blumenau" });
    for (const bad of ["", "c=owner", `c=${ID}&period=90`, `c=${ID}&city=lisbon`, `c=${ID}' or 1=1`])
      expect(query(bad), bad).toBeNull();
  });

  it("writes the campaigns of the city tab and their totals in the reader's language", () => {
    const lines = (locale: "ru" | "pt-BR", city: "all" | "itajai") => {
      const file = contractorReportFile(data(["ads"]), city, locale)!;
      return {
        rows: file.rowCount,
        text: file.content
          .replace(/^\uFEFF/, "")
          .trimEnd()
          .split("\r\n"),
      };
    };
    const ru = lines("ru", "all");
    expect(ru.rows).toBe(2);
    expect(ru.text[1]).toBe("IG09;Cortinas · Reels;Meta Ads;Блуменау;Идёт;150,00;2;2;2;750,00");
    expect(ru.text[2]).toBe("GA09;Pesquisa;Google Ads;Все города;Закрыта;;1;0;0;0,00");
    expect(ru.text[3]).toBe("Итого;;;;;150,00;3;2;2;750,00");
    const pt = lines("pt-BR", "itajai");
    expect(pt.rows).toBe(1);
    expect(pt.text[0].split(";")[0]).toBe("Código");
  });

  it("has no file for the demo or for a contractor who runs no ads", () => {
    expect(contractorReportFile(null, "all", "ru")).toBeNull();
    expect(contractorReportFile({ ...data(["ads"]), shown: null }, "all", "ru")).toBeNull();
    expect(contractorReportFile(data(["content"]), "all", "ru")).toBeNull();
  });
});
