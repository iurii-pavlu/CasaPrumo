import { describe, expect, it } from "vitest";
import {
  csvCampaigns,
  decimalMark,
  decodeCsv,
  detectColumns,
  entriesOf,
  parseCsvAmount,
  parseCsvColumns,
  parseCsvTable,
  readCsvSpend,
  suggestCampaign,
  type CsvColumns,
  type CsvSpend,
} from "./ad-csv";
import type { CampaignRef } from "./campaign-logic";

const TODAY = "2027-01-15";

/** Invented exports in the shape of both platforms. */
const META = `Reporting starts,Reporting ends,Campaign name,Day,Amount spent (BRL),Impressions,Link clicks,Clicks (all),Messaging conversations started
2027-01-10,2027-01-10,"IG05 Cortinas, Reels",2027-01-10,34.5,2100,40,61,3
2027-01-11,2027-01-11,"IG05 Cortinas, Reels",2027-01-11,,,,,
2027-01-10,2027-01-10,Persianas BC,2027-01-10,1020.15,900,11,15,
2027-01-10,2027-01-11,,,1054.65,3000,51,76,3
`;
const GOOGLE = `Relatório de campanhas
"10 de janeiro de 2027 - 11 de janeiro de 2027"
Campanha,Dia,Código da moeda,Custo,Impr.,Cliques
GA02 TV,2027-01-10,BRL,"1.234,50","1.050",12
GA02 TV,2027-01-11,BRL,"8,00",--,0
Total: Campanhas, --,BRL,"1.242,50","1.050",12
`;

function read(text: string, remembered: CsvColumns | null = null): CsvSpend & { columns: CsvColumns } {
  const table = parseCsvTable(text)!;
  const columns = detectColumns(table.headers, remembered);
  return { ...readCsvSpend(table, columns, TODAY), columns };
}
const kinds = (text: string) => read(text).problems.map((p) => [p.line, p.kind]);

describe("reading an ad platform's CSV (C-04)", () => {
  it("reads a Meta export: centavos, blank days as zero, the total row left out", () => {
    const { lines, problems, totals, currency, columns } = read(META);
    expect(problems).toEqual([]);
    expect(currency).toBeNull();
    expect(totals).toBe(1);
    expect(columns).toEqual({
      campaign: "Campaign name",
      day: "Day",
      spend: "Amount spent (BRL)",
      impressions: "Impressions",
      clicks: "Link clicks",
      conversations: "Messaging conversations started",
    });
    expect(lines).toEqual([
      {
        line: 2,
        name: "IG05 Cortinas, Reels",
        date: "2027-01-10",
        spendCents: 3450,
        impressions: 2100,
        clicks: 40,
        conversations: 3,
      },
      {
        line: 3,
        name: "IG05 Cortinas, Reels",
        date: "2027-01-11",
        spendCents: 0,
        impressions: null,
        clicks: null,
        conversations: null,
      },
      {
        line: 4,
        name: "Persianas BC",
        date: "2027-01-10",
        spendCents: 102_015,
        impressions: 900,
        clicks: 11,
        conversations: null,
      },
    ]);
  });

  it("reads a Portuguese Google export under its title, also as UTF-16", () => {
    const bytes = new Uint8Array(2 + GOOGLE.length * 2);
    bytes.set([0xff, 0xfe]);
    for (let i = 0; i < GOOGLE.length; i++) {
      const code = GOOGLE.charCodeAt(i);
      bytes.set([code & 0xff, code >> 8], 2 + i * 2);
    }
    expect(decodeCsv(bytes).replace(/^\uFEFF/, "")).toBe(GOOGLE);
    const { lines, problems, totals } = read(GOOGLE);
    expect(problems).toEqual([]);
    expect(totals).toBe(1);
    expect(lines.map((l) => [l.date, l.spendCents, l.impressions, l.clicks])).toEqual([
      ["2027-01-10", 123_450, 1050, 12],
      ["2027-01-11", 800, null, 0],
    ]);
  });

  it("reads the file saved again by a Brazilian or Russian Excel", () => {
    const rows = read(
      "Campanha;Dia;Valor usado (BRL)\r\nIG05;10/01/2027;34,50\r\nIG05;11.01.2027;1.020,00\r\n",
    );
    expect(rows.problems).toEqual([]);
    expect(rows.lines.map((l) => [l.date, l.spendCents])).toEqual([
      ["2027-01-10", 3450],
      ["2027-01-11", 102_000],
    ]);
    // Windows-1252 «Início».
    expect(decodeCsv(new Uint8Array([0x49, 0x6e, 0xed, 0x63, 0x69, 0x6f]))).toBe("Início");
  });

  it("stops on what could be read two ways", () => {
    // 06/12 with commas may be the American June 12.
    expect(kinds("Campaign,Day,Cost\nIG05,01/12/2027,5.00\n")).toEqual([[2, "day"]]);
    // 1.234 alone: a thousand or one real?
    expect(kinds("Campaign,Day,Cost\nIG05,2027-01-10,1.234\n")).toEqual([[2, "amount"]]);
    expect(kinds('Campaign,Day,Cost\nIG05,2027-01-10,5.00\nIG05,2027-01-11,"5,00"\n')).toEqual([
      [2, "amount"],
      [3, "amount"],
    ]);
    expect(kinds("Campaign,Day,Cost,Clicks\nIG05,2027-01-10,-5.00,1\nIG05,2027-01-16,5.00,1.5\n")).toEqual([
      [2, "amount"],
      [3, "future"],
      [3, "count"],
    ]);
  });

  it("refuses an export without days and one in another currency", () => {
    const period = "Reporting starts,Reporting ends,Campaign name,Amount spent (BRL)\n";
    expect(kinds(`${period}2027-01-01,2027-01-10,IG05,50.00\n`)).toEqual([[2, "period"]]);
    expect(read(`${period}2027-01-10,2027-01-10,IG05,50.00\n`).lines[0]).toMatchObject({
      date: "2027-01-10",
    });
    expect(kinds("Reporting starts,Campaign name,Amount spent (BRL)\n2027-01-10,IG05,50.00\n")).toEqual([
      [2, "period"],
    ]);
    expect(read("Campaign,Day,Amount spent (USD)\nIG05,2027-01-10,5.00\n").currency).toBe("USD");
    expect(read("Campaign,Day,Currency code,Cost\nIG05,2027-01-10,USD,5.00\n").currency).toBe("USD");
  });

  it("says when the file names no currency, so the screen can ask to check the account", () => {
    expect(read(META).currencyNamed).toBe(true);
    expect(read(GOOGLE).currencyNamed).toBe(true);
    expect(read("Campaign,Day,Cost\nGA02,2027-01-10,5.00\n")).toMatchObject({
      currency: null,
      currencyNamed: false,
    });
    // One line without its currency is enough to ask.
    expect(
      read("Campaign,Day,Currency code,Cost\nGA02,2027-01-10,BRL,5.00\nGA02,2027-01-11,,5.00\n")
        .currencyNamed,
    ).toBe(false);
  });

  it("tells the decimal mark from the file's own amounts", () => {
    expect(decimalMark(["1.234", "12,5"])).toBe(",");
    expect(decimalMark(["1,234.00", "7"])).toBe(".");
    expect(decimalMark(["1.234.567"])).toBe(",");
    expect(decimalMark(["1.234", "15"])).toBeNull();
    expect(decimalMark(["1.5", "1,5"])).toBe("mixed");
    expect(parseCsvAmount("R$ 1.234", ",")).toBe(123_400);
    expect(parseCsvAmount("12.34.5", ".")).toBeNull();
    expect(parseCsvAmount("1.2345", ".")).toBeNull();
    expect(parseCsvAmount("abc", ".")).toBeNull();
  });

  it("finds no table in a text or an empty file", () => {
    expect(parseCsvTable("")).toBeNull();
    expect(parseCsvTable("hello\nworld")).toBeNull();
  });
});

describe("the columns of the last file", () => {
  const mine: CsvColumns = {
    campaign: "Anúncio",
    day: "Quando",
    spend: "Quanto",
    impressions: null,
    clicks: null,
    conversations: null,
  };
  it("are used again when the file has them, else the known names", () => {
    expect(detectColumns(["Quando", "Anúncio", "Quanto", "Clicks"], mine)).toEqual(mine);
    expect(detectColumns(["Day", "Campaign", "Cost"], mine)).toMatchObject({
      campaign: "Campaign",
      spend: "Cost",
    });
    expect(detectColumns(["Quando", "x"], null)).toMatchObject({ campaign: null, day: null, spend: null });
  });
  it("are checked before they are stored or used", () => {
    expect(parseCsvColumns(mine)).toEqual(mine);
    expect(parseCsvColumns({ ...mine, other: "x" })).toEqual(mine);
    expect(parseCsvColumns({ ...mine, spend: null })).toBeNull();
    expect(parseCsvColumns({ ...mine, clicks: 5 })).toBeNull();
    expect(parseCsvColumns("x")).toBeNull();
  });
});

describe("the campaigns of a file", () => {
  const list: CampaignRef[] = [
    { code: "IG05", name: "Cortinas", channel: "meta" },
    { code: "IG06", name: "Persianas BC", channel: "meta" },
    { code: "TV", name: "Suporte", channel: "meta" },
    { code: "GA02", name: "Pesquisa", channel: "google_ads" },
  ];
  const suggest = (name: string) => suggestCampaign(name, list, "meta")?.code ?? null;

  it("are matched by the code in the name, then by the same name, within the channel", () => {
    expect(suggest("ig05 | Reels")).toBe("IG05");
    expect(suggest("persianas bc")).toBe("IG06");
    expect(suggest("IG055")).toBeNull();
    expect(suggest("IG05 + IG06")).toBeNull();
    // A code without digits may be an ordinary word.
    expect(suggest("Suporte de TV")).toBeNull();
    expect(suggest("Suporte (TV)")).toBe("TV");
    expect(suggest("GA02")).toBeNull();
  });

  it("add up lines of one campaign and day, and leave unassigned names out", () => {
    const { lines } = read(
      "Campaign,Day,Cost,Clicks\nA,2027-01-10,1.10,2\nA,2027-01-10,2.20,\nB,2027-01-10,3.00,1\nC,2027-01-10,9.00,1\n",
    );
    expect(csvCampaigns(lines)).toEqual([
      { name: "A", days: 1, spendCents: 330 },
      { name: "B", days: 1, spendCents: 300 },
      { name: "C", days: 1, spendCents: 900 },
    ]);
    expect(
      entriesOf(
        lines,
        new Map([
          ["A", "ig"],
          ["B", "ig"],
          ["C", ""],
        ]),
      ),
    ).toEqual([
      {
        campaignId: "ig",
        date: "2027-01-10",
        spendCents: 630,
        impressions: null,
        clicks: 3,
        conversations: null,
      },
    ]);
  });
});
