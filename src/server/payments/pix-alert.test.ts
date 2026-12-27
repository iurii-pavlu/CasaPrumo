import { describe, expect, it } from "vitest";
import { countsAsRefunded, pixReceivedText, pixRefundText, reconcileAlertText } from "./pix-alert";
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

  it("says the order still waits when the bank had already given the Pix back (S1d)", () => {
    const item = booked({
      kind: "booked",
      paymentId: "p",
      orderId: "o",
      orderNumber: "#0142",
      orderStatus: "awaiting_payment",
      confirmedCents: 0,
      finalAmountCents: 45_000,
      paid: null,
      refundsBooked: { count: 1, cents: 45_000, undecided: 1, clashes: 0 },
    });
    expect(pixReceivedText(item, "ru")).toBe(
      "Casa Prumo: получен Pix R$ 450,00, но банк уже вернул его клиенту; заказ #0142 ждёт оплату.",
    );
  });

  it("asks nothing for a Pix without an order the bank had already given back in full (S1d-4)", () => {
    const item = booked({
      kind: "unmatched",
      paymentId: "p",
      reason: "no_txid",
      orderNumber: null,
      refundsBooked: { count: 1, cents: 45_000, undecided: 0, clashes: 0 },
    });
    expect(pixReceivedText(item, "ru")).toBe(
      "Casa Prumo: получен Pix R$ 450,00 без заказа, но банк уже вернул его клиенту целиком. Ничего делать не нужно.",
    );
    const part = booked({
      kind: "unmatched",
      paymentId: "p",
      reason: "no_txid",
      orderNumber: null,
      refundsBooked: { count: 1, cents: 10_000, undecided: 0, clashes: 0 },
    });
    expect(pixReceivedText(part, "ru")).toContain("Сопоставьте его с заказом");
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
      pixReceivedText(
        booked({ kind: "duplicate", paymentId: "p", refundsReported: 0, refundCentsReported: 0 }),
        "ru",
      ),
    ).toBeNull();
  });
});

describe("urgent Pix alerts for the owner (B-47 S2)", () => {
  it("names each refund with its state, the payment and the order, never the payer", () => {
    const report = {
      refunds: [
        { amountCents: 10_000, status: "DEVOLVIDO" },
        { amountCents: 5_000, status: "EM_PROCESSAMENTO" },
        { amountCents: 2_000, status: "NAO_REALIZADO" },
        { amountCents: 1_000, status: "OUTRO" },
      ],
      paidCents: 45_000,
      orderNumber: "#0142",
    };
    expect(pixRefundText(report, "ru")).toBe(
      "Casa Prumo: банк сообщил о возврате по Pix на R$ 450,00, заказ #0142: R$ 100,00 (выполнен), R$ 50,00 (в обработке), R$ 20,00 (не выполнен), R$ 10,00 (статус неизвестен). Проверьте эту оплату в банке и в «Финансах».",
    );
    expect(
      pixRefundText({ ...report, refunds: report.refunds.slice(0, 1), orderNumber: null }, "pt-BR"),
    ).toBe(
      "Casa Prumo: o banco informou uma devolução do Pix de R$ 450,00, Pix sem pedido: R$ 100,00 (devolvido). Confira este pagamento no banco e em «Finanças».",
    );
    expect(countsAsRefunded({ status: "NAO_REALIZADO" })).toBe(false);
    expect(countsAsRefunded({ status: "DEVOLVIDO" })).toBe(true);
  });

  it("says what a reconcile run left out and when its window was cut", () => {
    const alert = { notBookable: 1, unreadable: 2, retry: 0, cappedBefore: "2026-12-15" };
    expect(reconcileAlertText(alert, "ru")).toBe(
      "Casa Prumo: сверка Pix с банком требует проверки: не удалось записать Pix: 1; записи банка, которые не прочитать: 2; сверка не шла больше 7 дней, Pix до 15.12.2026 сверьте в банке. Подробности в журнале действий.",
    );
    expect(
      reconcileAlertText({ ...alert, notBookable: 0, unreadable: 0, retry: 3, cappedBefore: null }, "pt-BR"),
    ).toBe(
      "Casa Prumo: a conciliação de Pix com o banco precisa de atenção: Pix aguardando a próxima conciliação (configuração de repasses): 3. Detalhes no histórico de ações.",
    );
  });
});
