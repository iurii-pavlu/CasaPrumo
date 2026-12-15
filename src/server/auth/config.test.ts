import { describe, expect, it } from "vitest";
import { AuthConfigError, authMode, realAuthEnv } from "./config";

const secret = "x".repeat(32);
const key = "ab".repeat(32);

describe("sign-in mode (B-08)", () => {
  it("is the demo with neither the app's database login nor the secret, real with both", () => {
    expect(authMode({})).toBe("demo");
    expect(
      authMode({
        APP_DATABASE_URL: "postgresql://a@b/c",
        BETTER_AUTH_SECRET: secret,
        SECRETS_MASTER_KEY: key,
      }),
    ).toBe("real");
  });

  it("stays the demo when CP_AUTH_MODE=demo asks for it", () => {
    expect(
      authMode({
        APP_DATABASE_URL: "postgresql://a@b/c",
        BETTER_AUTH_SECRET: secret,
        SECRETS_MASTER_KEY: key,
        CP_AUTH_MODE: "demo",
      }),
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
      SECRETS_MASTER_KEY: key,
      APP_BASE_URL: "https://panel.casaprumo.example/",
    });
    expect(env?.baseUrl).toBe("https://panel.casaprumo.example");
  });

  it("needs SECRETS_MASTER_KEY for the authenticator secrets (B-09)", () => {
    const db = "postgresql://a@b/c";
    expect(() => realAuthEnv({ APP_DATABASE_URL: db, BETTER_AUTH_SECRET: secret })).toThrow(
      /SECRETS_MASTER_KEY is empty.*2FA/,
    );
    expect(() =>
      realAuthEnv({ APP_DATABASE_URL: db, BETTER_AUTH_SECRET: secret, SECRETS_MASTER_KEY: "short" }),
    ).toThrow(AuthConfigError);
    expect(
      realAuthEnv({ APP_DATABASE_URL: db, BETTER_AUTH_SECRET: secret, SECRETS_MASTER_KEY: key })?.masterKey,
    ).toHaveLength(32);
  });

  it("never falls back to the demo by mistake", () => {
    const db = "postgresql://a@b/c";
    expect(() => realAuthEnv({ APP_DATABASE_URL: db })).toThrow(/BETTER_AUTH_SECRET is empty/);
    expect(() => realAuthEnv({ CP_AUTH_MODE: "real" })).toThrow(AuthConfigError);
    expect(() =>
      realAuthEnv({
        CP_AUTH_MODE: "on",
        APP_DATABASE_URL: db,
        BETTER_AUTH_SECRET: secret,
        SECRETS_MASTER_KEY: key,
      }),
    ).toThrow(/CP_AUTH_MODE/);
  });

  it("on the server, wants APP_BASE_URL on https so the session cookie is Secure", () => {
    const base = {
      APP_DATABASE_URL: "postgresql://a@b/c",
      BETTER_AUTH_SECRET: secret,
      SECRETS_MASTER_KEY: key,
      NODE_ENV: "production",
    };
    expect(() => realAuthEnv(base)).toThrow(/APP_BASE_URL must be set/);
    expect(() => realAuthEnv({ ...base, APP_BASE_URL: "http://panel.casaprumo.example" })).toThrow(/https/);
    expect(realAuthEnv({ ...base, APP_BASE_URL: "https://panel.casaprumo.example" })?.baseUrl).toBe(
      "https://panel.casaprumo.example",
    );
    // `next start` on this PC (the real sign-in e2e run).
    expect(realAuthEnv({ ...base, APP_BASE_URL: "http://localhost:3101" })?.baseUrl).toBe(
      "http://localhost:3101",
    );
  });

  it("refuses the demo over real data and on a production build unless asked for (B-10)", () => {
    const db = "postgresql://a@b/c";
    expect(() => authMode({ CP_DATA_SOURCE: "db" })).toThrow(/CP_DATA_SOURCE=db/);
    expect(() =>
      authMode({
        CP_DATA_SOURCE: "db",
        CP_AUTH_MODE: "demo",
        APP_DATABASE_URL: db,
        BETTER_AUTH_SECRET: secret,
        SECRETS_MASTER_KEY: key,
      }),
    ).toThrow(/CP_DATA_SOURCE=db/);
    expect(
      authMode({
        CP_DATA_SOURCE: "db",
        APP_DATABASE_URL: db,
        BETTER_AUTH_SECRET: secret,
        SECRETS_MASTER_KEY: key,
      }),
    ).toBe("real");
    expect(() => authMode({ NODE_ENV: "production" })).toThrow(/production build/);
    expect(authMode({ NODE_ENV: "production", CP_AUTH_MODE: "demo" })).toBe("demo");
    expect(authMode({ NODE_ENV: "production", VERCEL: "1" })).toBe("demo");
    expect(authMode({ NODE_ENV: "development" })).toBe("demo");
  });
});
