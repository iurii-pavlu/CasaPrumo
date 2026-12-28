/**
 * One sample of every Telegram notification the panel sends today (B-31b), built with the same
 * text functions the services use, so `npm run telegram:check -- --samples` shows the owner on
 * his own bot exactly what each event looks like. Invented data only (LGPD). Each sample is marked
 * «[Образец]» / «[Exemplo]» so it is never taken for a real event.
 */
import { aiAlertTexts } from "@/server/ai-visibility/weekly-rules";
import { booksAlertTexts } from "@/server/finance/books-check";
import { newDeviceText } from "@/server/auth/new-device-alert";
import { alertText } from "@/server/backups/alerts";
import { morningDigestText } from "@/server/digest/morning";
import { humanRequestedText } from "@/server/bot/human-alert";
import { chainBreakTexts } from "@/server/jobs/audit-chain-check";
import { jobProblemTexts } from "@/server/jobs/job-alerts";
import { newLeadText } from "@/server/leads/lead-alert";
import { pixReceivedText, pixRefundText } from "@/server/payments/pix-alert";
import { alertTexts as serverAlertTexts, type ServerMetricsRow } from "@/server/server-health/metrics";
import type { BookedPix } from "@/server/payments/webhook-intake";
import type { BotLocale } from "@/server/telegram";
import type { ServerEvent } from "./rules";

export interface NotificationSample {
  event: ServerEvent;
  /** What the sample shows, for the console. */
  label: string;
  text: Record<BotLocale, string>;
}

const pix = (outcome: BookedPix["outcome"], amountCents: number): BookedPix => ({
  pix: {
    e2eId: "E00000000202612211200SAMPLE00001",
    txid: null,
    amountCents,
    paidAt: new Date("2026-12-21T15:00:00Z"),
    pixKey: "sample@casaprumo.invalid",
    payerInfo: null,
    payerNameMasked: "Cliente E.",
    refunds: [],
  },
  outcome,
});

const both = (build: (locale: BotLocale) => string | null): Record<BotLocale, string> => ({
  ru: build("ru") ?? "",
  "pt-BR": build("pt-BR") ?? "",
});

const SAMPLE_PREFIX: Record<BotLocale, string> = { ru: "[Образец] ", "pt-BR": "[Exemplo] " };

/** Every event that has a sender in the panel today (the rest are listed in BACKEND §16.3). */
/** A server with 9 GB of 80 GB free (B-44a, `serverHealth`). */
const sampleServer: ServerMetricsRow = {
  resolution: "minute",
  ts: new Date("2026-12-21T15:00:00Z"),
  samples: 1,
  load1X100: 42,
  load5X100: 40,
  load15X100: 38,
  cores: 4,
  memUsedMib: 3174,
  memTotalMib: 8192,
  swapUsedMib: 0,
  swapTotalMib: 2048,
  diskUsedMib: 72_704,
  diskTotalMib: 81_920,
  uptimeSeconds: 86_400,
  dbSizeMib: 120,
  dbConnections: 8,
  queueBacklog: 0,
  walLagMinutes: 1,
  backupAgeMinutes: 300,
};

export function notificationSamples(): NotificationSample[] {
  const paid = pix(
    {
      kind: "booked",
      paymentId: "sample-1",
      orderId: "sample-order",
      orderNumber: "#0142",
      orderStatus: "paid",
      confirmedCents: 45_000,
      finalAmountCents: 45_000,
      paid: null,
    },
    45_000,
  );
  const partial = pix(
    {
      kind: "booked",
      paymentId: "sample-2",
      orderId: "sample-order",
      orderNumber: "#0143",
      orderStatus: "partially_paid",
      confirmedCents: 20_000,
      finalAmountCents: 60_000,
      paid: null,
    },
    20_000,
  );
  const unmatched = pix(
    { kind: "unmatched", paymentId: "sample-3", reason: "no_txid", orderNumber: null },
    8_000,
  );
  const samples: NotificationSample[] = [
    {
      event: "newLead",
      label: "новая заявка",
      text: both((l) =>
        newLeadText(
          {
            orderNumber: "#0153",
            cityName: "Blumenau",
            source: "ig_ads",
            campaignCode: "IG03",
            isNewClient: true,
          },
          l,
        ),
      ),
    },
    {
      event: "pixReceived",
      label: "Pix получен, заказ оплачен",
      text: both((l) => pixReceivedText(paid, l)),
    },
    {
      event: "pixReceived",
      label: "Pix получен, оплата частичная",
      text: both((l) => pixReceivedText(partial, l)),
    },
    {
      event: "unmatchedPayment",
      label: "Pix без заказа (срочно)",
      text: both((l) => pixReceivedText(unmatched, l)),
    },
    {
      event: "backupFailed",
      label: "бэкап не удался (срочно)",
      text: both((l) =>
        alertText(
          {
            kind: "backup_failed",
            error: "disk full",
            attempts: 3,
            lastOkAt: new Date("2026-12-20T06:00:00Z"),
          },
          l,
        ),
      ),
    },
    {
      event: "newDeviceLogin",
      label: "вход с нового устройства (срочно)",
      text: both((l) =>
        newDeviceText(
          {
            userId: "sample",
            name: "Mestre Exemplo",
            role: "installer",
            label: "Chrome · Android",
            ip: "203.0.113.7",
            at: new Date("2026-12-21T12:30:00Z"),
          },
          l,
        ),
      ),
    },
    { event: "auditChainBroken", label: "журнал действий нарушен (срочно)", text: chainBreakTexts(1234) },
    { event: "booksMismatch", label: "сверка книг нашла расхождение", text: booksAlertTexts(2) },
    {
      event: "morningDigest",
      label: "утренняя сводка",
      text: both((l) =>
        morningDigestText(
          {
            day: "2026-12-21",
            jobs: [
              { installer: "Mestre Exemplo", items: [{ time: "09:00", order: "#0142", city: "Blumenau" }] },
            ],
            yesterday: { incomeCents: 45_000, payments: 1, paymentsCents: 45_000, unmatchedOpen: 0 },
            quotesWaiting: { count: 2, cents: 340_000 },
            followUpsDue: 1,
            cases: { open: 0, overdue: 0 },
            risks: [{ kind: "unpaid", order: "#0139", hoursSinceFinish: 30 }],
          },
          l,
        ),
      ),
    },
    {
      event: "serverHealth",
      label: "на сервере мало места (срочно)",
      text: serverAlertTexts("disk", sampleServer),
    },
    {
      event: "pixAttention",
      label: "банк сообщил о возврате Pix (срочно)",
      text: both((l) =>
        pixRefundText(
          {
            refunds: [{ amountCents: 45_000, status: "DEVOLVIDO" }],
            paidCents: 45_000,
            orderNumber: "#0142",
          },
          l,
        ),
      ),
    },
    {
      event: "jobProblem",
      label: "фоновая задача не сработала",
      text: jobProblemTexts([
        { kind: "missed", job: "margin_recalc", dueAt: new Date("2026-12-21T05:30:00Z") },
      ]),
    },
    {
      event: "humanRequested",
      label: "в боте Instagram просят человека (срочно в рабочее время)",
      text: both((l) =>
        humanRequestedText(
          { at: new Date("2026-12-21T17:40:00Z"), city: { slug: "blumenau", name: "Blumenau" } },
          l,
        ),
      ),
    },
    {
      event: "aiVisibility",
      label: "ИИ-ассистент впервые назвал Casa Prumo",
      text: aiAlertTexts({ rule: "first_mention", mentions: 2, answers: 42 }),
    },
  ];
  return samples.map((s) => ({
    ...s,
    text: { ru: SAMPLE_PREFIX.ru + s.text.ru, "pt-BR": SAMPLE_PREFIX["pt-BR"] + s.text["pt-BR"] },
  }));
}
