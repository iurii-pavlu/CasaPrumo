import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { MailingError, openMailingChat, prepareMailing } from "@/server/mailing/service";
import { saveTemplate, setTemplateActive, TemplateUnchanged } from "@/server/mailing/templates";
import { loadMailingData } from "@/server/repositories/db/mailing";
import type { TemplateDraft } from "@/features/mailing/template-rules";
import { asOwner, inWorld } from "../installer/world";

// B-35b on a real PostgreSQL, as the app role with row-level security: the
// owner or a manager adds, changes and archives marketing templates; the
// rules are checked again on the server, the code stays fixed, prepared chats
// keep their text, and every change is journalled.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "manager" | "installer") => {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  return (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', ${role}, 'active') returning id`,
    )
  )[0]!.id;
};

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, work);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof MailingError) return error.code;
    throw error;
  }
};

const natal: TemplateDraft = {
  code: "natal",
  nameRu: "Рождество",
  namePt: "Natal",
  purposeRu: "Все клиенты с согласием",
  purposePt: "Todos com consentimento",
  body: "Olá, {nome}! Feliz Natal da Casa Prumo: {promo}.",
  promo: "10% de desconto",
};

describe("marketing templates (B-35b)", () => {
  it("adds a template the queue can use, and refuses a second one with the same code", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const saved = await as(tx, manager, (inner, audit) =>
        saveTemplate(inner, audit, manager, { draft: natal }),
      );
      expect(saved).toMatchObject({ code: "NATAL", created: true });
      const [row] = await rows<{ kind: string; lang: string; variables: string[]; active: boolean }>(
        tx,
        sql`select kind, lang, variables, active from message_templates where id = ${saved.id}`,
      );
      expect(row).toEqual({ kind: "marketing", lang: "pt-BR", variables: ["nome", "promo"], active: true });

      const data = await loadMailingData(tx);
      expect(data.templates.at(-1)).toMatchObject({ id: saved.id, code: "NATAL", promo: "10% de desconto" });

      const client = (
        await rows<{ id: string }>(
          tx,
          sql`select id from clients where marketing_consent order by name limit 1`,
        )
      )[0]!;
      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "NATAL", clientIds: [client.id] }),
      );
      expect(batch.chats[0]?.text).toMatch(/^Olá, .+! Feliz Natal da Casa Prumo: 10% de desconto\.$/);

      for (const again of ["NATAL", "VERAO"])
        expect(
          await code(
            as(tx, manager, (inner, audit) =>
              saveTemplate(inner, audit, manager, { draft: { ...natal, code: again } }),
            ),
          ),
        ).toBe("CODE_TAKEN");
      const [entry] = await rows<{ action: string; summary_ru: string }>(
        tx,
        sql`select action, summary_ru from audit_events where entity_id = ${saved.id} order by seq limit 1`,
      );
      expect(entry).toEqual({ action: "create", summary_ru: "Новый шаблон рассылки NATAL: «Рождество»" });
    });
  });

  it("changes a template, keeps its code and the text of chats already prepared", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const [verao] = await rows<{ id: string }>(
        tx,
        sql`select id from message_templates where code = 'VERAO'`,
      );
      const client = (
        await rows<{ id: string }>(
          tx,
          sql`select id from clients where marketing_consent order by name limit 1`,
        )
      )[0]!;
      const before = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "VERAO", clientIds: [client.id] }),
      );

      const draft = { ...natal, code: "VERAO", body: "Olá, {nome}! Verão com {promo}.", promo: "20% off" };
      await as(tx, manager, (inner, audit) => saveTemplate(inner, audit, manager, { id: verao!.id, draft }));
      const [changed] = await rows<{ body: string; promo: string; variables: string[] }>(
        tx,
        sql`select body, promo, variables from message_templates where id = ${verao!.id}`,
      );
      expect(changed).toEqual({
        body: "Olá, {nome}! Verão com {promo}.",
        promo: "20% off",
        variables: ["nome", "promo"],
      });
      const [kept] = await rows<{ rendered_text: string }>(
        tx,
        sql`select rendered_text from message_queue where id = ${before.chats[0]!.messageId}`,
      );
      expect(kept?.rendered_text).toBe(before.chats[0]!.text);

      const [entry] = await rows<{ action: string; diff: Record<string, unknown> }>(
        tx,
        sql`select action, diff from audit_events where entity_id = ${verao!.id} order by seq desc limit 1`,
      );
      expect(entry?.action).toBe("update");
      expect(Object.keys(entry!.diff).sort()).toEqual(["body", "namePt", "nameRu", "promo", "purposePt"]);

      expect(
        await code(
          as(tx, manager, (inner, audit) =>
            saveTemplate(inner, audit, manager, { id: verao!.id, draft: { ...draft, code: "VERAO2" } }),
          ),
        ),
      ).toBe("INVALID");

      // The same values again: nothing written, nothing journalled.
      const entries = () =>
        rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from audit_events where entity_id = ${verao!.id}`,
        );
      const journalBefore = await entries();
      await expect(
        as(tx, manager, (inner, audit) => saveTemplate(inner, audit, manager, { id: verao!.id, draft })),
      ).rejects.toBeInstanceOf(TemplateUnchanged);
      // Spaces and line ends the rules clean away are no change either.
      await expect(
        as(tx, manager, (inner, audit) =>
          saveTemplate(inner, audit, manager, {
            id: verao!.id,
            draft: { ...draft, namePt: ` ${draft.namePt}  ` },
          }),
        ),
      ).rejects.toBeInstanceOf(TemplateUnchanged);
      expect(await entries()).toEqual(journalBefore);
    });
  });

  it("archives a template out of the list and the queue, and brings it back", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const [indica] = await rows<{ id: string }>(
        tx,
        sql`select id from message_templates where code = 'INDICA'`,
      );
      const client = (
        await rows<{ id: string }>(
          tx,
          sql`select id from clients where marketing_consent order by name limit 1`,
        )
      )[0]!;
      const prepared = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "INDICA", clientIds: [client.id] }),
      );

      await as(tx, manager, (inner, audit) => setTemplateActive(inner, audit, manager, indica!.id, false));
      let data = await loadMailingData(tx);
      expect(data.templates.map((t) => t.code)).not.toContain("INDICA");
      expect(data.archived.map((t) => t.code)).toEqual(["INDICA"]);
      expect(
        await code(
          as(tx, manager, (inner, audit) =>
            prepareMailing(inner, audit, manager, { templateCode: "INDICA", clientIds: [client.id] }),
          ),
        ),
      ).toBe("TEMPLATE_NOT_FOUND");
      // A chat prepared before still opens.
      await as(tx, manager, (inner, audit) =>
        openMailingChat(inner, audit, manager, prepared.chats[0]!.messageId),
      );

      await as(tx, manager, (inner, audit) => setTemplateActive(inner, audit, manager, indica!.id, true));
      data = await loadMailingData(tx);
      expect(data.templates.map((t) => t.code)).toContain("INDICA");
      expect(data.archived).toEqual([]);
      const journal = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${indica!.id} and action = 'update' order by seq`,
      );
      expect(journal.map((j) => j.summary_ru)).toEqual([
        "Шаблон рассылки INDICA убран в архив",
        "Шаблон рассылки INDICA возвращён из архива",
      ]);
    });
  });

  it("refuses an installer, a broken template and service templates, writing nothing", async () => {
    await inWorld(async (tx) => {
      const installer = await personOf(tx, "installer");
      const manager = await personOf(tx, "manager");
      const count = () => rows<{ n: number }>(tx, sql`select count(*)::int as n from message_templates`);
      const before = await count();
      expect(
        await code(
          as(tx, installer, (inner, audit) => saveTemplate(inner, audit, installer, { draft: natal })),
        ),
      ).toBe("FORBIDDEN");
      expect(
        await code(
          as(tx, manager, (inner, audit) =>
            saveTemplate(inner, audit, manager, { draft: { ...natal, body: "Olá {cliente}, feliz Natal!" } }),
          ),
        ),
      ).toBe("INVALID");
      const [retorno] = await rows<{ id: string }>(
        tx,
        sql`select id from message_templates where code = 'RETORNO'`,
      );
      expect(
        await code(
          as(tx, manager, (inner, audit) => setTemplateActive(inner, audit, manager, retorno!.id, false)),
        ),
      ).toBe("NOT_FOUND");
      expect(await count()).toEqual(before);
    });
  });
});
