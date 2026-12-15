import { describe, expect, it } from "vitest";
import { AuthConfigError, authMode, realAuthEnv } from "./config";

const secret = "x".repeat(32);

describe("sign-in mode (B-08)", () => {
  it("is the demo until both the app's database login and the secret are set", () => {
    expect(authMode({})).toBe("demo");
    expect(authMode({ APP_DATABASE_URL: "postgresql://a@b/c" })).toBe("demo");
    expect(authMode({ BETTER_AUTH_SECRET: secret })).toBe("demo");
    expect(authMode({ APP_DATABASE_URL: "postgresql://a@b/c", BETTER_AUTH_SECRET: secret })).toBe("real");
  });

  it("stays the demo when CP_AUTH_MODE=demo asks for it", () => {
    expect(
      authMode({ APP_DATABASE_URL: "postgresql://a@b/c", BETTER_AUTH_SECRET: secret, CP_AUTH_MODE: "demo" }),
    ).toBe("demo");
  });

  it("refuses a short secret instead of falling back to the demo", () => {
    expect(() =>
      realAuthEnv({ APP_DATABASE_URL: "postgresql://a@b/c", BETTER_AUTH_SECRET: "short" }),
    ).toThrow(AuthConfigError);
  });

  it("takes the panel's address from APP_BASE_URL, without a trailing slash", () => {
    const env = realAuthEnv({
      APP_DATABASE_URL: "postgresql://a@b/c",
      BETTER_AUTH_SECRET: secret,
      APP_BASE_URL: "https://panel.casaprumo.example/",
    });
    expect(env?.baseUrl).toBe("https://panel.casaprumo.example");
  });
});
