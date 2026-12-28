import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { API_KEY_PURPOSE } from "@/server/ai-engines/connections";
import { recorded } from "@/server/ai-engines/fixtures";
import type { AiTransport } from "@/server/ai-engines/transport";
import { reserveSpend } from "@/server/ai-gateway/budget";
import { ANSWER, chatAnswer, chatToolCall, messagesAnswer } from "@/server/ai-gateway/fixtures";
import {
  AiGatewayError,
  askChat,
  testChatConnection,
  type GatewayOptions,
} from "@/server/ai-gateway/gateway";
import type { ChatRequest } from "@/server/ai-gateway/types";
import { systemContext, type AuditContext, type DbExecutor } from "@/server/audit";
import { runSqlReadonly } from "@/server/reporting/run-sql";
import { encryptSecret, secretLast4 } from "@/server/secrets";
import { asOwner, inWorld } from "../installer/world";

// H-02 on a real PostgreSQL, as the app role with row-level security: the route and its fallback, the
// daily cap, what is counted and what the journal keeps. Every answer is recorded; nothing is paid.

const NOON = new Date("2026-12-28T15:00:00Z");
const KEY = "example-key-not-real-abcd";
const QUESTION = "Сколько заказов оплачено у Марии?";
const masterKey = randomBytes(32);
const env = { SECRETS_MASTER_KEY: masterKey.toString("hex"), APP_BASE_URL: "https://painel.example" };
const chat: ChatRequest = {
  system: "Отвечай коротко.",
  messages: [{ role: "user", text: QUESTION }],
  tools: [],
  maxOutputTokens: 1000,
};
/** 600 fresh, 400 cached and 200 written tokens at the prices below. */
const COST = 1200 + 80 + 2000;

const rows = <T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);

const personOf = async (tx: DbExecutor, role: Role): Promise<string> => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  const [added] = await rows<{ id: string }>(
    tx,
    sql`insert into users (name, email, role, status) values (${`Teste ${role}`}, ${`${role}@test.example`}, ${role}, 'active') returning id`,
  );
  return added!.id;
};
/** An agent's query in a savepoint, rolled back after: it makes its transaction read-only. */
const ROLLBACK = new Error("rolled back on purpose");
const inside = (tx: DbExecutor) => ({
  async transaction<T>(fn: (sp: DbExecutor) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await tx.transaction(async (sp) => {
        out = await fn(sp);
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) throw error;
    }
    return out as T;
  },
});
const person = (actorId: string): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole: "owner",
  channel: "web",
});

interface Patch {
  name?: string;
  type?: string;
  provider?: string | null;
  cap?: number;
  enabled?: boolean;
  keyEnc?: string;
}
const connect = async (tx: DbExecutor, patch: Patch = {}) => {
  const { type = "openai_chat", cap = 100, enabled = true } = patch;
  const provider =
    patch.provider === undefined ? (type === "openai_chat" ? "moonshot" : null) : patch.provider;
  const enc = patch.keyEnc ?? encryptSecret(KEY, API_KEY_PURPOSE, masterKey);
  const [row] = await rows<{ id: string }>(
    tx,
    sql`insert into ai_connections (name, type, provider, model, key_enc, key_last4, input_cents_per_mtok, cached_input_cents_per_mtok, output_cents_per_mtok, search_cents_per_k, daily_cap_usd_cents, enabled)
        values (${patch.name ?? "Kimi"}, ${type}, ${provider}, 'example-model', ${enc}, ${secretLast4(KEY)}, 200, 20, 1000, 0, ${cap}, ${enabled}) returning id`,
  );
  return row!.id;
};
const route = (tx: DbExecutor, connection: string, fallback: string | null = null) =>
  rows(
    tx,
    sql`insert into ai_routes (use_case, connection_id, fallback_connection_id) values ('ownerChat', ${connection}, ${fallback})`,
  );

const usage = (tx: DbExecutor) =>
  rows<{
    user_id: string | null;
    date: string;
    questions: number;
    calls: number;
    tokens: number;
    cost: number;
  }>(
    tx,
    sql`select user_id, date::text as date, questions, calls, (tokens_in + tokens_out)::int as tokens, cost_usd_micros::int as cost
        from ai_usage_daily order by id`,
  );
const journal = (tx: DbExecutor) =>
  rows<{ summary_ru: string; result: string; error_code: string | null; diff: unknown }>(
    tx,
    sql`select summary_ru, result, error_code, diff from audit_events where action = 'ai_answer' order by seq`,
  );
const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof AiGatewayError) return { code: error.code, tried: error.tried };
    throw error;
  }
  return null;
};
const options = (transport: AiTransport, patch: GatewayOptions = {}): GatewayOptions => ({
  transport,
  env,
  now: () => NOON,
  ...patch,
});
/** The PostgreSQL error code of a statement in a scope, in a savepoint; null when it passes. */
const denied = async (
  tx: DbExecutor,
  scope: Parameters<typeof setRowScope>[1],
  query: ReturnType<typeof sql>,
) => {
  try {
    await tx.transaction(async (inner) => {
      await setRowScope(inner, scope);
      await inner.execute(query);
    });
    return null;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
  }
};

describe("the gateway to the chat models (H-02)", () => {
  it("asks the model of the route and counts the question, the tokens and the real price", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await route(tx, await connect(tx));
      const transport = recorded(() => chatAnswer());
      const reply = await askChat(tx, person(owner), "ownerChat", chat, options(transport));
      expect(reply.text).toBe(ANSWER);
      expect(transport.asked[0]!.headers.Authorization).toBe(`Bearer ${KEY}`);
      expect(await usage(tx)).toEqual([
        { user_id: owner, date: "2026-12-28", questions: 1, calls: 1, tokens: 1200, cost: COST },
      ]);

      // The results of a tool go on with the same question; the server's own work is nobody's.
      const more = {
        ...chat,
        messages: [
          ...chat.messages,
          reply.turn,
          { role: "tools" as const, results: [{ callId: "x", text: "7" }] },
        ],
      };
      await askChat(tx, person(owner), "ownerChat", more, options(transport));
      await askChat(tx, systemContext("job"), "ownerChat", chat, options(transport));
      expect(await usage(tx)).toEqual([
        { user_id: owner, date: "2026-12-28", questions: 1, calls: 2, tokens: 2400, cost: 2 * COST },
        { user_id: null, date: "2026-12-28", questions: 1, calls: 1, tokens: 1200, cost: COST },
      ]);
    });
  });

  it("the journal has one entry per call, without the question, the answer or the key", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await route(tx, await connect(tx));
      let n = 0;
      const transport = recorded(() =>
        (n += 1) === 1
          ? chatAnswer()
          : { status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) },
      );
      await askChat(tx, person(owner), "ownerChat", chat, options(transport));
      expect(await failure(askChat(tx, person(owner), "ownerChat", chat, options(transport)))).toEqual({
        code: "ACCESS_DENIED",
        tried: [{ connection: "Kimi", failure: "ACCESS_DENIED" }],
      });
      const entries = await journal(tx);
      expect(entries.map((e) => [e.result, e.error_code])).toEqual([
        ["ok", null],
        ["error", "ACCESS_DENIED"],
      ]);
      expect(entries[0]!.summary_ru).toBe("Ответ ИИ (Kimi): токенов 1200, расход US$ 0,0033");
      const kept = JSON.stringify([entries, await rows(tx, sql`select * from ai_usage_daily`)]);
      for (const secret of [KEY, QUESTION, "Марии", ANSWER, "bad key"])
        expect(kept.includes(secret), secret).toBe(false);
      // The refused call cost nothing.
      expect((await usage(tx))[0]).toMatchObject({ calls: 2, cost: COST });
    });
  });

  it("never sends a call that could pass the day's cap, and asks the fallback instead", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      // One cent is 10 000 micros; 1000 tokens of answer alone may cost that much.
      const small = await connect(tx, { cap: 1 });
      const second = await connect(tx, { name: "Claude", type: "anthropic_messages" });
      await route(tx, small);
      const none = recorded(() => chatAnswer());
      expect(await failure(askChat(tx, person(owner), "ownerChat", chat, options(none)))).toMatchObject({
        code: "CAP_REACHED",
      });
      expect(none.asked).toHaveLength(0);
      expect(await usage(tx)).toEqual([]);

      await rows(tx, sql`update ai_routes set fallback_connection_id = ${second}`);
      const transport = recorded(() => messagesAnswer());
      const reply = await askChat(tx, person(owner), "ownerChat", chat, options(transport));
      expect(reply.text).toBe(ANSWER);
      expect(transport.asked.map((a) => new URL(a.url).hostname)).toEqual(["api.anthropic.com"]);
    });
  });

  it("the cap is one for everybody, holds what is still being asked, and opens again the next day", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const installer = await personOf(tx, "installer");
      const connectionId = await connect(tx, { cap: 1 });
      const reserve = (userId: string, amount: number, at = NOON) =>
        reserveSpend(tx, { connectionId, model: "example-model", userId, amount }, at);
      expect(await reserve(owner, 6_000)).not.toBeNull();
      expect(await reserve(installer, 4_001)).toBeNull();
      expect(await reserve(installer, 4_000)).not.toBeNull();
      expect(await reserve(owner, 1)).toBeNull();
      // 23:59 in São Paulo is still the same day; a minute later is the next one.
      expect(await reserve(owner, 1, new Date("2026-12-29T02:59:00Z"))).toBeNull();
      expect(await reserve(owner, 10_000, new Date("2026-12-29T03:00:00Z"))).not.toBeNull();
    });
  });

  it("the fallback steps in when the main model fails, but not when it declines", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await route(tx, await connect(tx), await connect(tx, { name: "Claude", type: "anthropic_messages" }));
      const down = recorded(({ url }) =>
        url.includes("moonshot") ? { status: 503, body: "" } : messagesAnswer(),
      );
      expect((await askChat(tx, person(owner), "ownerChat", chat, options(down))).text).toBe(ANSWER);
      expect(down.asked).toHaveLength(2);

      const declines = recorded(() =>
        chatAnswer({ choices: [{ finish_reason: "content_filter", message: { content: "" } }] }),
      );
      expect(await failure(askChat(tx, person(owner), "ownerChat", chat, options(declines)))).toEqual({
        code: "DECLINED",
        tried: [{ connection: "Kimi", failure: "DECLINED" }],
      });
      expect(declines.asked).toHaveLength(1);
    });
  });

  it("a call nobody can price keeps its highest price in the day's sum", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      await route(tx, await connect(tx));
      const transport = recorded(() => chatAnswer({ usage: null }));
      expect(await failure(askChat(tx, person(owner), "ownerChat", chat, options(transport)))).toMatchObject({
        code: "RESPONSE_INVALID",
      });
      const [day] = await usage(tx);
      expect(day!.cost).toBeGreaterThan(10_000);
      expect((await journal(tx))[0]!.summary_ru).toBe("ИИ не ответил (Kimi), расход неизвестен");
    });
  });

  it("without a model the server says so; the stand-in answers on a PC only", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const transport = recorded(() => chatAnswer());
      const ask = (patch: GatewayOptions = {}) =>
        askChat(tx, person(owner), "ownerChat", chat, options(transport, patch));
      expect(await failure(ask())).toEqual({ code: "NOT_CONNECTED", tried: [] });
      const off = await connect(tx, { enabled: false });
      await route(tx, off);
      expect(await failure(ask())).toEqual({ code: "NOT_CONNECTED", tried: [] });
      const local = { ...env, APP_BASE_URL: "http://localhost:3000" };
      expect((await ask({ env: local })).text).toContain("[ТЕСТ]");
      // A connected model whose key cannot be read is an error, on a PC too.
      await rows(
        tx,
        sql`update ai_connections set enabled = true, key_enc = ${encryptSecret(KEY, "another.purpose", masterKey)}`,
      );
      expect(await failure(ask({ env: local }))).toMatchObject({ code: "KEY_UNREADABLE" });
      expect(transport.asked).toHaveLength(0);
      expect(await usage(tx)).toEqual([]);
    });
  });

  it("the test of a connection works before it is switched on, is paid for and keeps its result", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const id = await connect(tx, { enabled: false });
      const result = async () =>
        (
          await rows<{ latency: number; error: string | null; at: string }>(
            tx,
            sql`select last_test_latency_ms as latency, last_test_error as error, last_test_at::text as at from ai_connections where id = ${id}`,
          )
        )[0]!;
      // A thinking model does not finish in 16 tokens; it has answered all the same.
      const cut = recorded(() =>
        chatAnswer({ choices: [{ finish_reason: "length", message: { content: "" } }] }),
      );
      expect(await testChatConnection(tx, person(owner), id, options(cut))).toEqual({
        failure: null,
        latencyMs: 0,
      });
      expect(await result()).toMatchObject({ latency: 0, error: null });
      expect((await usage(tx))[0]).toMatchObject({ calls: 1, cost: COST });

      const refused = recorded(() => ({ status: 401, body: "{}" }));
      expect(await testChatConnection(tx, person(owner), id, options(refused))).toMatchObject({
        failure: "ACCESS_DENIED",
      });
      expect((await result()).error).toBe("ACCESS_DENIED");
      expect(await testChatConnection(tx, person(owner), owner, options(cut))).toBeNull();
    });
  });

  it("the owner reads the spending, nobody else does, and only the server writes it", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const accountant = await personOf(tx, "accountant");
      const id = await connect(tx);
      await route(tx, id);
      await askChat(tx, person(owner), "ownerChat", chat, options(recorded(() => chatAnswer())));
      const asOwnerScope = rowScopeOf({ role: "owner", personId: owner });
      const asAccountant = rowScopeOf({ role: "accountant", personId: accountant });
      const seen = (scope: typeof asOwnerScope, table: string) =>
        withRowScope(
          tx,
          scope,
          async (i) => (await i.execute(sql.raw(`select 1 from ${table}`))).rows.length,
        );
      for (const table of ["ai_routes", "ai_usage_daily"]) {
        expect(await seen(asOwnerScope, table), table).toBe(1);
        expect(await seen(asAccountant, table), table).toBe(0);
      }
      const add = sql`insert into ai_usage_daily (date, connection_id, model) values ('2026-12-01', ${id}, 'm')`;
      expect(await denied(tx, asOwnerScope, add)).toBe("42501");
      expect(await denied(tx, systemScope, add)).toBeNull();
      expect(await denied(tx, systemScope, sql`delete from ai_usage_daily`)).toBe("42501");
      expect(
        await denied(
          tx,
          asAccountant,
          sql`insert into ai_routes (use_case, connection_id) values ('worker', ${id})`,
        ),
      ).toBe("42501");

      const [day] = (
        await runSqlReadonly(
          inside(tx),
          owner,
          "select person is not null as named, connection, questions, cost_usd_micros from reporting.v_ai_usage",
        )
      ).rows;
      expect(day).toMatchObject({ named: true, connection: "Kimi", questions: 1 });
      expect(Number(day!.cost_usd_micros)).toBe(COST);
      await expect(
        runSqlReadonly(inside(tx), accountant, "select 1 from reporting.v_ai_usage"),
      ).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    });
  });

  it("the database refuses a chat model without a cap, an unknown provider and a route to itself", async () => {
    await inWorld(async (tx) => {
      const id = await connect(tx);
      const set = (patch: ReturnType<typeof sql>) =>
        denied(tx, systemScope, sql`update ai_connections set ${patch}`);
      expect(await set(sql`daily_cap_usd_cents = null`)).toBe("23514");
      expect(await set(sql`daily_cap_usd_cents = 0`)).toBe("23514");
      expect(await set(sql`provider = 'example'`)).toBe("23514");
      expect(await set(sql`provider = null`)).toBe("23514");
      expect(await set(sql`cached_input_cents_per_mtok = 201`)).toBe("23514");
      const to = (fallback: string) =>
        denied(
          tx,
          systemScope,
          sql`insert into ai_routes (use_case, connection_id, fallback_connection_id) values ('ownerChat', ${id}, ${fallback})`,
        );
      expect(await to(id)).toBe("23514");
    });
  });
});
