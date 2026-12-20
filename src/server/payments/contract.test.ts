/**
 * Contract tests (B-22, BACKEND §13): the mock and the real Banco Inter
 * adapter must behave the same. The real adapter runs its own request
 * building against a fake bank made from the recorded fixtures
 * (`testing.ts`), so no test reaches the network.
 */
import { beforeEach, describe, expect, it } from "vitest";
import duplicate from "./fixtures/webhook-duplicate.json";
import paid from "./fixtures/webhook-paid.json";
import partial from "./fixtures/webhook-partial.json";
import refund from "./fixtures/webhook-refund.json";
import unknownTxid from "./fixtures/webhook-unknown-txid.json";
import { PixError } from "./errors";
import { centsToDecimal } from "./format";
import { InterPixAdapter } from "./inter-adapter";
import { InterMockAdapter } from "./mock-adapter";
import { createFakeInterBank, FIXTURE_PIX_KEY, FIXTURE_TXID } from "./testing";
import type { PixProvider } from "./types";

const SECRET = "contract-webhook-secret-0123456789abcdef";
const START = new Date("2026-12-15T17:20:00.000Z");

interface Harness {
  provider: PixProvider;
  /** A payer pays; returns the EndToEndId and the webhook body the bank sends. */
  pay(txid: string | null, amountCents: number): { e2eId: string; webhookBody: string };
  advance(seconds: number): void;
  /** Requests that reached the bank (the mock has none). */
  bankRequests(): number;
}

function mockHarness(): Harness {
  let now = START;
  const provider = new InterMockAdapter({ webhookSecret: SECRET, now: () => now });
  return {
    provider,
    pay(txid, amountCents) {
      const { pix, webhookBody } = provider.simulatePayment({ txid: txid ?? undefined, amountCents });
      return { e2eId: pix.e2eId, webhookBody };
    },
    advance(seconds) {
      now = new Date(now.getTime() + seconds * 1000);
    },
    bankRequests: () => 0,
  };
}

function interHarness(): Harness {
  let now = START;
  let seq = 0;
  const bank = createFakeInterBank({ now: () => now });
  const provider = new InterPixAdapter(
    { clientId: "id", clientSecret: "secret", pixKey: FIXTURE_PIX_KEY, webhookSecret: SECRET },
    { transport: bank.transport, now: () => now },
  );
  return {
    provider,
    pay(txid, amountCents) {
      seq += 1;
      const e2eId = `E99999999202612151432${String(seq).padStart(11, "0")}`;
      return { e2eId, webhookBody: bank.pay(txid, centsToDecimal(amountCents), e2eId) };
    },
    advance(seconds) {
      now = new Date(now.getTime() + seconds * 1000);
    },
    bankRequests: () => bank.requests.length,
  };
}

async function codeOf(run: () => unknown): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    if (error instanceof PixError) return error.code;
    throw error;
  }
  return undefined;
}

const charge = { txid: FIXTURE_TXID, amountCents: 45_000, expiresInSeconds: 3600 };

describe.each([
  ["mock", mockHarness],
  ["Banco Inter (fake bank)", interHarness],
])("Pix provider contract: %s", (_name, makeHarness) => {
  let h: Harness;
  beforeEach(() => {
    h = makeHarness();
  });

  it("creates an active charge with a QR payload", async () => {
    const created = await h.provider.createCharge(charge);
    expect(created).toMatchObject({
      provider: h.provider.name,
      txid: FIXTURE_TXID,
      state: "active",
      amountCents: 45_000,
    });
    expect(created.qrPayload.length).toBeGreaterThan(0);
    expect(created.createdAt.toISOString()).toBe(START.toISOString());
    expect(created.expiresAt.getTime() - created.createdAt.getTime()).toBe(3600 * 1000);
  });

  it("is idempotent by txid: a repeated create returns the same charge", async () => {
    const first = await h.provider.createCharge(charge);
    h.advance(30);
    const again = await h.provider.createCharge(charge);
    expect(again).toEqual(first);
  });

  it("refuses the same txid for another amount", async () => {
    await h.provider.createCharge(charge);
    expect(await codeOf(() => h.provider.createCharge({ ...charge, amountCents: 45_001 }))).toBe(
      "TXID_CONFLICT",
    );
  });

  it("checks input before anything reaches the bank", async () => {
    expect(await codeOf(() => h.provider.createCharge({ ...charge, txid: "CP-0148" }))).toBe("TXID_INVALID");
    expect(await codeOf(() => h.provider.createCharge({ ...charge, amountCents: 0 }))).toBe("INVALID_INPUT");
    expect(await codeOf(() => h.provider.createCharge({ ...charge, amountCents: 99.5 }))).toBe(
      "INVALID_INPUT",
    );
    expect(await codeOf(() => h.provider.getCharge("short"))).toBe("TXID_INVALID");
    expect(await codeOf(() => h.provider.getReceivedPix("E1"))).toBe("E2E_ID_INVALID");
    expect(h.bankRequests()).toBe(0);
  });

  it("reports an unknown charge and an unknown Pix", async () => {
    expect(await codeOf(() => h.provider.getCharge("Z".repeat(30)))).toBe("CHARGE_NOT_FOUND");
    expect(await h.provider.getReceivedPix("E99999999202612151432NoSuchPix00")).toBeNull();
  });

  it("full payment: charge paid, Pix confirmed by the bank, webhook matches", async () => {
    await h.provider.createCharge(charge);
    const { e2eId, webhookBody } = h.pay(FIXTURE_TXID, 45_000);
    expect((await h.provider.getCharge(FIXTURE_TXID)).state).toBe("paid");
    const confirmed = await h.provider.getReceivedPix(e2eId);
    expect(confirmed).toMatchObject({ e2eId, txid: FIXTURE_TXID, amountCents: 45_000 });
    const batch = h.provider.parseWebhook({
      body: webhookBody,
      providedSecret: SECRET,
      clientCertVerified: true,
    });
    expect(batch.payments).toHaveLength(1);
    expect(batch.payments[0]).toMatchObject({ e2eId, txid: FIXTURE_TXID, amountCents: 45_000 });
  });

  it("partial payment: the charge stays active, the Pix carries the amount paid", async () => {
    await h.provider.createCharge(charge);
    const { e2eId } = h.pay(FIXTURE_TXID, 20_000);
    expect((await h.provider.getCharge(FIXTURE_TXID)).state).toBe("active");
    expect((await h.provider.getReceivedPix(e2eId))?.amountCents).toBe(20_000);
  });

  it("Pix sent to the key without a txid", async () => {
    const { e2eId, webhookBody } = h.pay(null, 8_050);
    expect((await h.provider.getReceivedPix(e2eId))?.txid).toBeNull();
    expect(
      h.provider.parseWebhook({ body: webhookBody, providedSecret: SECRET, clientCertVerified: true })
        .payments[0].txid,
    ).toBeNull();
  });

  it("an unpaid charge expires after its time", async () => {
    await h.provider.createCharge(charge);
    h.advance(3599);
    expect((await h.provider.getCharge(FIXTURE_TXID)).state).toBe("active");
    h.advance(1);
    expect((await h.provider.getCharge(FIXTURE_TXID)).state).toBe("expired");
  });

  it("withdraws an active charge: it reads cancelled and can no longer be paid (B-27c)", async () => {
    await h.provider.createCharge(charge);
    const cancelled = await h.provider.cancelCharge(FIXTURE_TXID);
    expect(cancelled).toMatchObject({ txid: FIXTURE_TXID, state: "cancelled", amountCents: 45_000 });
    expect((await h.provider.getCharge(FIXTURE_TXID)).state).toBe("cancelled");
    expect(() => h.pay(FIXTURE_TXID, 45_000)).toThrow();
    // Withdrawing again changes nothing and says so.
    expect((await h.provider.cancelCharge(FIXTURE_TXID)).state).toBe("cancelled");
  });

  it("a charge paid or expired before the withdrawal is answered as it is (B-27c)", async () => {
    await h.provider.createCharge(charge);
    h.pay(FIXTURE_TXID, 45_000);
    expect((await h.provider.cancelCharge(FIXTURE_TXID)).state).toBe("paid");
    await h.provider.createCharge({ ...charge, txid: `${FIXTURE_TXID.slice(0, -1)}9` });
    h.advance(3600);
    expect((await h.provider.cancelCharge(`${FIXTURE_TXID.slice(0, -1)}9`)).state).toBe("expired");
    expect(await codeOf(() => h.provider.cancelCharge("Z".repeat(30)))).toBe("CHARGE_NOT_FOUND");
    expect(await codeOf(() => h.provider.cancelCharge("short"))).toBe("TXID_INVALID");
  });

  it("refuses a webhook without the shared secret", async () => {
    const body = JSON.stringify(paid);
    for (const providedSecret of [null, "", "wrong", SECRET.slice(0, -1)])
      expect(
        await codeOf(() => h.provider.parseWebhook({ body, providedSecret, clientCertVerified: true })),
      ).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("lists received Pix in a window, page by page", async () => {
    await h.provider.createCharge(charge);
    const first = h.pay(FIXTURE_TXID, 45_000);
    h.advance(60);
    const second = h.pay(null, 8_050);
    const from = new Date(START.getTime() - 60_000);
    const to = new Date(START.getTime() + 3600_000);
    const page = await h.provider.listReceivedPix(from, to);
    expect(page.payments.map((p) => [p.e2eId, p.txid, p.amountCents])).toEqual([
      [first.e2eId, FIXTURE_TXID, 45_000],
      [second.e2eId, null, 8_050],
    ]);
    expect([page.page, page.pageCount]).toEqual([0, 1]);
    const later = await h.provider.listReceivedPix(new Date(START.getTime() + 30_000), to);
    expect(later.payments.map((p) => p.e2eId)).toEqual([second.e2eId]);
    expect(await codeOf(() => h.provider.listReceivedPix(to, from))).toBe("INVALID_INPUT");
    expect(
      await codeOf(() => h.provider.listReceivedPix(from, new Date(from.getTime() + 8 * 86_400_000))),
    ).toBe("INVALID_INPUT");
  });

  it.each([
    ["paid", paid, [[FIXTURE_TXID, 45_000]], 0],
    ["duplicate", duplicate, [[FIXTURE_TXID, 45_000]], 1],
    [
      "unknown txid",
      unknownTxid,
      [
        ["CP9999UNKNOWN0000000000000099", 12_000],
        [null, 8_050],
      ],
      0,
    ],
    ["partial", partial, [[FIXTURE_TXID, 20_000]], 0],
    ["refund", refund, [[FIXTURE_TXID, 45_000]], 0],
  ])("recorded webhook %s parses the same on every provider", (_label, fixture, expected, dropped) => {
    const batch = h.provider.parseWebhook({
      body: JSON.stringify(fixture),
      providedSecret: SECRET,
      clientCertVerified: true,
    });
    expect(batch.payments.map((p) => [p.txid, p.amountCents])).toEqual(expected);
    expect(batch.duplicatesDropped).toBe(dropped);
  });
});

describe("Banco Inter only", () => {
  it("refuses a webhook whose client certificate the proxy did not verify", async () => {
    const h = interHarness();
    expect(
      await codeOf(() =>
        h.provider.parseWebhook({
          body: JSON.stringify(paid),
          providedSecret: SECRET,
          clientCertVerified: false,
        }),
      ),
    ).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("a bank that answers a repeated PUT with 200 cannot change the amount", async () => {
    let now = START;
    const bank = createFakeInterBank({ now: () => now, repeatedPut: "revise" });
    const adapter = new InterPixAdapter(
      { clientId: "id", clientSecret: "secret", pixKey: FIXTURE_PIX_KEY, webhookSecret: SECRET },
      { transport: bank.transport, now: () => now },
    );
    await adapter.createCharge(charge);
    now = new Date(START.getTime() + 1000);
    expect((await adapter.createCharge(charge)).amountCents).toBe(45_000);
    // A bank that answers a different echo than asked is caught too.
    const echoed = createFakeInterBank({ now: () => now });
    const lying: typeof echoed.transport = async (req) => {
      const res = await echoed.transport(req);
      return req.method === "PUT" ? { ...res, body: res.body.replace('"450.00"', '"45.00"') } : res;
    };
    const adapter2 = new InterPixAdapter(
      { clientId: "id", clientSecret: "secret", pixKey: FIXTURE_PIX_KEY, webhookSecret: SECRET },
      { transport: lying, now: () => now },
    );
    expect(await codeOf(() => adapter2.createCharge(charge))).toBe("TXID_CONFLICT");
  });
});

describe("mock only", () => {
  it("needs no client certificate (no bank calls it), but still the secret", async () => {
    const mock = new InterMockAdapter({ webhookSecret: SECRET });
    const body = JSON.stringify(paid);
    expect(
      mock.parseWebhook({ body, providedSecret: SECRET, clientCertVerified: false }).payments,
    ).toHaveLength(1);
    expect(
      await codeOf(() => mock.parseWebhook({ body, providedSecret: "x", clientCertVerified: false })),
    ).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("cannot be paid by a real bank app: the QR payload is not a BR Code", async () => {
    const mock = new InterMockAdapter({ webhookSecret: SECRET, now: () => START });
    const created = await mock.createCharge(charge);
    expect(created.qrPayload).toBe(`MOCK.PIX/v1/${FIXTURE_TXID}/450.00`);
    expect(created.qrPayload.startsWith("000201")).toBe(false);
  });

  it("refuses to pay an expired or unknown charge", async () => {
    let now = START;
    const mock = new InterMockAdapter({ webhookSecret: SECRET, now: () => now });
    await mock.createCharge(charge);
    now = new Date(START.getTime() + 3600 * 1000);
    expect(await codeOf(() => mock.simulatePayment({ txid: FIXTURE_TXID }))).toBe("INVALID_INPUT");
    expect(await codeOf(() => mock.simulatePayment({ txid: "Y".repeat(26) }))).toBe("CHARGE_NOT_FOUND");
  });

  it("refuses every webhook when no secret is configured", async () => {
    const mock = new InterMockAdapter({ webhookSecret: "" });
    expect(
      await codeOf(() =>
        mock.parseWebhook({ body: JSON.stringify(paid), providedSecret: "", clientCertVerified: true }),
      ),
    ).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("makes EndToEndIds in the bank format, one per payment", async () => {
    const mock = new InterMockAdapter({ webhookSecret: SECRET, now: () => START });
    const a = mock.simulatePayment({ amountCents: 100 }).pix.e2eId;
    const b = mock.simulatePayment({ amountCents: 100 }).pix.e2eId;
    expect(a).toMatch(/^E00000000202612151720[A-Z0-9]{11}$/);
    expect(a).not.toBe(b);
  });

  it("returns copies, so a caller cannot change its state", async () => {
    const mock = new InterMockAdapter({ webhookSecret: SECRET, now: () => START });
    const created = await mock.createCharge(charge);
    created.state = "paid";
    created.expiresAt.setTime(0);
    expect(await mock.getCharge(FIXTURE_TXID)).toMatchObject({ state: "active" });
    expect((await mock.getCharge(FIXTURE_TXID)).expiresAt.getTime()).toBeGreaterThan(0);
  });
});
