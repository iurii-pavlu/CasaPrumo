import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  maskedSecret,
  openBytes,
  readMasterKey,
  sealBytes,
  SecretError,
  secretLast4,
} from ".";

const key = randomBytes(32);
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof SecretError ? error.code : "other";
  }
  return null;
};

describe("secrets", () => {
  it("round-trips and never stores the plain value", () => {
    const stored = encryptSecret("123456:secret-token-value", "telegram_bot.token", key);
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain("secret-token-value");
    expect(decryptSecret(stored, "telegram_bot.token", key)).toBe("123456:secret-token-value");
  });

  it("uses a new IV every time", () => {
    expect(encryptSecret("x", "p", key)).not.toBe(encryptSecret("x", "p", key));
  });

  it("refuses another purpose, another key and a changed value", () => {
    const stored = encryptSecret("value", "telegram_bot.token", key);
    expect(codeOf(() => decryptSecret(stored, "ai_connections.api_key", key))).toBe("SECRET_UNREADABLE");
    expect(codeOf(() => decryptSecret(stored, "telegram_bot.token", randomBytes(32)))).toBe(
      "SECRET_UNREADABLE",
    );
    const flipped = stored.slice(0, -2) + (stored.at(-2) === "A" ? "B" : "A") + stored.at(-1);
    expect(codeOf(() => decryptSecret(flipped, "telegram_bot.token", key))).toBe("SECRET_UNREADABLE");
    expect(codeOf(() => decryptSecret("plain", "telegram_bot.token", key))).toBe("SECRET_UNREADABLE");
  });

  it("seals a file for one place only", () => {
    const file = Uint8Array.from({ length: 5_000 }, (_, i) => i % 251);
    const sealed = sealBytes(file, "client_archive:a", key);
    expect(sealed.length).toBe(file.length + 28);
    expect(sealed.includes(Buffer.from(file.subarray(0, 16)))).toBe(false);
    expect(Uint8Array.from(openBytes(sealed, "client_archive:a", key))).toEqual(file);
    expect(codeOf(() => openBytes(sealed, "client_archive:b", key))).toBe("SECRET_UNREADABLE");
    expect(codeOf(() => openBytes(sealed.subarray(0, -1), "client_archive:a", key))).toBe(
      "SECRET_UNREADABLE",
    );
    expect(codeOf(() => openBytes(new Uint8Array(3), "client_archive:a", key))).toBe("SECRET_UNREADABLE");
  });

  it("reads the master key as hex or base64 and refuses anything else", () => {
    const hex = key.toString("hex");
    expect(readMasterKey({ SECRETS_MASTER_KEY: hex }).equals(key)).toBe(true);
    expect(readMasterKey({ SECRETS_MASTER_KEY: key.toString("base64") }).equals(key)).toBe(true);
    expect(readMasterKey({ SECRETS_MASTER_KEY: key.toString("base64url") }).equals(key)).toBe(true);
    expect(codeOf(() => readMasterKey({}))).toBe("MASTER_KEY_MISSING");
    expect(codeOf(() => readMasterKey({ SECRETS_MASTER_KEY: "short" }))).toBe("MASTER_KEY_INVALID");
    expect(codeOf(() => readMasterKey({ SECRETS_MASTER_KEY: hex.slice(2) }))).toBe("MASTER_KEY_INVALID");
  });

  it("shows only the last four characters", () => {
    expect(secretLast4("123456:ABCDEFwxyz")).toBe("wxyz");
    expect(maskedSecret("wxyz")).toBe("••••wxyz");
    expect(maskedSecret(null)).toBeNull();
  });

  it("errors never contain the key", () => {
    try {
      readMasterKey({ SECRETS_MASTER_KEY: "not-a-valid-key-value" });
    } catch (error) {
      expect((error as Error).message).not.toContain("not-a-valid-key-value");
    }
  });
});
