import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES } from "@/server/files/images";
import { looksLikePdf, preparePdf } from "./receipts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("PDF receipts (B-27b)", () => {
  it("knows a PDF by its first bytes", () => {
    expect(looksLikePdf(bytes("%PDF-1.7\n..."))).toBe(true);
    expect(looksLikePdf(bytes("%PDF"))).toBe(false);
    expect(looksLikePdf(bytes("<html>%PDF-1.7"))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
  });

  it("keeps a PDF as it came, and refuses other bytes or one over 15 MB", () => {
    const pdf = bytes("%PDF-1.4\n%%EOF\n");
    expect(preparePdf(pdf)).toEqual({ bytes: pdf, mime: "application/pdf" });
    expect(preparePdf(bytes("GIF89a"))).toBeNull();
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set(bytes("%PDF-1.4"));
    expect(preparePdf(big)).toBeNull();
  });
});
