import { describe, expect, it } from "vitest";
import { pixReceivedText } from "./pix-alert";
import type { ReceivedPix } from "./types";
import type { BookedPix } from "./webhook-intake";

const pix: ReceivedPix = {
  e2eId: "E00000000202612171500AAAAAAAAAAA",
  txid: null,
  amountCents: 45_000,
  paidAt: new Date("2026-12-17T15:00:00Z"),
  pixKey: "mock-pix-key@casaprumo.invalid",
  payerInfo: null,
  payerNameMasked: "Joana S.",
  refunds: [],
};

const booked = (outcome: BookedPix["outcome"], amountCents = 45_000): BookedPix => ({
  pix: { ...pix, amountCents },
  outcome,
});

describe("owner's Pix message (B-24b)", () => {
  it("says the order is paid", () => {
    const item = booked({
      kind: "booked",
      paymentId: "p",
      orderId: "o",
      orderNumber: "#0142",
      orderStatus: "paid",
      confirmedCents: 45_000,
      finalAmountCents: 45_000,
      paid: null,
    });
    expect(pixReceivedText(item, "ru")).toBe("Casa Prumo: получен Pix R$ 450,00, заказ #0142 оплачен.");
    expect(pixReceivedText(item, "pt-BR")).toBe("Casa Prumo: Pix de R$ 450,00 recebido, pedido #0142 pago.");
  });

  it("says what is still due after a partial payment", () => {
    const item = booked(
      {
        kind: "booked",
        paymentId: "p",
        orderId: "o",
        orderNumber: "#0142",
        orderStatus: "partially_paid",
        confirmedCents: 20_000,
        finalAmountCents: 45_000,
        paid: null,
      },
      20_000,
    );
    expect(pixReceivedText(item, "ru")).toBe(
      "Casa Prumo: получен Pix R$ 200,00, заказ #0142 оплачен частично, осталось R$ 250,00.",
    );
  });

  it("asks to match a Pix without an order, and keeps the payer out", () => {
    const text = pixReceivedText(
      booked({ kind: "unmatched", paymentId: "p", reason: "charge_closed", orderNumber: "#0139" }),
      "ru",
    );
    expect(text).toBe(
      "Casa Prumo: получен Pix R$ 450,00 по уже закрытому счёту заказа #0139. Сопоставьте его с заказом в «Финансах».",
    );
    expect(text).not.toContain("Joana");
  });

  it("stays silent on a repeat", () => {
    expect(
      pixReceivedText(booked({ kind: "duplicate", paymentId: "p", refundsReported: 0 }), "ru"),
    ).toBeNull();
  });
});
