import { describe, expect, it } from "vitest";
import { MAX_LINES, morningDigestText, saoPauloDay, type MorningDigest } from "./morning";

// B-33: the morning digest is a template; these snapshots are the message the owner reads.
// Invented data only.

const full: MorningDigest = {
  day: "2026-12-21",
  jobs: [
    {
      installer: "Mestre Dois",
      items: [{ time: "10:30", order: "#0143", city: "Balneário Camboriú" }],
    },
    {
      installer: "Mestre Um",
      items: [
        { time: "09:00", order: "#0142", city: "Blumenau" },
        { time: "14:00", order: "#0145", city: "Blumenau" },
      ],
    },
  ],
  yesterday: { incomeCents: 125_000, payments: 3, paymentsCents: 125_000, unmatchedOpen: 1 },
  quotesWaiting: { count: 2, cents: 340_000 },
  followUpsDue: 4,
  cases: { open: 2, overdue: 1 },
  risks: [
    {
      kind: "kr",
      labelRu: "25 оплаченных заказов",
      labelPt: "25 pedidos pagos",
      scoreBp: 2800,
      expectedBp: 5000,
    },
    { kind: "unpaid", order: "#0139", hoursSinceFinish: 30 },
    { kind: "backup", lastOkAt: new Date("2026-12-19T06:00:00Z") },
  ],
};

const quiet: MorningDigest = {
  day: "2026-12-26",
  jobs: [],
  yesterday: { incomeCents: 0, payments: 0, paymentsCents: 0, unmatchedOpen: 0 },
  quotesWaiting: { count: 0, cents: 0 },
  followUpsDue: 0,
  cases: { open: 0, overdue: 0 },
  risks: [],
};

describe("morning digest text (B-33)", () => {
  it("a full day, in Russian", () => {
    expect(morningDigestText(full, "ru")).toMatchInlineSnapshot(`
      "Casa Prumo · утро, пн 21.12

      Работы сегодня (3):
      • Mestre Dois: 10:30 #0143 Balneário Camboriú
      • Mestre Um: 09:00 #0142 Blumenau, 14:00 #0145 Blumenau

      Вчера: выручка R$ 1.250,00; оплат 3 на R$ 1.250,00.
      Pix без заказа ждут сопоставления: 1.
      Сметы ждут ответа: 2 на R$ 3.400,00.
      Follow-ups на сегодня: 4.
      Открытые кейсы: 2, просрочено 1.

      Риски:
      • KR «25 оплаченных заказов» отстаёт: 0,28 при плане 0,50
      • Заказ #0139 не оплачен 30 ч после работы
      • Бэкап: нет удачной копии больше 26 ч"
    `);
  });

  it("a full day, in Portuguese", () => {
    expect(morningDigestText(full, "pt-BR")).toMatchInlineSnapshot(`
      "Casa Prumo · manhã, seg 21.12

      Serviços hoje (3):
      • Mestre Dois: 10:30 #0143 Balneário Camboriú
      • Mestre Um: 09:00 #0142 Blumenau, 14:00 #0145 Blumenau

      Ontem: receita R$ 1.250,00; 3 pagamentos, R$ 1.250,00.
      Pix sem pedido aguardando associação: 1.
      Orçamentos aguardando resposta: 2, R$ 3.400,00.
      Follow-ups para hoje: 4.
      Casos abertos: 2, 1 atrasado.

      Riscos:
      • KR «25 pedidos pagos» atrasado: 0,28, previsto 0,50
      • Pedido #0139 sem pagamento 30 h após o serviço
      • Backup: nenhuma cópia bem-sucedida há mais de 26 h"
    `);
  });

  it("a quiet day says so instead of empty lists", () => {
    expect(morningDigestText(quiet, "ru")).toMatchInlineSnapshot(`
      "Casa Prumo · утро, сб 26.12

      Работ сегодня нет.

      Вчера: выручка R$ 0,00; оплат 0 на R$ 0,00.
      Сметы ждут ответа: 0.
      Follow-ups на сегодня: 0.
      Открытые кейсы: 0.

      Рисков нет."
    `);
  });

  it("keeps long lists short and the message under Telegram's limit", () => {
    const busy: MorningDigest = {
      ...full,
      jobs: Array.from({ length: 30 }, (_, i) => ({
        installer: `Mestre ${i}`,
        items: [{ time: "08:00", order: `#${1000 + i}`, city: "Blumenau" }],
      })),
      risks: Array.from({ length: 30 }, (_, i) => ({
        kind: "unpaid" as const,
        order: `#${2000 + i}`,
        hoursSinceFinish: 25,
      })),
    };
    const text = morningDigestText(busy, "ru");
    expect(text.split("\n").filter((l) => l.startsWith("• Mestre"))).toHaveLength(MAX_LINES - 1);
    expect(text).toContain("• … и ещё 23");
    expect(text).toContain("Работы сегодня (30):");
    expect(text.length).toBeLessThan(4096);
    expect(morningDigestText({ ...full, risks: [{ kind: "backup", lastOkAt: null }] }, "ru")).toContain(
      "• Бэкап: удачных копий ещё не было",
    );
  });

  it("days are São Paulo days", () => {
    expect(saoPauloDay(new Date("2026-12-21T02:59:00Z"))).toBe("2026-12-20");
    expect(saoPauloDay(new Date("2026-12-21T03:00:00Z"))).toBe("2026-12-21");
  });
});
