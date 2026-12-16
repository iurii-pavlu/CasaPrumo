import { describe, expect, it } from "vitest";
import { otpauthUri } from "@/server/auth/totp";
import { qrPath } from "./qr";

describe("qrPath", () => {
  it("draws the otpauth address with a 4-module quiet zone", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "iurii@casaprumo.example");
    const { size, path } = qrPath(uri);
    // Version 6 or so for ~120 characters at level M: 41 modules + 8 of quiet zone.
    expect(size).toBeGreaterThanOrEqual(41 + 8);
    expect((size - 8 - 17) % 4).toBe(0);
    // The top-left finder pattern starts right after the quiet zone; the quiet zone is empty.
    expect(path.startsWith("M4 4h1v1h-1z")).toBe(true);
    expect(path).not.toMatch(/M[0-3] /);
  });

  it("is the same for the same address", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "a@b.example");
    expect(qrPath(uri)).toEqual(qrPath(uri));
  });
});
