import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiCheckForm, AiPromptForm } from "@/lib/ai-visibility";
import { rowScopeOf, setRowScope, withRowScope } from "@/server/access/rows";
import { openScreenshot, recordCheck, removeCheck } from "@/server/ai-visibility/checks";
import { loadAiVisibility } from "@/server/ai-visibility/load";
import {
  addPrompt,
  addStartingPrompts,
  loadPrompts,
  setPromptActive,
  updatePrompt,
} from "@/server/ai-visibility/prompts";
import { setReadiness } from "@/server/ai-visibility/readiness";
import { AiVisibilityError } from "@/server/ai-visibility/shared";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { MemoryFileStorage } from "@/server/files";
import { asOwner, inWorld, preparedPhoto, type World } from "../installer/world";

// C-21 on a real PostgreSQL, as the app role with row-level security: the owner keeps the
// questions and the checklist, the owner or a manager records what an assistant answered, every
// change has its journal entry, and nobody else sees any of it.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

interface Staff {
  owner: string;
  manager: string;
  contractor: string;
  accountant: string;
}

/** The demo world with a manager. */
const inStaffWorld = (fn: (tx: DbExecutor, staff: Staff, world: World) => Promise<void>) =>
  inWorld(async (tx, world) => {
    const [{ id: manager }] = await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
    );
    const people = await rows<{ role: string; id: string }>(
      tx,
      sql`select distinct on (role) role, id from users where status = 'active' order by role, email`,
    );
    const of = (role: string) => people.find((p) => p.role === role)!.id;
    await fn(
      tx,
      { owner: of("owner"), manager, contractor: of("contractor"), accountant: of("accountant") },
      world,
    );
  });

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "owner", channel: "web" }, work);

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof AiVisibilityError)
      return error.code === "INVALID" ? { INVALID: error.errors } : error.code;
    throw error;
  }
};

/** Reads as a person, under the row rules. */
const read = <T>(
  tx: DbExecutor,
  role: "owner" | "manager" | "installer" | "contractor" | "accountant",
  personId: string,
  fn: (inner: DbExecutor) => Promise<T>,
) => withRowScope(tx, rowScopeOf({ role, personId }), fn);

/** The PostgreSQL error code of a statement run in a person's scope, in a savepoint. */
const denied = async (
  tx: DbExecutor,
  role: "owner" | "manager" | "contractor",
  personId: string,
  query: ReturnType<typeof sql>,
) => {
  try {
    await tx.transaction(async (inner) => {
      await setRowScope(inner, rowScopeOf({ role, personId }));
      await inner.execute(query);
    });
    return null;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? "unknown";
  }
};

const prompt = (patch: Partial<AiPromptForm> = {}): AiPromptForm => ({
  text: "Quem instala cortineiro em Blumenau?",
  lang: "pt",
  citySlug: "blumenau",
  service: "Cortineiro",
  segment: "B2C",
  ...patch,
});

const check = (promptId: string, patch: Partial<AiCheckForm> = {}): AiCheckForm => ({
  promptId,
  engine: "chatgpt",
  mentioned: "no",
  position: "",
  competitors: "",
  excerpt: "",
  ...patch,
});

describe("the questions (C-21)", () => {
  it("the owner loads the 14 starting ones once, over both cities, two in English and one B2B", async () => {
    await inStaffWorld(async (tx, { owner }) => {
      expect(await as(tx, owner, (i, a) => addStartingPrompts(i, a, owner))).toBe(14);
      const list = await read(tx, "owner", owner, (i) => loadPrompts(i));
      expect(list).toHaveLength(14);
      expect(list.filter((p) => p.lang === "en")).toHaveLength(2);
      expect(list.filter((p) => p.segment === "B2B")).toHaveLength(1);
      expect(new Set(list.map((p) => p.citySlug))).toEqual(new Set(["blumenau", "balneario-camboriu"]));
      expect(list[0]).toMatchObject({ text: "Quem instala cortineiro em Blumenau?", active: true });
      expect(await refusal(as(tx, owner, (i, a) => addStartingPrompts(i, a, owner)))).toBe("NOT_EMPTY");
    });
  });

  it("adds, rewords and switches off, each journalled; an older screen and an empty change are refused", async () => {
    await inStaffWorld(async (tx, { owner }) => {
      const id = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      const current = async () => (await read(tx, "owner", owner, (i) => loadPrompts(i)))[0]!;
      const { version } = await current();
      const save = (v: string, patch: Partial<AiPromptForm>) =>
        refusal(as(tx, owner, (i, a) => updatePrompt(i, a, owner, id, v, prompt(patch))));
      expect(await save(version, {})).toBe("UNCHANGED");
      expect(await save(version, { citySlug: "sao-paulo" })).toEqual({ INVALID: { citySlug: "invalid" } });
      expect(await save(version, { text: "TV?" })).toEqual({ INVALID: { text: "tooShort" } });
      expect(await save(version, { text: "Quem instala cortinas em Blumenau?", citySlug: "" })).toBe("saved");
      expect(await save(version, { service: "Cortinas" })).toBe("STALE");
      const changed = await current();
      expect(changed).toMatchObject({ text: "Quem instala cortinas em Blumenau?", citySlug: null });
      await as(tx, owner, (i, a) => setPromptActive(i, a, owner, id, changed.version, false));
      expect((await current()).active).toBe(false);

      const journal = await rows<{ section: string; action: string; summary_ru: string }>(
        tx,
        sql`select section, action, summary_ru from audit_events where entity_id = ${id} order by seq`,
      );
      expect(journal).toEqual([
        {
          section: "settings",
          action: "create",
          summary_ru: "Новый вопрос для ИИ-ассистентов: «Quem instala cortineiro em Blumenau?»",
        },
        {
          section: "settings",
          action: "update",
          summary_ru:
            "Вопрос для ИИ-ассистентов изменён: «Quem instala cortineiro em Blumenau?» → «Quem instala cortinas em Blumenau?»",
        },
        {
          section: "settings",
          action: "update",
          summary_ru: "Вопрос для ИИ-ассистентов выключен: «Quem instala cortinas em Blumenau?»",
        },
      ]);
    });
  });

  it("nobody but the owner changes them, in the service and in the database", async () => {
    await inStaffWorld(async (tx, { owner, manager, contractor, accountant }, w) => {
      const id = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      for (const who of [manager, contractor, accountant, w.installerA, "not-a-person"])
        expect(await refusal(as(tx, who, (i, a) => addPrompt(i, a, who, prompt())))).toBe("FORBIDDEN");
      expect(
        await denied(
          tx,
          "manager",
          manager,
          sql`insert into ai_visibility_prompts (text, lang, service, segment, position) values ('Quem instala?', 'pt', 'TV', 'B2C', 9)`,
        ),
      ).toBe("42501");
      // A manager's update finds no row to change.
      await read(tx, "manager", manager, (i) =>
        i.execute(sql`update ai_visibility_prompts set active = false where id = ${id}`),
      );
      expect((await read(tx, "owner", owner, (i) => loadPrompts(i)))[0]!.active).toBe(true);
      // Deleting is nobody's.
      expect(await denied(tx, "owner", owner, sql`delete from ai_visibility_prompts`)).toBe("42501");
    });
  });
});

describe("the checks (C-21)", () => {
  it("a manager records answers; the month's figures count the newest answer per question and assistant", async () => {
    await inStaffWorld(async (tx, { owner, manager }) => {
      const id = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      const record = (patch: Partial<AiCheckForm>, at: string) =>
        as(tx, manager, (i, a) => recordCheck(i, a, manager, check(id, patch), null, new Date(at)));
      const load = (at: string) => read(tx, "manager", manager, (i) => loadAiVisibility(i, new Date(at)));

      expect(await load("2027-02-10T12:00:00Z")).toMatchObject({ round: null, previous: null });
      // January in São Paulo, already February in UTC.
      await record({ mentioned: "yes", position: "2" }, "2027-02-01T02:59:00Z");
      await record({ competitors: "Loja A" }, "2027-02-01T03:00:00Z");
      await record(
        { mentioned: "yes", position: "3", competitors: "loja a, Loja B" },
        "2027-02-05T12:00:00Z",
      );
      const wrong = await record({ engine: "gemini", competitors: "Loja C" }, "2027-02-06T12:00:00Z");
      await as(tx, manager, (i, a) => removeCheck(i, a, manager, wrong));
      expect(await refusal(as(tx, manager, (i, a) => removeCheck(i, a, manager, wrong)))).toBe("NOT_FOUND");

      const data = await load("2027-02-10T12:00:00Z");
      expect(data.prompts.map((p) => p.id)).toEqual([id]);
      expect(data.round!.engines).toEqual([
        { engine: "chatgpt", mentions: 1, answers: 1 },
        { engine: "gemini", mentions: 0, answers: 0 },
        { engine: "perplexity", mentions: 0, answers: 0 },
        { engine: "claude", mentions: 0, answers: 0 },
      ]);
      expect(data.round!.competitors).toEqual([
        { name: "loja a", mentions: 1 },
        { name: "Loja B", mentions: 1 },
      ]);
      expect(data.round!.answers).toHaveLength(1);
      expect(data.round!.answers[0]).toMatchObject({
        question: "Quem instala cortineiro em Blumenau?",
        mentioned: true,
        position: 3,
        hasScreenshot: false,
        checkedAt: "2027-02-05T12:00:00.000Z",
      });
      expect(data.previous).toEqual({
        lastCheckedAt: "2027-02-01T02:59:00.000Z",
        mentions: 1,
        answers: 1,
      });

      const journal = await rows<{ action: string; summary_ru: string }>(
        tx,
        sql`select action, summary_ru from audit_events where entity_type = 'ai_visibility_run' order by seq`,
      );
      expect(journal.map((j) => j.action)).toEqual(["create", "create", "create", "create", "delete"]);
      expect(journal[0]!.summary_ru).toBe(
        "Проверка ChatGPT, «Quem instala cortineiro em Blumenau?»: называет Casa Prumo, место 2",
      );
    });
  });

  it("keeps the question as it was asked, and asks no question that is switched off", async () => {
    await inStaffWorld(async (tx, { owner }) => {
      const id = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      const at = new Date("2027-02-05T12:00:00Z");
      await as(tx, owner, (i, a) => recordCheck(i, a, owner, check(id), null, at));
      const { version } = (await read(tx, "owner", owner, (i) => loadPrompts(i)))[0]!;
      await as(tx, owner, (i, a) =>
        updatePrompt(i, a, owner, id, version, prompt({ text: "Quem instala varão em Blumenau?" })),
      );
      const [now] = await read(tx, "owner", owner, (i) => loadPrompts(i));
      await as(tx, owner, (i, a) => setPromptActive(i, a, owner, id, now!.version, false));

      expect(await refusal(as(tx, owner, (i, a) => recordCheck(i, a, owner, check(id))))).toEqual({
        INVALID: { promptId: "invalid" },
      });
      const data = await read(tx, "owner", owner, (i) => loadAiVisibility(i, at));
      expect(data.prompts).toEqual([]);
      expect(data.round!.answers[0]!.question).toBe("Quem instala cortineiro em Blumenau?");
    });
  });

  it("stores a screenshot the owner and a manager can open, gone with its check; the excerpt stays out of the journal", async () => {
    await inStaffWorld(async (tx, { owner, manager, contractor, accountant }, w) => {
      const storage = new MemoryFileStorage();
      const promptId = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      const id = await as(tx, owner, (i, a) =>
        recordCheck(i, a, owner, check(promptId, { excerpt: "Algumas opções na região" }), {
          storage,
          image: preparedPhoto,
        }),
      );
      const open = (
        role: "owner" | "manager" | "installer" | "contractor" | "accountant",
        personId: string,
      ) => openScreenshot(tx, storage, { role, personId }, id);
      expect(await open("owner", owner)).toMatchObject({ mime: "image/webp" });
      expect((await open("manager", manager))!.bytes).toEqual(preparedPhoto.bytes);
      expect(await open("contractor", contractor)).toBeNull();
      expect(await open("accountant", accountant)).toBeNull();
      expect(await open("installer", w.installerA)).toBeNull();
      const { round } = await read(tx, "owner", owner, (i) => loadAiVisibility(i));
      expect(round!.answers[0]).toMatchObject({ hasScreenshot: true, excerpt: "Algumas opções na região" });

      const [entry] = await rows<{ diff: string }>(
        tx,
        sql`select diff::text as diff from audit_events where entity_id = ${id}`,
      );
      expect(entry!.diff).not.toContain("Algumas");

      await as(tx, owner, (i, a) => removeCheck(i, a, owner, id));
      expect(await open("owner", owner)).toBeNull();
      expect((await read(tx, "owner", owner, (i) => loadAiVisibility(i))).round).toBeNull();
    });
  });

  it("only the owner and a manager record or see a check; the app's login cannot rewrite one", async () => {
    await inStaffWorld(async (tx, { owner, manager, contractor, accountant }, w) => {
      const promptId = await as(tx, owner, (i, a) => addPrompt(i, a, owner, prompt()));
      await as(tx, manager, (i, a) => recordCheck(i, a, manager, check(promptId)));
      for (const who of [contractor, accountant, w.installerA])
        expect(await refusal(as(tx, who, (i, a) => recordCheck(i, a, who, check(promptId))))).toBe(
          "FORBIDDEN",
        );
      await rows(tx, sql`update users set status = 'inactive' where id = ${manager}`);
      expect(await refusal(as(tx, manager, (i, a) => recordCheck(i, a, manager, check(promptId))))).toBe(
        "FORBIDDEN",
      );
      for (const [role, personId] of [
        ["contractor", contractor],
        ["accountant", accountant],
        ["installer", w.installerA],
      ] as const)
        for (const table of ["ai_visibility_prompts", "ai_visibility_runs"]) {
          const seen = await read(tx, role, personId, (i) => i.execute(sql.raw(`select id from ${table}`)));
          expect(seen.rows, `${role} ${table}`).toEqual([]);
        }
      expect(await denied(tx, "owner", owner, sql`update ai_visibility_runs set mentioned = true`)).toBe(
        "42501",
      );
      expect(await denied(tx, "owner", owner, sql`delete from ai_visibility_runs`)).toBe("42501");
    });
  });
});

describe("the readiness checklist (C-21)", () => {
  it("the owner marks an item with the day, a second mark keeps the first, and a manager cannot", async () => {
    await inStaffWorld(async (tx, { owner, manager }) => {
      const mark = (actor: string, item: "site" | "bingPlaces", done: boolean, at: string) =>
        refusal(as(tx, actor, (i, a) => setReadiness(i, a, actor, item, done, new Date(at))));
      expect(await mark(owner, "site", false, "2027-01-10T12:00:00Z")).toBe("UNCHANGED");
      expect(await mark(owner, "site", true, "2027-01-10T12:00:00Z")).toBe("saved");
      expect(await mark(owner, "bingPlaces", true, "2027-01-12T02:00:00Z")).toBe("saved");
      expect(await mark(manager, "site", false, "2027-01-13T12:00:00Z")).toBe("FORBIDDEN");
      const marks = async (at: string) =>
        (await read(tx, "manager", manager, (i) => loadAiVisibility(i, new Date(at)))).readiness.marks;
      expect(await marks("2027-01-14T12:00:00Z")).toEqual({
        googleBusiness: null,
        site: "2027-01-10",
        bingPlaces: "2027-01-11",
        appleBusiness: null,
        sameDetails: null,
      });
      expect(await mark(owner, "site", false, "2027-01-15T12:00:00Z")).toBe("saved");
      expect((await marks("2027-01-16T12:00:00Z")).site).toBeNull();
      const [last] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = 'marketing.ai_readiness' order by seq desc limit 1`,
      );
      expect(last!.summary_ru).toBe("Готовность к ИИ-ассистентам: сайт открыт для ИИ — не сделано");
    });
  });

  it("counts Google reviews as the key result does, and has no target without one", async () => {
    await inStaffWorld(async (tx, { owner }) => {
      const reviews = async () =>
        (await read(tx, "owner", owner, (i) => loadAiVisibility(i))).readiness.reviews;
      const [kr] = await rows<{ target: string }>(
        tx,
        sql`select target_value as target from key_results where metric_binding = 'five_star_reviews'`,
      );
      const before = await reviews();
      expect(before.target).toBe(Number(kr!.target));
      await rows(tx, sql`insert into reviews (rating, received_at) values (5, now()), (4, now())`);
      expect((await reviews()).count).toBe(before.count + 1);
      await rows(
        tx,
        sql`update key_results set metric_binding = null where metric_binding = 'five_star_reviews'`,
      );
      expect(await reviews()).toEqual({ count: 0, target: null });
    });
  });
});
