import { describe, expect, it } from "vitest";
import { ledgerEntries } from "@/demo/finance";
import { demoRepositories } from "@/server/repositories/demo";
import { isMonth, ledgerFile, ledgerFileName, packageFile, parseLedgerFilters } from "./finance";

const lines = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\r\n");

describe("ledger export", () => {
  it("accepts only known filters", () => {
    expect(parseLedgerFilters(new URLSearchParams())).toEqual({
      city: "all",
      type: "all",
      onlyMissing: false,
    });
    expect(parseLedgerFilters(new URLSearchParams("city=blumenau&type=expense&missing=1"))).toEqual({
      city: "blumenau",
      type: "expense",
      onlyMissing: true,
    });
    expect(parseLedgerFilters(new URLSearchParams("city=lisbon"))).toBeNull();
    expect(parseLedgerFilters(new URLSearchParams("type=refund"))).toBeNull();
    expect(parseLedgerFilters(new URLSearchParams("missing=yes"))).toBeNull();
  });

  it("writes the rows of the filters in the reader's language", async () => {
    const data = await demoRepositories.finance.load();
    expect(ledgerFileName("2026-12-07")).toBe("casa-prumo-ledger-2026-12-07.csv");

    const all = ledgerFile(data, { city: "all", type: "all", onlyMissing: false }, "ru");
    expect(all.rowCount).toBe(ledgerEntries.length);
    expect(lines(all.content)).toHaveLength(ledgerEntries.length + 1);
    expect(lines(all.content)[0]).toBe("Дата;Тип;Категория;Операция;Способ;Сумма, R$;Заказ;Чек");

    const pt = ledgerFile(data, { city: "all", type: "income", onlyMissing: false }, "pt-BR");
    expect(lines(pt.content)[0].split(";")[0]).toBe("Data");
    expect(pt.rowCount).toBe(ledgerEntries.filter((e) => e.type === "income").length);

    const missing = ledgerFile(data, { city: "all", type: "all", onlyMissing: true }, "ru");
    expect(missing.rowCount).toBe(ledgerEntries.filter((e) => e.type !== "income" && !e.receipt).length);
  });
});

describe("accountant package export", () => {
  it("builds a known month in Portuguese and refuses others", async () => {
    const data = await demoRepositories.finance.load();
    expect(isMonth("2026-11")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(isMonth("11/2026")).toBe(false);

    const file = packageFile(data, "2026-11", "2026-12-07")!;
    expect(lines(file.content)[0]).toBe(
      "Seção;Data;Descrição;Categoria;Forma de pagamento;Valor (R$);Pedido;NFS-e;Comprovante",
    );
    expect(file.rowCount).toBe(lines(file.content).length - 1);
    expect(file.rowCount).toBeGreaterThan(0);
    expect(packageFile(data, "2025-01", "2026-12-07")).toBeNull();
  });
});
