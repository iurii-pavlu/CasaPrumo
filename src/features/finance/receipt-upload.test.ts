import { afterEach, describe, expect, it, vi } from "vitest";
import { RECEIPT_MAX_BYTES, receiptPath, receiptStatusOf, uploadReceipt } from "./receipt-upload";

describe("receipt upload from the screen (B-27b)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps the server's answers to the screen's words", () => {
    expect(receiptStatusOf(201, undefined)).toBe("ok");
    expect(receiptStatusOf(413, "TOO_LARGE")).toBe("too_large");
    expect(receiptStatusOf(415, "NOT_AN_IMAGE")).toBe("unsupported");
    expect(receiptStatusOf(409, "STALE")).toBe("stale");
    expect(receiptStatusOf(409, "NO_RECEIPT")).toBe("no_receipt");
    expect(receiptStatusOf(404, "NOT_FOUND")).toBe("not_found");
    expect(receiptStatusOf(503, "FILE_STORAGE_OFF")).toBe("storage_off");
    expect(receiptStatusOf(403, "FORBIDDEN")).toBe("forbidden");
    expect(receiptStatusOf(401, "SIGNED_OUT")).toBe("forbidden");
    expect(receiptStatusOf(500, "FAILED")).toBe("error");
  });

  it("escapes the row id in the address", () => {
    expect(receiptPath("a/b")).toBe("/api/finance/ledger/a%2Fb/receipt");
  });

  it("never sends a file over 15 MB", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const file = new File([new Uint8Array(RECEIPT_MAX_BYTES + 1)], "big.jpg", { type: "image/jpeg" });
    expect(await uploadReceipt("id", "v", file)).toEqual({ status: "too_large" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the version and the file, and answers the new version", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = init.body as FormData;
      expect(body.get("version")).toBe("2026-12-08T15:00:00.000Z");
      expect((body.get("file") as File).name).toBe("recibo.pdf");
      return Response.json(
        { entry: { id: "id", version: "2026-12-08T15:01:00.000Z" }, fileId: "f" },
        { status: 201 },
      );
    });
    vi.stubGlobal("fetch", fetch);
    const file = new File(["%PDF-1.4"], "recibo.pdf", { type: "application/pdf" });
    expect(await uploadReceipt("id", "2026-12-08T15:00:00.000Z", file)).toEqual({
      status: "ok",
      version: "2026-12-08T15:01:00.000Z",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/finance/ledger/id/receipt",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("says error when the network fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await uploadReceipt("id", "v", new File(["x"], "a.jpg"))).toEqual({ status: "error" });
  });
});
