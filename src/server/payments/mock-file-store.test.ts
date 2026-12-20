import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InterMockAdapter } from "./mock-adapter";
import { createFilePixStore, mockStoreFromEnv } from "./mock-file-store";

const SECRET = "test-webhook-secret-0123456789abcdef";
const TXID = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6001";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "inter-mock-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("bank mock in files (B-25a)", () => {
  it("lets two processes' mocks see one bank: a charge made by the app is paid by the client and confirmed by the worker", async () => {
    const dir = tempDir();
    const app = new InterMockAdapter({ webhookSecret: SECRET, store: createFilePixStore(dir) });
    const client = new InterMockAdapter({ webhookSecret: SECRET, store: createFilePixStore(dir) });
    const worker = new InterMockAdapter({ webhookSecret: SECRET, store: createFilePixStore(dir) });

    const charge = await app.createCharge({ txid: TXID, amountCents: 45_000, expiresInSeconds: 3600 });
    const { pix } = client.simulatePayment({ txid: TXID, payerName: "Joana Silva" });

    expect((await worker.getCharge(TXID)).state).toBe("paid");
    const confirmed = await app.getReceivedPix(pix.e2eId);
    expect(confirmed).toEqual(pix);
    expect(confirmed?.paidAt).toBeInstanceOf(Date);
    const listed = await worker.listReceivedPix(new Date(Date.now() - 60_000), new Date(Date.now() + 60_000));
    expect(listed.payments.map((p) => p.e2eId)).toEqual([pix.e2eId]);
    // The same txid with another amount is still refused across processes.
    await expect(
      worker.createCharge({ txid: TXID, amountCents: 1, expiresInSeconds: 60 }),
    ).rejects.toMatchObject({
      code: "TXID_CONFLICT",
    });
    expect(charge.createdAt).toBeInstanceOf(Date);
    // No temporary file is left behind.
    expect(readdirSync(join(dir, "charges"))).toEqual([`${TXID}.json`]);
  });

  it("never turns a name that is not a txid or EndToEndId into a path", () => {
    const store = createFilePixStore(tempDir());
    expect(() => store.getCharge("../../etc/passwd")).toThrow(/txid/);
    expect(() => store.getPix("..\\x")).toThrow(/EndToEndId/);
    expect(store.getCharge(TXID)).toBeUndefined();
  });

  it("is used only when INTER_MOCK_DIR is set", () => {
    expect(mockStoreFromEnv({})).toBeUndefined();
    expect(mockStoreFromEnv({ INTER_MOCK_DIR: "  " })).toBeUndefined();
    expect(mockStoreFromEnv({ INTER_MOCK_DIR: tempDir() })).toBeDefined();
  });
});
