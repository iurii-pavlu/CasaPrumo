import { describe, expect, it } from "vitest";
import { company } from "@/demo/company";
import {
  accountantPackageBuildDay,
  accountantPackages,
  ledgerEntries,
  nfseByOrder,
  unmatchedPix,
} from "@/demo/finance";
import { orders } from "@/demo/orders";
import {
  approvePackage,
  monthRange,
  packageBuildDate,
  packageContent,
  packageCsv,
} from "./accountant-package";
import { ledgerCsv } from "./logic";
import { matchUnmatchedPix, replaceEntries } from "./unmatched";

const day = accountantPackageBuildDay;
const content = (month: string, ledger = ledgerEntries, pix = unmatchedPix) =>
  packageContent(month, ledger, nfseByOrder, pix, company.today, day);
const [november, december] = accountantPackages;

describe("accountant package", () => {
  it("knows the month and builds on day 3, moved off the weekend", () => {
    expect(monthRange("2026-11")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(monthRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(packageBuildDate("2026-11", day)).toBe("2026-12-03");
    // 03/01/2027 is a Sunday.
    expect(packageBuildDate("2026-12", day)).toBe("2027-01-04");
  });

  it("November: complete, every income with NFS-e, every expense with a receipt", () => {
    const nov = content("2026-11");
    expect(nov.complete).toBe(true);
    expect(nov.income.map((i) => [i.entry.orderNumber, i.nfse])).toEqual([
      ["#0125", "000031"],
      ["#0126", "000032"],
      ["#0127", "000033"],
    ]);
    expect(nov.totals).toEqual({
      incomeCents: 286_000,
      expenseCents: 40_000,
      investmentCents: 65_000,
      payoutsCents: 0,
    });
    expect(nov.issues).toEqual({ incomeWithoutNfse: 0, unmatchedPix: 0, expensesWithoutReceipt: 0 });
  });

  it("December so far: the open questions the accountant would ask", () => {
    const dec = content("2026-12");
    expect(dec.complete).toBe(false);
    expect(dec.period).toEqual({ from: "2026-12-01", to: "2026-12-07" });
    expect(dec.totals.incomeCents).toBe(493_000);
    expect(dec.totals.expenseCents).toBe(175_000);
    // #0147 was paid today; two Pix still have no order; two expenses have no receipt.
    expect(dec.issues).toEqual({ incomeWithoutNfse: 1, unmatchedPix: 2, expensesWithoutReceipt: 2 });
  });

  it("a matched Pix stays one income and moves from 'no order' to 'no NFS-e'", () => {
    const juliana = orders.find((o) => o.number === "#0145")!;
    const { entry, pix } = matchUnmatchedPix(
      "owner",
      unmatchedPix[0],
      juliana,
      ledgerEntries,
      "owner",
      company.now,
      () => ({ ru: "x", "pt-BR": "x" }),
    );
    const dec = content(
      "2026-12",
      replaceEntries(ledgerEntries, { [entry.id]: entry }),
      unmatchedPix.map((p) => (p.id === pix.id ? pix : p)),
    );
    expect(dec.income).toHaveLength(content("2026-12").income.length);
    expect(dec.totals.incomeCents).toBe(493_000);
    expect(dec.issues).toEqual({ incomeWithoutNfse: 2, unmatchedPix: 1, expensesWithoutReceipt: 2 });
  });

  it("lists paid payouts apart from expenses, never twice", () => {
    const payout = {
      ...ledgerEntries[0],
      id: "new-1",
      date: "2026-12-07",
      type: "expense" as const,
      category: "payouts" as const,
      amountCents: 242_000,
    };
    const dec = content("2026-12", [payout, ...ledgerEntries]);
    expect(dec.payouts.map((e) => e.id)).toEqual(["new-1"]);
    expect(dec.expenses.map((e) => e.id)).not.toContain("new-1");
    expect(dec.totals.payoutsCents).toBe(242_000);
    expect(dec.totals.expenseCents).toBe(175_000);
  });

  it("only the owner approves, once, after the draft is built", () => {
    const approved = approvePackage("owner", november, day, company.today, "owner");
    expect(approved).toEqual({
      month: "2026-11",
      status: "approved",
      approvedBy: "owner",
      approvedOn: "2026-12-07",
    });
    expect(() => approvePackage("owner", approved, day, company.today, "owner")).toThrow(/already/);
    expect(() => approvePackage("owner", december, day, company.today, "owner")).toThrow(/not built/);
    for (const role of ["accountant", "manager", "installer", "contractor"] as const) {
      expect(() => approvePackage(role, november, day, company.today, role), role).toThrow(/cannot approve/);
    }
  });

  it("writes a Portuguese CSV with a BOM, semicolons and decimal commas", () => {
    const csv = packageCsv(content("2026-11"));
    const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(csv.startsWith("﻿")).toBe(true);
    expect(lines[0]).toBe(
      "Seção;Data;Descrição;Categoria;Forma de pagamento;Valor (R$);Pedido;NFS-e;Comprovante",
    );
    expect(lines[1]).toBe(
      "Receita;27/11/2026;Pagamento do pedido · Rafael;Serviços;Pix;1180,00;#0125;000031;sim",
    );
    expect(lines).toContain(
      "Investimento;26/11/2026;Martelete SDS para concreto;Ferramentas;Cartão;650,00;;;sim",
    );
    expect(lines).toHaveLength(1 + 3 + 3 + 1);
  });
});

describe("ledger CSV", () => {
  it("signs amounts so the column sums to the cash change", () => {
    const csv = ledgerCsv(
      ledgerEntries.filter((e) => e.id === "le-02" || e.id === "le-03"),
      (e) => e.description.ru,
      {
        headers: ["Дата", "Тип", "Категория", "Описание", "Способ", "Сумма", "Заказ", "Чек"],
        type: (t) => t,
        category: (c) => c,
        method: (m) => m,
        yes: "да",
        no: "нет",
      },
    );
    expect(csv.replace(/^﻿/, "").trimEnd().split("\r\n")).toEqual([
      "Дата;Тип;Категория;Описание;Способ;Сумма;Заказ;Чек",
      "27/11/2026;income;services;Оплата заказа · Rafael;pix;1180,00;#0125;да",
      "27/11/2026;expense;consumables;Дюбели Fischer и шурупы;card;-160,00;;да",
    ]);
  });

  it("a refund's minus line lowers income and needs no NFS-e of its own (S1)", () => {
    const base = content("2026-12");
    const order = ledgerEntries.find(
      (e) => e.type === "income" && e.orderNumber && e.date.startsWith("2026-12"),
    )!;
    const minus = { ...order, id: "refund-line", amountCents: -5_000, receipt: false };
    const dec = content("2026-12", [...ledgerEntries, minus]);
    expect(dec.totals.incomeCents).toBe(base.totals.incomeCents - 5_000);
    expect(dec.issues.incomeWithoutNfse).toBe(base.issues.incomeWithoutNfse);
  });
});
