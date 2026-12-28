import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiAnswer } from "@/lib/ai-visibility";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { ClaudeAssistant } from "@/server/ai-engines/claude";
import { API_KEY_PURPOSE, connectedAssistants } from "@/server/ai-engines/connections";
import { ANSWER, claudeAnswer, openAiAnswer, recorded } from "@/server/ai-engines/fixtures";
import { OpenAiAssistant } from "@/server/ai-engines/openai";
import { enginePresets } from "@/server/ai-engines/presets";
import type { AiAssistant } from "@/server/ai-engines/types";
import { recordCheck, removeCheck } from "@/server/ai-visibility/checks";
import { loadAiVisibility } from "@/server/ai-visibility/load";
import { addPrompt } from "@/server/ai-visibility/prompts";
import { runWeeklyCheck } from "@/server/ai-visibility/weekly-check";
import { withAudit, type DbExecutor } from "@/server/audit";
import { aiVisibilityCheckJob } from "@/server/jobs/ai-visibility";
import { encryptSecret, secretLast4 } from "@/server/secrets";
import { asOwner, inWorld } from "../installer/world";

// C-25 on a real PostgreSQL, as the app role with row-level security: the weekly check on recorded
// answers. It stays inside its budget, asks nothing twice, keeps the phone checks apart, tells the
// owner what is news, and its keys and week belong to the server.

const MONDAY = new Date("2026-12-28T09:00:00Z");
const weeksLater = (n: number) => new Date(MONDAY.getTime() + n * 7 * 86_400_000);
const NOBODY = "1. **Cortinas Exemplo A** – loja\n2. **Decor Exemplo C** – loja";
const KEY = "example-key-not-real-abcd";
const masterKey = randomBytes(32);
const env = { SECRETS_MASTER_KEY: masterKey.toString("hex") };

const rows = <T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    )
  )[0]!.id;

/** The demo world with `questions` about Blumenau. */
const inCheckWorld = (questions: number, fn: (tx: DbExecutor, owner: string) => Promise<void>) =>
  inWorld(async (tx) => {
    const owner = await ownerOf(tx);
    for (let i = 1; i <= questions; i += 1)
      await as(tx, owner, (inner, audit) =>
        addPrompt(inner, audit, owner, {
          text: `Quem instala cortineiro em Blumenau, opção ${i}?`,
          lang: "pt",
          citySlug: "blumenau",
          service: "Cortineiro",
          segment: "B2C",
        }),
      );
    await fn(tx, owner);
  });

const as = <T>(tx: DbExecutor, actorId: string, work: Parameters<typeof withAudit<T>>[2]) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, work);

const preset = (engine: string) => ({ ...enginePresets.find((p) => p.engine === engine)!, apiKey: KEY });
/** ChatGPT and Claude, answering what the test says. */
const pair = (
  chatgpt: Parameters<typeof recorded>[0] = () => openAiAnswer(),
  claude: Parameters<typeof recorded>[0] = () => claudeAnswer(),
) => {
  const transports = { chatgpt: recorded(chatgpt), claude: recorded(claude) };
  const assistants: AiAssistant[] = [
    new OpenAiAssistant(preset("chatgpt"), transports.chatgpt),
    new ClaudeAssistant(preset("claude"), transports.claude),
  ];
  const calls = () => transports.chatgpt.asked.length + transports.claude.asked.length;
  return { assistantsOf: () => Promise.resolve(assistants), calls };
};

const check = (tx: DbExecutor, assistants: Pick<ReturnType<typeof pair>, "assistantsOf">, at = MONDAY) =>
  runWeeklyCheck(tx, { now: () => at, assistantsOf: assistants.assistantsOf });

const weekRow = async (tx: DbExecutor, weekStart = "2026-12-28") =>
  (
    await rows<{
      status: string;
      stop_reason: string | null;
      cost: number;
      answers: number;
      alerted: string[];
    }>(
      tx,
      sql`select status, stop_reason, cost_usd_micros::int as cost, alerted,
            (select count(*)::int from ai_visibility_runs r where r.week_start = w.week_start) as answers
          from ai_visibility_weeks w where week_start = ${weekStart}`,
    )
  )[0];

const setCap = (tx: DbExecutor, cents: number) =>
  rows(
    tx,
    sql`insert into settings (key, value, version, effective_from) values ('marketing.ai_check_cap_usd_cents', ${JSON.stringify(cents)}::jsonb, 1, '2026-12-01')`,
  );

const messages = (tx: DbExecutor) =>
  rows<{ entity_id: string }>(
    tx,
    sql`select entity_id from notification_outbox where event_type = 'aiVisibility' order by entity_id`,
  );

const journal = (tx: DbExecutor) =>
  rows<{ summary_ru: string; result: string; error_code: string | null; diff: unknown }>(
    tx,
    sql`select summary_ru, result, error_code, diff from audit_events where entity_type = 'ai_visibility_week' order by seq`,
  );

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

describe("the weekly check of AI assistants (C-25)", () => {
  it("does nothing while no assistant is connected", async () => {
    await inCheckWorld(1, async (tx) => {
      expect(await runWeeklyCheck(tx, { now: () => MONDAY })).toBeNull();
      expect(await weekRow(tx)).toBeUndefined();
      expect(await journal(tx)).toEqual([]);
    });
  });

  it("asks every question once a week, saves what the answers say and journals the run without them", async () => {
    await inCheckWorld(3, async (tx) => {
      const assistants = pair();
      const result = await check(tx, assistants);
      expect(result).toMatchObject({
        weekStart: "2026-12-28",
        status: "complete",
        answered: 6,
        stopReason: null,
      });
      const saved = await rows<Record<string, unknown>>(
        tx,
        sql`select engine, mentioned, position, competitors, cited_urls, model, checked_by, searches from ai_visibility_runs where week_start is not null and engine = 'claude' limit 1`,
      );
      expect(saved[0]).toMatchObject({
        engine: "claude",
        mentioned: true,
        position: 2,
        competitors: ["Cortinas Exemplo A", "Decor Exemplo C"],
        cited_urls: ["https://guia.example/cortinas"],
        model: "claude-sonnet-5-6",
        checked_by: null,
        searches: 1,
      });
      const sum = await rows<{ sum: number }>(
        tx,
        sql`select sum(cost_usd_micros)::int as sum from ai_visibility_runs`,
      );
      expect(await weekRow(tx)).toMatchObject({ status: "complete", answers: 6, cost: sum[0]!.sum });

      // The same week again: no call, no second entry.
      expect(await check(tx, assistants)).toMatchObject({ status: "complete", answered: 0 });
      expect(assistants.calls()).toBe(6);
      const [entry, ...more] = await journal(tx);
      expect(more).toEqual([]);
      expect(entry!.summary_ru).toContain("ответов 6 из 6, Casa Prumo названа в 6");
      expect(entry!.result).toBe("ok");
      expect(JSON.stringify(entry)).not.toMatch(/Exemplo|cortineiro|example-key/);
    });
  });

  it("stops before the call that would pass the budget, and goes on from the same budget", async () => {
    await inCheckWorld(5, async (tx) => {
      const { assistantsOf, calls } = pair();
      const [chatgpt] = await assistantsOf();
      const cap = Math.ceil(chatgpt!.ceilingUsdMicros / 10_000) + 12;
      await setCap(tx, cap);
      const result = await check(tx, { assistantsOf });
      expect(result).toMatchObject({ status: "incomplete", stopReason: "cost_cap" });
      expect(calls()).toBeGreaterThan(0);
      expect(calls()).toBeLessThan(10);
      expect(result!.costUsdMicros).toBeLessThanOrEqual(cap * 10_000);
      expect(await weekRow(tx)).toMatchObject({ status: "incomplete", stop_reason: "cost_cap" });
      expect((await journal(tx))[0]).toMatchObject({ result: "error", error_code: "COST_CAP" });

      // A repeated run has no new money: it asks nothing more.
      const before = calls();
      await check(tx, { assistantsOf });
      expect(calls()).toBe(before);
    });
  });

  it("does not call at all when the budget does not hold one question", async () => {
    await inCheckWorld(1, async (tx) => {
      await setCap(tx, 1);
      const assistants = pair();
      expect(await check(tx, assistants)).toMatchObject({
        stopReason: "cost_cap",
        costUsdMicros: 0,
        answered: 0,
      });
      expect(assistants.calls()).toBe(0);
    });
  });

  it("spends nothing on a budget it cannot read", async () => {
    await inCheckWorld(1, async (tx) => {
      await setCap(tx, -5);
      const assistants = pair();
      await expect(check(tx, assistants)).rejects.toThrow("not valid");
      expect(assistants.calls()).toBe(0);
    });
  });

  it("stops when an answer cost more than expected, and expects that price the next week", async () => {
    await inCheckWorld(3, async (tx) => {
      const dear = pair(() => openAiAnswer(ANSWER, { usage: { input_tokens: 200_000, output_tokens: 600 } }));
      expect(await check(tx, dear)).toMatchObject({ stopReason: "cost_unexpected", answered: 1 });
      expect(dear.calls()).toBe(1);
      await setCap(tx, 100);
      const next = pair();
      expect(await check(tx, next, weeksLater(1))).toMatchObject({ stopReason: "cost_cap", answered: 0 });
    });
  });

  it("keeps the expected price of a call nobody answered, and none of a refused one", async () => {
    await inCheckWorld(1, async (tx) => {
      const silent = pair(
        () => ({ status: 200, body: "<html>" }),
        () => ({ status: 429, body: "{}" }),
      );
      const [chatgpt] = await silent.assistantsOf();
      const result = await check(tx, silent);
      expect(result).toMatchObject({
        status: "incomplete",
        stopReason: null,
        costUsdMicros: chatgpt!.ceilingUsdMicros,
      });
      expect(result!.engines.map((e) => e.error)).toEqual(["RESPONSE_INVALID", "RATE_LIMITED"]);
    });
  });

  it("gives up on an assistant that fails and asks the others; a later run asks only what is missing", async () => {
    await inCheckWorld(4, async (tx) => {
      const broken = pair(() => ({ status: 401, body: "{}" }));
      const job = aiVisibilityCheckJob((db) => check(db, broken));
      const context = { db: tx as never, data: {}, attempt: 1, signal: new AbortController().signal };
      await expect(job.run(context)).rejects.toThrow("chatgpt ACCESS_DENIED");
      expect(broken.calls()).toBe(5);
      expect(await weekRow(tx)).toMatchObject({ status: "incomplete", stop_reason: null, answers: 4 });

      const mended = pair();
      await aiVisibilityCheckJob((db) => check(db, mended)).run(context);
      expect(mended.calls()).toBe(4);
      expect(await weekRow(tx)).toMatchObject({ status: "complete", answers: 8 });
    });
  });

  it("does not send a question that holds personal data", async () => {
    await inCheckWorld(1, async (tx) => {
      await rows(
        tx,
        sql`insert into ai_visibility_prompts (text, lang, service, segment, position) values ('Quem é (47) 99999-0000?', 'pt', 'TV', 'B2C', 9)`,
      );
      const assistants = pair();
      expect(await check(tx, assistants)).toMatchObject({ status: "complete", answered: 2, held: 1 });
    });
  });

  it("keeps the phone checks and their card apart, and does not ask again what was put away", async () => {
    await inCheckWorld(1, async (tx, owner) => {
      const assistants = pair();
      await check(tx, assistants);
      const read = () =>
        withRowScope(tx, rowScopeOf({ role: "owner", personId: owner }), (i) => loadAiVisibility(i, MONDAY));
      expect((await read()).round).toBeNull();
      const [{ id: promptId }] = await rows<{ id: string }>(tx, sql`select id from ai_visibility_prompts`);
      await as(tx, owner, (i, a) =>
        recordCheck(
          i,
          a,
          owner,
          { promptId, engine: "gemini", mentioned: "no", position: "", competitors: "", excerpt: "" },
          null,
          MONDAY,
        ),
      );
      const { round, auto } = await read();
      expect(round!.answers.map((x: AiAnswer) => x.engine)).toEqual(["gemini"]);
      expect(auto).toMatchObject({
        week: { weekStart: "2026-12-28", status: "complete", stopReason: null },
        previous: null,
      });
      expect(auto.week!.engines).toEqual([
        { engine: "chatgpt", mentions: 1, answers: 1, planned: 1, error: null },
        { engine: "claude", mentions: 1, answers: 1, planned: 1, error: null },
      ]);
      expect(auto.week!.answers.every((x) => x.cited!.length > 0 && !x.hasScreenshot)).toBe(true);

      const [{ id }] = await rows<{ id: string }>(
        tx,
        sql`select id from ai_visibility_runs where engine = 'chatgpt' and week_start is not null`,
      );
      await as(tx, owner, (i, a) => removeCheck(i, a, owner, id));
      await check(tx, assistants);
      expect(assistants.calls()).toBe(2);
      expect((await read()).auto.week!.engines[0]).toMatchObject({
        engine: "chatgpt",
        answers: 0,
        planned: 1,
      });

      // The next week compares itself with this one.
      await check(tx, assistants, weeksLater(1));
      expect((await read()).auto).toMatchObject({
        week: { weekStart: "2027-01-04" },
        previous: { weekStart: "2026-12-28", mentions: 1, answers: 1 },
      });
    });
  });

  it("tells the owner the news of §22.2 once: the first mention, a new competitor, a fall to zero", async () => {
    await inCheckWorld(3, async (tx) => {
      const nobody = () =>
        pair(
          () => openAiAnswer(NOBODY),
          () => claudeAnswer(NOBODY),
        );
      const other = ANSWER.replace("Cortinas Exemplo A", "Persianas Exemplo B");
      await check(tx, nobody());
      expect(await messages(tx)).toEqual([]);
      await check(
        tx,
        pair(
          () => openAiAnswer(other),
          () => claudeAnswer(other),
        ),
        weeksLater(1),
      );
      await check(tx, pair(), weeksLater(2));
      await check(tx, nobody(), weeksLater(3));
      await check(tx, nobody(), weeksLater(3));
      expect((await messages(tx)).map((m) => m.entity_id)).toEqual([
        "2027-01-04:first_mention",
        "2027-01-04:new_competitor",
        "2027-01-18:rate_zero",
      ]);
      expect((await weekRow(tx, "2027-01-04"))!.alerted).toEqual(["first_mention", "new_competitor"]);
    });
  });
});

describe("the connections and who may touch them (C-25)", () => {
  const connect = (tx: DbExecutor, engine: string, patch: { enabled?: boolean; keyEnc?: string } = {}) => {
    const p = enginePresets.find((e) => e.engine === engine)!;
    const enc = patch.keyEnc ?? encryptSecret(KEY, API_KEY_PURPOSE, masterKey);
    return rows(
      tx,
      sql`insert into ai_connections (name, type, engine, model, key_enc, key_last4, input_cents_per_mtok, output_cents_per_mtok, search_cents_per_k, enabled)
          values (${p.name}, ${p.type}, ${p.engine}, ${p.model}, ${enc}, ${secretLast4(KEY)}, ${p.inputCentsPerMtok}, ${p.outputCentsPerMtok}, ${p.searchCentsPerK}, ${patch.enabled ?? true})`,
    );
  };

  it("asks only the assistants that are on and hold a key, each with its own", async () => {
    await inCheckWorld(1, async (tx) => {
      await connect(tx, "chatgpt");
      await connect(tx, "perplexity", { enabled: false });
      const transport = recorded(() => openAiAnswer());
      const found = await withRowScope(tx, systemScope, (i) => connectedAssistants(i, transport, env));
      expect(found.map((a) => a.engine)).toEqual(["chatgpt"]);
      await found[0]!.ask({ text: "Quem instala cortineiro?", city: null });
      expect(transport.asked[0]!.headers.Authorization).toBe(`Bearer ${KEY}`);
    });
  });

  it("says that a key cannot be read instead of leaving the assistant out in silence", async () => {
    await inCheckWorld(2, async (tx) => {
      await connect(tx, "claude", { keyEnc: encryptSecret(KEY, "another.purpose", masterKey) });
      const transport = recorded(() => claudeAnswer());
      const result = await runWeeklyCheck(tx, {
        now: () => MONDAY,
        assistantsOf: (i) => connectedAssistants(i, transport, env),
      });
      expect(result).toMatchObject({ status: "incomplete", costUsdMicros: 0 });
      expect(result!.engines).toMatchObject([{ engine: "claude", error: "KEY_UNREADABLE" }]);
      expect(transport.asked).toHaveLength(0);
    });
  });

  it("the keys are the owner's and the server's, the week the server's, and Gemini is never asked", async () => {
    await inCheckWorld(1, async (tx, owner) => {
      await connect(tx, "chatgpt");
      await check(tx, pair());
      const [{ id: manager }] = await rows<{ id: string }>(
        tx,
        sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
      );
      const asManager = rowScopeOf({ role: "manager", personId: manager });
      const asOwnerScope = rowScopeOf({ role: "owner", personId: owner });
      const seen = (scope: typeof asManager, table: string) =>
        withRowScope(
          tx,
          scope,
          async (i) => (await i.execute(sql.raw(`select 1 from ${table}`))).rows.length,
        );
      expect(await seen(asManager, "ai_connections")).toBe(0);
      expect(await seen(asOwnerScope, "ai_connections")).toBe(1);
      expect(await seen(asManager, "ai_visibility_weeks")).toBe(1);

      const answer = (engine: string, week: string) => sql`
        insert into ai_visibility_runs (prompt_id, question, engine, ran_at, mentioned, week_start, model, cost_usd_micros)
        select id, 'Quem?', ${engine}::ai_engine, now(), true, ${week}::date, 'x', 1 from ai_visibility_prompts limit 1`;
      expect(await denied(tx, asOwnerScope, answer("perplexity", "2026-12-28"))).toBe("42501");
      expect(await denied(tx, systemScope, answer("perplexity", "2026-12-28"))).toBeNull();
      expect(await denied(tx, systemScope, answer("chatgpt", "2026-12-28"))).toBe("23505");
      expect(await denied(tx, systemScope, answer("gemini", "2026-12-28"))).toBe("23514");
      expect(
        await denied(
          tx,
          asOwnerScope,
          sql`insert into ai_visibility_weeks (week_start, cap_usd_micros, started_at) values ('2027-01-04', 1, now())`,
        ),
      ).toBe("42501");
      expect(await denied(tx, systemScope, sql`delete from ai_visibility_weeks`)).toBe("42501");
      expect(await denied(tx, asOwnerScope, sql`delete from ai_connections`)).toBe("42501");
      expect(await denied(tx, asOwnerScope, sql`update ai_connections set engine = 'gemini'`)).toBe("23514");
    });
  });
});
