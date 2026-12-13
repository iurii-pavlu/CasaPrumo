import { describe, expect, it } from "vitest";
import { ledgerEntries } from "@/demo/finance";
import { objectives } from "@/demo/goals";
import { orders } from "@/demo/orders";
import { clientPartner, partners } from "@/demo/partners";
import { roles } from "@/lib/permissions";
import { sumCents } from "@/lib/money";
import {
  activePartnerCount,
  addPartner,
  commissionText,
  parseCommission,
  partnerId,
  partnerRows,
  rowsInCity,
  rowTotals,
  validatePartner,
  type NewPartnerForm,
} from "./logic";

const rows = partnerRows(partners, orders, ledgerEntries, clientPartner);
const row = (id: string) => rows.find((r) => r.partner.id === id)!;

const form = (patch: Partial<NewPartnerForm> = {}): NewPartnerForm => ({
  name: "Ateliê Ponto",
  type: "curtainShop",
  cityId: "balneario-camboriu",
  contactName: "Renata",
  phone: "(47) 3322-1100",
  commission: "",
  note: "",
  ...patch,
});

describe("partners agree with Goals and Finance (A-30)", () => {
  it("counts 2 active partners of 5, the Goals key result", () => {
    const kr = objectives.flatMap((o) => o.keyResults).find((k) => k.id === "kr5")!;
    expect(activePartnerCount(partners)).toBe(kr.current);
    expect(kr).toMatchObject({ current: 2, target: 5 });
  });

  it("links partner clients to their orders, without lost ones", () => {
    expect(row("studio-linha").orders.map((o) => o.number)).toEqual(["#0152", "#0130"]);
    expect(row("bruna-arquitetura").orders.map((o) => o.number)).toEqual(["#0144"]);
    expect(row("cortinas-vale").orders).toEqual([]);
  });

  it("takes revenue from ledger income, matching the Finance B2B partners channel", () => {
    expect(row("studio-linha").revenueCents).toBe(70_000);
    expect(row("bruna-arquitetura").revenueCents).toBe(15_000);
    const channel = sumCents(
      ledgerEntries
        .filter((e) => e.type === "income" && e.channel === "partnersB2b")
        .map((e) => e.amountCents),
    );
    expect(rowTotals(rows).revenueCents).toBe(channel);
  });

  it("filters by city and totals the visible rows", () => {
    const bc = rowsInCity(rows, "balneario-camboriu");
    expect(bc.map((r) => r.partner.id)).toEqual(["casa-mar-decor", "persianas-sul"]);
    expect(rowTotals(bc)).toEqual({ orders: 0, revenueCents: 0 });
    expect(rowTotals(rowsInCity(rows, "all"))).toEqual({ orders: 3, revenueCents: 85_000 });
  });
});

describe("commission", () => {
  it("reads percent input as basis points", () => {
    expect(parseCommission("10")).toBe(1_000);
    expect(parseCommission("7,5")).toBe(750);
    expect(parseCommission(" 8 % ")).toBe(800);
    expect(parseCommission("")).toBeNull();
    expect(parseCommission("12,25")).toBe(1_225);
    expect(parseCommission("50")).toBe(5_000);
    expect(parseCommission("50,01")).toBeNaN();
    expect(parseCommission("60")).toBeNaN();
    expect(parseCommission("7,555")).toBeNaN();
    expect(parseCommission("abc")).toBeNaN();
  });

  it("shows a rate or a dash", () => {
    expect(commissionText(1_000, "ru")).toBe("10%");
    expect(commissionText(750, "pt-BR")).toBe("7,5%");
    expect(commissionText(1_225, "ru")).toBe("12,25%");
    expect(commissionText(805, "pt-BR")).toBe("8,05%");
    expect(commissionText(0, "ru")).toBe("0%");
    expect(commissionText(null, "ru")).toBe("—");
  });
});

describe("+ Партнёр", () => {
  it("validates the required fields", () => {
    expect(validatePartner(form())).toEqual([]);
    expect(validatePartner(form({ name: " ", contactName: "", phone: "123", commission: "x" }))).toEqual([
      "name",
      "contactName",
      "phone",
      "commission",
    ]);
  });

  it("makes a unique id from the name", () => {
    expect(partnerId("Ateliê Ponto", partners)).toBe("atelie-ponto");
    expect(partnerId("Studio Linha", partners)).toBe("studio-linha-2");
  });

  it("adds a prospect with a masked phone", () => {
    const p = addPartner("manager", form(), partners, "2026-12-07");
    expect(p).toMatchObject({ id: "atelie-ponto", status: "prospect", contract: null });
    expect(p.phoneMasked).toBe("+55 47 3···-1100");
  });

  it("lets only the owner set terms, and only owner and manager add", () => {
    const owner = addPartner("owner", form({ commission: "10" }), partners, "2026-12-07");
    expect(owner.contract).toMatchObject({ since: "2026-12-07", commissionBp: 1_000 });
    expect(() => addPartner("manager", form({ commission: "10" }), partners, "2026-12-07")).toThrow(
      /cannot set partner terms/,
    );
    const allowed = roles.filter((r) => {
      try {
        addPartner(r, form(), partners, "2026-12-07");
        return true;
      } catch {
        return false;
      }
    });
    expect(allowed).toEqual(["owner", "manager"]);
  });
});
