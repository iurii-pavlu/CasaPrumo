import { describe, expect, it } from "vitest";
import { integrations } from "@/features/settings/integrations";
import { createPixProvider, INTER_CONNECTION_VARS, readPixConfig } from "./config";
import { PixError } from "./errors";
import { InterPixAdapter } from "./inter-adapter";
import { InterMockAdapter } from "./mock-adapter";

const SECRET = "webhook-secret-for-tests-0123456789abcdef";
const full = {
  INTER_CLIENT_ID: "id-value",
  INTER_CLIENT_SECRET: "secret-value-never-logged",
  INTER_CERT_PATH: "/etc/casaprumo/inter.crt",
  INTER_KEY_PATH: "/etc/casaprumo/inter.key",
  INTER_PIX_KEY: "2b7c4f0e-9a1d-4c3b-8e2f-6d5a4b3c2d1e",
  INTER_WEBHOOK_SECRET: SECRET,
};

function errorOf(run: () => unknown): PixError {
  try {
    run();
  } catch (error) {
    if (error instanceof PixError) return error;
    throw error;
  }
  throw new Error("expected a PixError");
}

describe("Pix provider selection", () => {
  it("runs the mock while every INTER_* connection variable is empty", () => {
    expect(readPixConfig({})).toEqual({ mode: "mock", webhookSecret: "" });
    expect(readPixConfig({ INTER_CLIENT_ID: "  ", INTER_WEBHOOK_SECRET: SECRET })).toEqual({
      mode: "mock",
      webhookSecret: SECRET,
    });
    expect(createPixProvider({})).toBeInstanceOf(InterMockAdapter);
  });

  it("runs the real adapter when all are set", () => {
    const transport = async () => ({ status: 500, body: "" });
    const provider = createPixProvider({ ...full, INTER_ACCOUNT_NUMBER: "123" }, { transport });
    expect(provider).toBeInstanceOf(InterPixAdapter);
    expect(provider.name).toBe("inter");
    expect(readPixConfig({ ...full, INTER_API_BASE_URL: "https://x.test" })).toMatchObject({
      mode: "inter",
      baseUrl: "https://x.test",
    });
  });

  it.each(INTER_CONNECTION_VARS)("stops when only %s is missing, naming it", (name) => {
    const error = errorOf(() => readPixConfig({ ...full, [name]: "" }));
    expect(error.code).toBe("CONFIG_INVALID");
    expect(error.details).toEqual({ missing: [name] });
  });

  it("never falls back to the mock on a half configuration", () => {
    expect(errorOf(() => createPixProvider({ INTER_CLIENT_ID: "id" })).code).toBe("CONFIG_INVALID");
  });

  it("needs the webhook secret with the real adapter", () => {
    expect(errorOf(() => readPixConfig({ ...full, INTER_WEBHOOK_SECRET: "" })).code).toBe("CONFIG_INVALID");
  });

  it("refuses a short webhook secret in both modes", () => {
    expect(errorOf(() => readPixConfig({ INTER_WEBHOOK_SECRET: "short" })).code).toBe("CONFIG_INVALID");
    expect(errorOf(() => readPixConfig({ ...full, INTER_WEBHOOK_SECRET: "short" })).code).toBe(
      "CONFIG_INVALID",
    );
  });

  it("refuses a secret that cannot be a URL path segment", () => {
    expect(errorOf(() => readPixConfig({ INTER_WEBHOOK_SECRET: "a".repeat(32) + "/../x" })).code).toBe(
      "CONFIG_INVALID",
    );
  });

  it("refuses optional INTER_* values without the connection variables", () => {
    expect(errorOf(() => readPixConfig({ INTER_API_BASE_URL: "https://x.test" })).code).toBe(
      "CONFIG_INVALID",
    );
    expect(errorOf(() => readPixConfig({ INTER_ACCOUNT_NUMBER: "123" })).code).toBe("CONFIG_INVALID");
  });

  it("never puts a secret's value in an error", () => {
    const error = errorOf(() =>
      readPixConfig({ ...full, INTER_PIX_KEY: "", INTER_WEBHOOK_SECRET: "short-secret" }),
    );
    const text = JSON.stringify({ message: error.message, details: error.details });
    for (const v of [full.INTER_CLIENT_SECRET, "short-secret", full.INTER_CLIENT_ID])
      expect(text).not.toContain(v);
  });

  it("reads the certificate files when building the real adapter", () => {
    expect(errorOf(() => createPixProvider(full)).code).toBe("CONFIG_INVALID");
  });
});

describe("Settings → Интеграции", () => {
  it("shows exactly the variables the real adapter needs", () => {
    const row = integrations.find((i) => i.id === "inter");
    expect(row?.envVars.map((e) => e.name)).toEqual([...INTER_CONNECTION_VARS, "INTER_WEBHOOK_SECRET"]);
  });
});
