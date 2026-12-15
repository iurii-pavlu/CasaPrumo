import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("password hashing (B-08)", () => {
  it("stores argon2id with the OWASP parameters and checks it", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
    expect(await verifyPassword({ hash, password: "correct horse battery" })).toBe(true);
    expect(await verifyPassword({ hash, password: "correct horse batterY" })).toBe(false);
  });

  it("answers false, never throws, for anything that is not an argon2 hash", async () => {
    expect(await verifyPassword({ hash: "", password: "x" })).toBe(false);
    expect(await verifyPassword({ hash: "$2b$10$abc", password: "x" })).toBe(false);
    expect(await verifyPassword({ hash: "$argon2id$broken", password: "x" })).toBe(false);
  });
});
