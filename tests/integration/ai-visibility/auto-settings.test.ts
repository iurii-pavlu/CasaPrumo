import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, systemScope, withRowScope } from "@/server/access/rows";
import { connectedAssistants } from "@/server/ai-engines/connections";
import { openAiAnswer, recorded } from "@/server/ai-engines/fixtures";
import {
  loadAutoCheckSettings,
  loadCapUsdCents,
  removeEngineKey,
  saveEngineKey,
  setCapUsdCents,
  setEngineEnabled,
} from "@/server/ai-visibility/auto-settings";
import { loadAiVisibility } from "@/server/ai-visibility/load";
import { withAudit, type DbExecutor } from "@/server/audit";
import { asOwner, inWorld } from "../installer/world";

// C-25b on a real PostgreSQL, as the app role with row-level security: the owner's keys and budget
// of the weekly check. A key goes in and never comes out, only the owner touches it, and an
// assistant without one stays off.

const KEY = "example-key-not-real-abcd";
const masterKey = randomBytes(32);
const env = { SECRETS_MASTER_KEY: masterKey.toString("hex") };
const NOW = new Date("2026-12-29T12:00:00Z");

type Work = Parameters<typeof withAudit<void>>[2];

const inSettings = (
  fn: (tx: DbExecutor, owner: string, act: (work: Work, actor?: string) => Promise<void>) => Promise<void>,
) =>
  inWorld(async (tx) => {
    const [{ id: owner }] = (
      await asOwner(tx, () =>
        tx.execute<{ id: string }>(
          sql`select id from users where role = 'owner' and status = 'active' limit 1`,
        ),
      )
    ).rows;
    await fn(tx, owner, (work, actor = owner) =>
      withAudit(
        tx,
        {
          actorType: "user",
          actorId: actor,
          actorRole: actor === owner ? "owner" : "manager",
          channel: "web",
        },
        work,
      ),
    );
  });

const journal = async (tx: DbExecutor) =>
  (
    await asOwner(tx, () =>
      tx.execute<{ action: string; summary_ru: string; diff: unknown }>(
        sql`select action, summary_ru, diff from audit_events
            where entity_type = 'ai_connection' or entity_id = 'marketing.ai_check_cap_usd_cents' order by seq`,
      ),
    )
  ).rows;

const managerOf = async (tx: DbExecutor) =>
  (
    await asOwner(tx, () =>
      tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
      ),
    )
  ).rows[0]!.id;

describe("the settings of the weekly check (C-25b)", () => {
  it("keeps a key encrypted, shows its last characters only and turns nothing on by itself", async () => {
    await inSettings(async (tx, owner, act) => {
      const read = () =>
        withRowScope(tx, rowScopeOf({ role: "owner", personId: owner }), (i) =>
          loadAutoCheckSettings(i, NOW),
        );
      const before = await read();
      expect(before).toMatchObject({ capUsdCents: 300, lastWeek: null });
      expect(before.engines.map((e) => [e.engine, e.keyLast4, e.enabled])).toEqual([
        ["chatgpt", null, false],
        ["perplexity", null, false],
        ["claude", null, false],
      ]);

      await act((i, audit) => saveEngineKey(i, audit, owner, "chatgpt", KEY, masterKey));
      const saved = await read();
      expect(saved.engines[0]).toMatchObject({ keyLast4: "abcd", enabled: false });
      expect(JSON.stringify(saved)).not.toMatch(/example-key|v1:/);
      const transport = recorded(() => openAiAnswer());
      const connected = () => withRowScope(tx, systemScope, (i) => connectedAssistants(i, transport, env));
      expect(await connected()).toEqual([]);

      await act((i, audit) => setEngineEnabled(i, audit, owner, "chatgpt", true));
      const [assistant] = await connected();
      await assistant!.ask({ text: "Quem instala cortineiro?", city: null });
      expect(transport.asked[0]!.headers.Authorization).toBe(`Bearer ${KEY}`);

      // A new key keeps it on; without a key it is off.
      await act((i, audit) => saveEngineKey(i, audit, owner, "chatgpt", `${KEY}-wxyz`, masterKey));
      expect((await read()).engines[0]).toMatchObject({ keyLast4: "wxyz", enabled: true });
      await act((i, audit) => removeEngineKey(i, audit, owner, "chatgpt"));
      expect((await read()).engines[0]).toMatchObject({ keyLast4: null, enabled: false });
      expect(await connected()).toEqual([]);

      const entries = await journal(tx);
      expect(entries.map((e) => e.action)).toEqual(["create", "update", "update", "delete"]);
      expect(entries[0]!.summary_ru).toBe("Сохранён ключ ChatGPT для автопроверки (••••abcd)");
      expect(JSON.stringify(entries)).not.toMatch(/example-key|v1:/);
    });
  });

  it("refuses a key that cannot be this assistant's, and switching on without one", async () => {
    await inSettings(async (tx, owner, act) => {
      for (const key of ["", "short", `${KEY} x`, "sk-ant-example-not-real"])
        await expect(
          act((i, audit) => saveEngineKey(i, audit, owner, "chatgpt", key, masterKey)),
        ).rejects.toMatchObject({ code: "INVALID" });
      await expect(
        act((i, audit) => saveEngineKey(i, audit, owner, "gemini" as "claude", KEY, masterKey)),
      ).rejects.toMatchObject({ code: "INVALID" });
      await expect(
        act((i, audit) => setEngineEnabled(i, audit, owner, "claude", true)),
      ).rejects.toMatchObject({ code: "INVALID" });
      await expect(act((i, audit) => removeEngineKey(i, audit, owner, "claude"))).rejects.toMatchObject({
        code: "UNCHANGED",
      });
      expect(await journal(tx)).toEqual([]);
    });
  });

  it("sets the week's budget as a new version, and lets the owner replace one that cannot be read", async () => {
    await inSettings(async (tx, owner, act) => {
      const cap = () => withRowScope(tx, systemScope, (i) => loadCapUsdCents(i, NOW));
      await act((i, audit) => setCapUsdCents(i, audit, owner, 250, NOW));
      expect(await cap()).toBe(250);
      await expect(act((i, audit) => setCapUsdCents(i, audit, owner, 250, NOW))).rejects.toMatchObject({
        code: "UNCHANGED",
      });
      for (const wrong of [0, -1, 10_001, 2.5])
        await expect(act((i, audit) => setCapUsdCents(i, audit, owner, wrong, NOW))).rejects.toMatchObject({
          code: "INVALID",
        });

      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from) values ('marketing.ai_check_cap_usd_cents', '"?"'::jsonb, 9, ${NOW.toISOString()})`,
        ),
      );
      await expect(cap()).rejects.toThrow("not valid");
      const read = await withRowScope(tx, rowScopeOf({ role: "owner", personId: owner }), (i) =>
        loadAutoCheckSettings(i, NOW),
      );
      expect(read.capUsdCents).toBeNull();
      await act((i, audit) => setCapUsdCents(i, audit, owner, 300, NOW));
      expect(await cap()).toBe(300);
      expect((await journal(tx)).map((e) => e.summary_ru)).toEqual([
        "Лимит автопроверки ИИ-ассистентов на неделю: US$ 3,00 → US$ 2,50",
        "Лимит автопроверки ИИ-ассистентов на неделю: не читался → US$ 3,00",
      ]);
    });
  });

  it("is the owner's: a manager changes nothing and is not told which assistants are on", async () => {
    await inSettings(async (tx, owner, act) => {
      await act((i, audit) => saveEngineKey(i, audit, owner, "claude", KEY, masterKey));
      await act((i, audit) => setEngineEnabled(i, audit, owner, "claude", true));
      const manager = await managerOf(tx);
      const works: Work[] = [
        (i, audit) => saveEngineKey(i, audit, manager, "claude", KEY, masterKey),
        (i, audit) => removeEngineKey(i, audit, manager, "claude"),
        (i, audit) => setEngineEnabled(i, audit, manager, "claude", false),
        (i, audit) => setCapUsdCents(i, audit, manager, 100, NOW),
      ];
      for (const work of works) await expect(act(work, manager)).rejects.toMatchObject({ code: "FORBIDDEN" });

      const on = async (role: "owner" | "manager", personId: string) =>
        (await withRowScope(tx, rowScopeOf({ role, personId }), (i) => loadAiVisibility(i, NOW))).auto.on;
      expect(await on("owner", owner)).toEqual(["claude"]);
      expect(await on("manager", manager)).toEqual([]);
    });
  });
});
