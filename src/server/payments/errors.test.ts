import { describe, expect, it } from "vitest";
import { PixError } from "./errors";

describe("PixError", () => {
  it("shows the caller the details of its own mistake", () => {
    expect(new PixError("TXID_CONFLICT", "txid already used", { txid: "T" }).toBody()).toEqual({
      error: { code: "TXID_CONFLICT", message: "txid already used", details: { txid: "T" } },
    });
  });

  it("keeps server-side details (paths, the bank's answer) out of the API body", () => {
    const config = new PixError("CONFIG_INVALID", "cannot read", { certPath: "/etc/inter.crt" });
    const bank = new PixError("PROVIDER_REJECTED", "refused", { status: 400, title: "Cobrança inválida." });
    expect(config.toBody().error.details).toEqual({});
    expect(bank.toBody().error.details).toEqual({});
    expect(bank.details).toEqual({ status: 400, title: "Cobrança inválida." });
  });

  it("marks only an unavailable bank as worth retrying", () => {
    expect(new PixError("PROVIDER_UNAVAILABLE", "x").retryable).toBe(true);
    expect(new PixError("PROVIDER_REJECTED", "x").retryable).toBe(false);
  });
});
