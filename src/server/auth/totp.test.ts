import { describe, expect, it } from "vitest";
import {
  backupCodeHash,
  base32Decode,
  base32Encode,
  generateBackupCodes,
  generateTotpSecret,
  groupSecret,
  matchTotp,
  normalizeBackupCode,
  otpauthUri,
  totpCode,
  totpStep,
} from "./totp";

// RFC 6238 appendix B, SHA-1 rows: the shared secret is the ASCII string "12345678901234567890".
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const RFC_VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP (B-09)", () => {
  it("matches the RFC 6238 test vectors", () => {
    for (const [seconds, code] of RFC_VECTORS) {
      expect(totpCode(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(code);
      // Six digits, as Google Authenticator shows them: the last six of the eight.
      expect(totpCode(RFC_SECRET, totpStep(seconds * 1000))).toBe(code.slice(2));
    }
  });

  it("base32 round-trips and matches RFC 4648", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("mzxw 6ytb oi======")?.toString()).toBe("foobar");
    expect(base32Decode("not base32!")).toBeNull();
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(secret)!)).toBe(secret);
  });

  it("accepts the current step and one either side, once", () => {
    const at = 1_765_000_000_000;
    const step = totpStep(at);
    const code = (s: number) => totpCode(RFC_SECRET, s);
    expect(matchTotp(RFC_SECRET, code(step), { atMs: at })).toBe(step);
    expect(matchTotp(RFC_SECRET, code(step - 1), { atMs: at })).toBe(step - 1);
    expect(matchTotp(RFC_SECRET, code(step + 1), { atMs: at })).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, code(step - 2), { atMs: at })).toBeNull();
    expect(matchTotp(RFC_SECRET, code(step + 2), { atMs: at })).toBeNull();
    // Used already: the same or an earlier step is refused.
    expect(matchTotp(RFC_SECRET, code(step), { atMs: at, afterStep: step })).toBeNull();
    expect(matchTotp(RFC_SECRET, code(step + 1), { atMs: at, afterStep: step })).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, "12345", { atMs: at })).toBeNull();
    expect(matchTotp(RFC_SECRET, "abcdef", { atMs: at })).toBeNull();
  });

  it("builds the otpauth address Google Authenticator reads", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "iurii@casaprumo.example");
    expect(uri).toBe(
      "otpauth://totp/Casa%20Prumo:iurii%40casaprumo.example?secret=JBSWY3DPEHPK3PXP&issuer=Casa%20Prumo&algorithm=SHA1&digits=6&period=30",
    );
    expect(groupSecret("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
  });
});

describe("backup codes (B-09)", () => {
  it("are ten distinct codes without look-alike characters", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[2-9a-hjkmnp-z]{5}-[2-9a-hjkmnp-z]{5}$/);
  });

  it("are typed in any case, with or without the dash", () => {
    expect(normalizeBackupCode(" AbCdE-fGhJk ")).toBe("abcdefghjk");
    expect(normalizeBackupCode("abcdefghjk")).toBe("abcdefghjk");
    expect(normalizeBackupCode("abcde-fghj")).toBeNull();
    expect(normalizeBackupCode("abcde-fgh1k")).toBeNull();
    expect(normalizeBackupCode("123456")).toBeNull();
  });

  it("are stored as a keyed hash", () => {
    const key = Buffer.alloc(32, 7);
    const hash = backupCodeHash("abcdefghjk", key);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(backupCodeHash("abcdefghjk", Buffer.alloc(32, 8))).not.toBe(hash);
  });
});
