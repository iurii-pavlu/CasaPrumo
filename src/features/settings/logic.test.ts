import { describe, expect, it } from "vitest";
import {
  aiConnections,
  aiRoutes,
  notificationRules,
  notificationTime,
  telegramBot,
  telegramRecipients,
} from "@/demo/settings";
import { roles } from "@/lib/permissions";
import {
  draftFrom,
  inQuietHours,
  isBotToken,
  isEndpointUrl,
  moneyInputValue,
  quietHoursDelay,
  recipientLink,
  recordTest,
  requestLink,
  saveBotToken,
  saveConnection,
  setRoute,
  testConnection,
  updateRule,
  validateConnection,
  type ConnectionDraft,
} from "./logic";

// Obviously fake values, built at run time so no key-shaped literal sits in the repo.
const fakeKey = ["fake", "test", "key", "0000", "9b1d"].join("-");
const fakeToken = `123456789:${"F".repeat(30)}_x9Zq`;
const now = "2026-12-07T17:42:00-03:00";
const claude = aiConnections.find((c) => c.id === "claude-reports")!;
const others = roles.filter((r) => r !== "owner");

describe("seed", () => {
  it("holds no secret, only last four characters", () => {
    for (const c of aiConnections) expect(c.keyLast4?.length ?? 4).toBe(4);
    expect(telegramBot.tokenLast4).toHaveLength(4);
    expect(JSON.stringify(aiConnections)).not.toMatch(/sk-|api[_-]?key/i);
  });

  it("routes every use case to a known connection", () => {
    const ids = new Set(aiConnections.map((c) => c.id));
    for (const r of aiRoutes) {
      expect(ids.has(r.connectionId)).toBe(true);
      if (r.fallbackId) expect(ids.has(r.fallbackId)).toBe(true);
    }
  });

  it("has the 14 notification events of the mockup", () => {
    expect(notificationRules).toHaveLength(14);
    expect(notificationRules.filter((r) => r.urgent).map((r) => r.event)).toEqual([
      "unmatchedPayment",
      "complaint",
      "backupFailed",
      "newDeviceLogin",
    ]);
  });
});

describe("AI connections", () => {
  const draft: ConnectionDraft = {
    name: "OpenRouter",
    type: "openai_chat",
    baseUrl: "https://openrouter.ai/api/v1/",
    model: "deepseek/deepseek-v4-flash",
    apiKey: fakeKey,
    dailyCap: "R$ 4",
  };

  it("accepts HTTPS and local HTTP endpoints only", () => {
    expect(isEndpointUrl("https://api.deepseek.com")).toBe(true);
    expect(isEndpointUrl("http://localhost:11434/v1")).toBe(true);
    expect(isEndpointUrl("http://api.deepseek.com")).toBe(false);
    expect(isEndpointUrl("https://user:pass@api.deepseek.com")).toBe(false);
    expect(isEndpointUrl("api.deepseek.com")).toBe(false);
  });

  it("validates the draft", () => {
    expect(validateConnection(draft, aiConnections, null)).toEqual({});
    const bad = validateConnection(
      { ...draft, name: "deepseek pro", baseUrl: "ftp://x", model: " ", apiKey: "", dailyCap: "zero" },
      aiConnections,
      null,
    );
    expect(bad).toEqual({
      name: "nameTaken",
      baseUrl: "urlInvalid",
      model: "modelRequired",
      apiKey: "keyRequired",
      dailyCap: "capInvalid",
    });
    expect(validateConnection({ ...draft, apiKey: "short" }, aiConnections, null).apiKey).toBe("keyTooShort");
    // Editing a saved connection keeps its key when the field is empty.
    expect(validateConnection(draftFrom(claude), aiConnections, claude.id)).toEqual({});
  });

  it("keeps only the last four characters of a new key", () => {
    const { connections, saved, changes } = saveConnection("owner", aiConnections, null, draft, "c-new");
    expect(saved).toMatchObject({
      id: "c-new",
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      keyLast4: "9b1d",
      dailyCapCents: 400,
      status: { kind: "untested" },
    });
    expect(connections).toHaveLength(4);
    const everything = JSON.stringify({ connections, saved, changes });
    expect(everything).not.toContain(fakeKey);
    expect(everything).not.toContain("fake-test");
    expect(changes.find((c) => c.field === "key")).toEqual({ field: "key", from: null, to: "••••9b1d" });
  });

  it("replaces a key by typing a new one and asks for a new test", () => {
    const { saved, changes } = saveConnection(
      "owner",
      aiConnections,
      claude.id,
      { ...draftFrom(claude), apiKey: fakeKey },
      "unused",
    );
    expect(saved.keyLast4).toBe("9b1d");
    expect(saved.status.kind).toBe("untested");
    expect(changes).toEqual([{ field: "key", from: "••••7c2e", to: "••••9b1d" }]);
  });

  it("keeps the key and the test result when only the cap changes", () => {
    const { saved, changes } = saveConnection(
      "owner",
      aiConnections,
      claude.id,
      { ...draftFrom(claude), dailyCap: "6,50" },
      "unused",
    );
    expect(saved.keyLast4).toBe("7c2e");
    expect(saved.dailyCapCents).toBe(650);
    expect(saved.status).toEqual(claude.status);
    expect(changes).toEqual([{ field: "dailyCap", from: "R$ 6,00", to: "R$ 6,50" }]);
  });

  it("refuses an invalid draft", () => {
    expect(() => saveConnection("owner", aiConnections, null, { ...draft, apiKey: "" }, "c-new")).toThrow();
  });

  it("tests without sending anything and reports what is missing", () => {
    expect(testConnection(draftFrom(claude), claude, now)).toEqual({
      kind: "ok",
      latencyMs: 880,
      testedAt: now,
    });
    expect(testConnection({ ...draft, apiKey: "" }, null, now)).toMatchObject({
      kind: "error",
      reason: "keyRequired",
    });
    expect(testConnection({ ...draft, baseUrl: "x" }, null, now)).toMatchObject({ reason: "urlInvalid" });
    expect(testConnection(draft, null, now)).toEqual({ kind: "ok", latencyMs: 520, testedAt: now });
    const tested = recordTest("owner", aiConnections, claude.id, {
      kind: "ok",
      latencyMs: 700,
      testedAt: now,
    });
    expect(tested.find((c) => c.id === claude.id)?.status).toEqual({
      kind: "ok",
      latencyMs: 700,
      testedAt: now,
    });
  });

  it("shows the cap as typed money", () => {
    expect(moneyInputValue(600)).toBe("R$ 6");
    expect(moneyInputValue(650)).toBe("R$ 6,50");
  });
});

describe("routing", () => {
  it("changes a use case and drops a fallback equal to the primary", () => {
    const next = setRoute("owner", aiRoutes, aiConnections, "ownerChat", "claude-reports", "claude-reports");
    expect(next.find((r) => r.useCase === "ownerChat")).toEqual({
      useCase: "ownerChat",
      connectionId: "claude-reports",
      fallbackId: null,
    });
    expect(() => setRoute("owner", aiRoutes, aiConnections, "worker", "nope", null)).toThrow();
  });
});

describe("Telegram", () => {
  it("recognises a @BotFather token and keeps only four characters", () => {
    expect(isBotToken(fakeToken)).toBe(true);
    expect(isBotToken("123:abc")).toBe(false);
    const bot = saveBotToken("owner", { ...telegramBot, status: "notConnected" }, fakeToken);
    expect(bot).toEqual({ ...telegramBot, tokenLast4: "x9Zq", status: "connected" });
    expect(JSON.stringify(bot)).not.toContain(fakeToken);
    expect(() => saveBotToken("owner", telegramBot, "not a token")).toThrow();
  });

  it("builds one-time links for people and the group", () => {
    const installer = telegramRecipients.find((r) => r.id === "tg-installer-1")!;
    expect(recipientLink(telegramBot, installer)).toBe("https://t.me/casaprumo_demo_bot?start=m1demo7f3a");
    const next = requestLink("owner", telegramRecipients, "tg-team", "teamdemo01");
    const team = next.find((r) => r.id === "tg-team")!;
    expect(team.status).toBe("linkSent");
    expect(recipientLink(telegramBot, team)).toBe("https://t.me/casaprumo_demo_bot?startgroup=teamdemo01");
    // A linked person stays linked.
    expect(requestLink("owner", telegramRecipients, "tg-owner", "x")[0]).toEqual(telegramRecipients[0]);
  });
});

describe("notification rules", () => {
  it("gives a time only to digests and keeps a valid one", () => {
    let rules = updateRule("owner", notificationRules, "newLead", { delivery: "daily" });
    expect(rules.find((r) => r.event === "newLead")).toMatchObject({ delivery: "daily", at: "09:00" });
    rules = updateRule("owner", rules, "newLead", { at: "07:00" });
    expect(rules.find((r) => r.event === "newLead")?.at).toBe("07:00");
    rules = updateRule("owner", rules, "newLead", { delivery: "weekly" });
    expect(rules.find((r) => r.event === "newLead")?.at).toBe("mon0730");
    rules = updateRule("owner", rules, "newLead", { at: "25:99" });
    expect(rules.find((r) => r.event === "newLead")?.at).toBe("mon0730");
    rules = updateRule("owner", rules, "newLead", { delivery: "instant", enabled: false });
    expect(rules.find((r) => r.event === "newLead")).toMatchObject({
      delivery: "instant",
      at: null,
      enabled: false,
    });
  });

  it("holds non-urgent messages until quiet hours end", () => {
    const quiet = { from: notificationTime.quietFrom, to: notificationTime.quietTo };
    expect(inQuietHours("22:30", quiet.from, quiet.to)).toBe(true);
    expect(inQuietHours("06:59", quiet.from, quiet.to)).toBe(true);
    expect(inQuietHours("07:00", quiet.from, quiet.to)).toBe(false);
    expect(inQuietHours("13:00", "12:00", "14:00")).toBe(true);
    expect(quietHoursDelay("06:30", false, quiet)).toBe("07:00");
    expect(quietHoursDelay("06:30", true, quiet)).toBeNull();
    expect(quietHoursDelay("09:00", false, quiet)).toBeNull();
  });
});

describe("only the owner changes settings", () => {
  const draft = { ...draftFrom(claude), dailyCap: "R$ 7" };
  it.each(others)("%s is refused by every write", (role) => {
    expect(() => saveConnection(role, aiConnections, claude.id, draft, "x")).toThrow(/cannot/);
    expect(() => recordTest(role, aiConnections, claude.id, { kind: "untested" })).toThrow(/cannot/);
    expect(() => setRoute(role, aiRoutes, aiConnections, "worker", "deepseek-pro", null)).toThrow(/cannot/);
    expect(() => saveBotToken(role, telegramBot, fakeToken)).toThrow(/cannot/);
    expect(() => requestLink(role, telegramRecipients, "tg-team", "x")).toThrow(/cannot/);
    expect(() => updateRule(role, notificationRules, "newLead", { enabled: false })).toThrow(/cannot/);
  });
});
