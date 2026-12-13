import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { roles } from "@/lib/permissions";
import { integrationStatus, integrations, integrationsFor } from "./integrations";

const envExample = readFileSync(join(process.cwd(), ".env.example"), "utf8");
const declared = new Set(
  envExample
    .split("\n")
    .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
    .filter((name): name is string => Boolean(name)),
);

describe("integrations (Settings → Интеграции)", () => {
  it("lists the nine adapters of the spec in order", () => {
    expect(integrations.map((i) => i.id)).toEqual([
      "inter",
      "meta",
      "googleAds",
      "ga4",
      "googleBusiness",
      "manychat",
      "tiktok",
      "youtube",
      "smtp",
    ]);
  });

  it("names only variables that .env.example declares, each once", () => {
    const names = integrations.flatMap((i) => i.envVars.map((e) => e.name));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(declared.has(name), name).toBe(true);
  });

  it("holds names only: no field anywhere can carry a value", () => {
    for (const row of integrations) {
      expect(Object.keys(row).sort(), row.id).toEqual(["envVars", "id", "task"]);
      for (const env of row.envVars) expect(Object.keys(env).sort(), env.name).toEqual(["name", "secret"]);
    }
  });

  it("marks passwords, tokens, secrets and key files as secret", () => {
    for (const env of integrations.flatMap((i) => i.envVars)) {
      if (/SECRET|TOKEN|PASSWORD|_PATH$/.test(env.name)) expect(env.secret, env.name).toBe(true);
    }
  });

  it("gives the rows to the owner only", () => {
    for (const role of roles) expect(integrationsFor(role).length > 0, role).toBe(role === "owner");
  });

  it("is on the mock until every variable is set", () => {
    const inter = integrations[0];
    expect(integrationStatus(inter, new Set())).toBe("mock");
    expect(integrationStatus(inter, new Set(["INTER_CLIENT_ID"]))).toBe("partial");
    expect(integrationStatus(inter, new Set(inter.envVars.map((e) => e.name)))).toBe("configured");
  });
});
