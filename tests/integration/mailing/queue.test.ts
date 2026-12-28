import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope } from "@/server/access/rows";
import { withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import {
  loadLatestBatch,
  MailingError,
  markMailingSent,
  MAX_BATCH,
  openMailingChat,
  prepareMailing,
} from "@/server/mailing/service";
import { ERASED_MESSAGE } from "@/server/messaging/erased";
import { asOwner, inWorld } from "../installer/world";

// B-35a on a real PostgreSQL, as the app role with row-level security: the
// wa.me mailing queue kept on the server. Invariant 5: whatever ids the
// screen sends, a marketing chat is prepared and opened only for a client who
// consents; the journal keeps counts and statuses, never names, phones or
// texts.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const personOf = async (tx: DbExecutor, role: "owner" | "manager" | "installer") => {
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

const clientsByConsent = async (tx: DbExecutor) => {
  const all = await rows<{ id: string; name: string; consent: boolean }>(
    tx,
    sql`select id, name, marketing_consent as consent from clients where deleted_at is null order by name`,
  );
  return { all, yes: all.filter((c) => c.consent), no: all.filter((c) => !c.consent) };
};

const NOW = new Date("2026-12-21T13:00:00Z");

describe("wa.me mailing queue (B-35a)", () => {
  it("prepares chats for consented clients only, whatever ids it gets (invariant 5)", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { all, yes, no } = await clientsByConsent(tx);
      expect(yes.length).toBeGreaterThan(0);
      expect(no.length).toBeGreaterThan(0);

      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(
          inner,
          audit,
          manager,
          { templateCode: "VERAO", clientIds: [...all.map((c) => c.id), "not-a-uuid"] },
          NOW,
        ),
      );
      expect(batch.chats.map((c) => c.clientId).sort()).toEqual(yes.map((c) => c.id).sort());
      expect(batch.skippedNoConsent).toBe(no.length);
      for (const chat of batch.chats) {
        expect(chat.status).toBe("prepared");
        expect(chat.text).toBe(
          `Olá, ${chat.firstName}! O verão chegou: 15% de desconto em persianas e cortinas blackout até 31/12. Quer um orçamento sem compromisso?`,
        );
        expect(chat.phoneMasked).toMatch(/····/);
        // {nome} is the first name only, as follow-ups and review requests greet.
        const full = all.find((c) => c.id === chat.clientId)!.name;
        expect(chat.firstName).toBe(full.trim().split(/\s+/)[0]);
      }

      const queued = await rows<{ client_id: string; consent: boolean; wa_link: string; campaign: string }>(
        tx,
        sql`select q.client_id, c.marketing_consent as consent, q.wa_link, q.campaign
            from message_queue q join clients c on c.id = q.client_id
            where q.kind = 'marketing' and q.created_at = ${NOW}`,
      );
      expect(queued).toHaveLength(yes.length);
      expect(queued.every((q) => q.consent && q.campaign === "VERAO")).toBe(true);
      expect(queued.every((q) => /^https:\/\/wa\.me\/55\d{10,11}\?text=Ol%C3%A1%2C%20/.test(q.wa_link))).toBe(
        true,
      );

      const [entry] = await rows<{ section: string; action: string; summary_ru: string; diff: unknown }>(
        tx,
        sql`select section, action, summary_ru, diff from audit_events
            where section = 'mailing' order by seq desc limit 1`,
      );
      expect(entry).toMatchObject({ section: "mailing", action: "create" });
      expect(entry!.summary_ru).toBe(
        `Рассылка VERAO: подготовлено чатов ${yes.length}; без согласия не вошли ${no.length}`,
      );
      const journalText = JSON.stringify(entry);
      for (const c of all) expect(journalText).not.toContain(c.name);
      expect(journalText).not.toContain("Olá");
      expect(journalText).not.toMatch(/\+?55\d{10}/);

      // The screen reads the same batch back after a reload.
      const shown = await loadLatestBatch(tx, NOW);
      expect(shown.map((c) => c.messageId).sort()).toEqual(batch.chats.map((c) => c.messageId).sort());
    });
  });

  it("opens a chat once, marks it sent after, and refuses a client who withdrew consent", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { yes } = await clientsByConsent(tx);
      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(
          inner,
          audit,
          manager,
          { templateCode: "VERAO", clientIds: yes.map((c) => c.id) },
          NOW,
        ),
      );
      const [first, second] = batch.chats;
      expect(second).toBeDefined();

      expect(
        await code(
          as(tx, manager, (inner, audit) => markMailingSent(inner, audit, manager, first!.messageId)),
        ),
      ).toBe("NOT_OPENED");

      const opened = await as(tx, manager, (inner, audit) =>
        openMailingChat(inner, audit, manager, first!.messageId, NOW),
      );
      expect(opened.status).toBe("opened");
      expect(opened.waLink).toMatch(/^https:\/\/wa\.me\/55\d+\?text=/);
      // Opening again returns the same link and keeps the status.
      const again = await as(tx, manager, (inner, audit) =>
        openMailingChat(inner, audit, manager, first!.messageId, NOW),
      );
      expect(again).toEqual(opened);

      await as(tx, manager, (inner, audit) => markMailingSent(inner, audit, manager, first!.messageId, NOW));
      const [row] = await rows<{ status: string; opened_at: Date | null; sent_marked_at: Date | null }>(
        tx,
        sql`select status, opened_at, sent_marked_at from message_queue where id = ${first!.messageId}`,
      );
      expect(row?.status).toBe("sent_marked");
      expect(row?.opened_at).not.toBeNull();
      expect(row?.sent_marked_at).not.toBeNull();

      const journal = await rows<{ action: string; summary_ru: string }>(
        tx,
        sql`select action, summary_ru from audit_events where entity_id = ${first!.messageId} order by seq`,
      );
      expect(journal.map((j) => j.action)).toEqual(["send_prepared", "send_prepared", "update"]);
      expect(journal.at(-1)?.summary_ru).toBe("Рассылка VERAO: сообщение отмечено отправленным");

      // The second client withdraws consent before the chat is opened.
      await rows(
        tx,
        sql`update clients set marketing_consent = false, consent_at = null, consent_source = null
            where id = ${second!.clientId}`,
      );
      expect(
        await code(
          as(tx, manager, (inner, audit) => openMailingChat(inner, audit, manager, second!.messageId)),
        ),
      ).toBe("NO_CONSENT");
      const [still] = await rows<{ status: string }>(
        tx,
        sql`select status from message_queue where id = ${second!.messageId}`,
      );
      expect(still?.status).toBe("prepared");

      // An erased client (LGPD) is refused the same way.
      const third = batch.chats[2];
      if (third) {
        await rows(tx, sql`update clients set deleted_at = now() where id = ${third.clientId}`);
        expect(
          await code(
            as(tx, manager, (inner, audit) => openMailingChat(inner, audit, manager, third.messageId)),
          ),
        ).toBe("NO_CONSENT");
      }
    });
  });

  it("opens the chat with the client's phone of that moment, not the one it was prepared with (C-27)", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { yes, no } = await clientsByConsent(tx);
      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(
          inner,
          audit,
          manager,
          { templateCode: "VERAO", clientIds: yes.map((c) => c.id) },
          NOW,
        ),
      );
      const chat = batch.chats[0]!;
      const open = () =>
        as(tx, manager, (inner, audit) => openMailingChat(inner, audit, manager, chat.messageId, NOW));
      const stored = async () =>
        (
          await rows<{ wa_link: string; rendered_text: string }>(
            tx,
            sql`select wa_link, rendered_text from message_queue where id = ${chat.messageId}`,
          )
        )[0]!;
      const linkTo = (digits: string) => `https://wa.me/${digits}?text=${encodeURIComponent(chat.text)}`;
      const [before] = await rows<{ phone: string }>(
        tx,
        sql`select phone_e164 as phone from clients where id = ${chat.clientId}`,
      );
      const oldPhone = before!.phone;
      expect((await stored()).wa_link).toBe(linkTo(oldPhone.slice(1)));

      // The client changes the number, and the old one now belongs to a client without consent.
      await rows(
        tx,
        sql`update clients set phone_e164 = '+5547900007777' where id = ${chat.clientId} returning id`,
      );
      await rows(tx, sql`update clients set phone_e164 = ${oldPhone} where id = ${no[0]!.id} returning id`);
      const opened = await open();
      expect(opened).toEqual({ waLink: linkTo("5547900007777"), status: "opened" });
      // The row keeps the link that was opened; the text is the prepared one.
      expect(await stored()).toEqual({ wa_link: linkTo("5547900007777"), rendered_text: chat.text });

      // Changed again after the first opening: the next one follows.
      await rows(
        tx,
        sql`update clients set phone_e164 = '+5547900008888' where id = ${chat.clientId} returning id`,
      );
      expect((await open()).waLink).toBe(linkTo("5547900008888"));
      expect((await stored()).wa_link).toBe(linkTo("5547900008888"));

      // Once marked as sent, the row says where it went, whatever the phone is later.
      await as(tx, manager, (inner, audit) => markMailingSent(inner, audit, manager, chat.messageId, NOW));
      await rows(
        tx,
        sql`update clients set phone_e164 = '+5547900009999' where id = ${chat.clientId} returning id`,
      );
      expect((await open()).waLink).toBe(linkTo("5547900009999"));
      expect((await stored()).wa_link).toBe(linkTo("5547900008888"));

      // Consent withdrawn after the chat was opened: opening it again is refused too.
      await rows(
        tx,
        sql`update clients set marketing_consent = false, consent_at = null, consent_source = null
            where id = ${chat.clientId}`,
      );
      expect(await code(open())).toBe("NO_CONSENT");

      // No phone reaches the journal.
      const journal = await rows<{ entry: string }>(
        tx,
        sql`select concat(summary_ru, diff::text) as entry from audit_events where entity_id = ${chat.messageId}`,
      );
      expect(journal.length).toBeGreaterThan(0);
      for (const { entry } of journal) expect(entry).not.toMatch(/55\d{10}/);
    });
  });

  it("a client's phone cannot be removed, only changed, so a chat always has a number (C-27)", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { yes } = await clientsByConsent(tx);
      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "VERAO", clientIds: [yes[0]!.id] }, NOW),
      );
      const chat = batch.chats[0]!;
      for (const [phone, sqlState] of [
        [null, "23502"],
        ["", "23514"],
      ] as const)
        await expect(
          asOwner(tx, () =>
            tx.transaction((inner) =>
              inner.execute(sql`update clients set phone_e164 = ${phone} where id = ${chat.clientId}`),
            ),
          ),
        ).rejects.toMatchObject({ cause: { code: sqlState } });
      const opened = await as(tx, manager, (inner, audit) =>
        openMailingChat(inner, audit, manager, chat.messageId, NOW),
      );
      expect(opened.waLink).toMatch(/^https:\/\/wa\.me\/55\d+\?text=/);
    });
  });

  it("erasing a client takes the text and the phone out of all their messages, and only theirs (C-27)", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { yes } = await clientsByConsent(tx);
      expect(yes.length).toBeGreaterThan(1);
      const batch = await as(tx, manager, (inner, audit) =>
        prepareMailing(
          inner,
          audit,
          manager,
          { templateCode: "VERAO", clientIds: yes.map((c) => c.id) },
          NOW,
        ),
      );
      const [erased, kept] = [batch.chats[0]!, batch.chats[1]!];
      const open = () =>
        as(tx, manager, (inner, audit) => openMailingChat(inner, audit, manager, erased.messageId, NOW));
      // One opened marketing chat and one service message already sent.
      await open();
      await rows(
        tx,
        sql`insert into message_queue (client_id, kind, rendered_text, wa_link, status, opened_at, sent_marked_at)
            values (${erased.clientId}, 'service', 'Olá!', 'https://wa.me/5547900000000?text=Ol%C3%A1', 'sent_marked', now(), now())
            returning id`,
      );
      const messagesOf = (clientId: string) =>
        rows<{ kind: string; status: string; rendered_text: string; wa_link: string }>(
          tx,
          sql`select kind, status, rendered_text, wa_link from message_queue where client_id = ${clientId} order by id`,
        );
      const keptBefore = await messagesOf(kept.clientId);
      const before = await messagesOf(erased.clientId);
      expect(before.length).toBeGreaterThanOrEqual(2);

      // As the app's own role; the trigger does not depend on who erases.
      await setRowScope(tx, rowScopeOf({ role: "manager", personId: manager }));
      await tx.execute(sql`update clients set deleted_at = now() where id = ${erased.clientId}`);

      expect(await messagesOf(erased.clientId)).toEqual(
        before.map((m) => ({ ...m, rendered_text: ERASED_MESSAGE.text, wa_link: ERASED_MESSAGE.waLink })),
      );
      expect(await messagesOf(kept.clientId)).toEqual(keptBefore);
      expect(await code(open())).toBe("NO_CONSENT");
      expect((await loadLatestBatch(tx, NOW)).map((c) => c.clientId)).not.toContain(erased.clientId);

      // Even if the deletion is taken back by hand, the emptied chat is not opened.
      await rows(tx, sql`update clients set deleted_at = null where id = ${erased.clientId} returning id`);
      expect(await code(open())).toBe("NO_CONSENT");
    });
  });

  it("leaves out a client who got the same template marked as sent in the last 30 days", async () => {
    await inWorld(async (tx) => {
      const manager = await personOf(tx, "manager");
      const { yes } = await clientsByConsent(tx);
      const ids = yes.map((c) => c.id);
      const first = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "INDICA", clientIds: ids }, NOW),
      );
      const done = first.chats[0]!;
      await as(tx, manager, (inner, audit) => openMailingChat(inner, audit, manager, done.messageId, NOW));
      await as(tx, manager, (inner, audit) => markMailingSent(inner, audit, manager, done.messageId, NOW));

      const later = new Date(NOW.getTime() + 60_000);
      const second = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "INDICA", clientIds: ids }, later),
      );
      expect(second.skippedRecent).toBe(1);
      expect(second.chats.map((c) => c.clientId)).not.toContain(done.clientId);
      expect(second.chats).toHaveLength(first.chats.length - 1);
      // The screen shows the newest press only.
      const shown = await loadLatestBatch(tx, later);
      expect(shown.map((c) => c.messageId).sort()).toEqual(second.chats.map((c) => c.messageId).sort());

      // Another template is not a repeat; 31 days on, the same one is not either.
      const other = await as(tx, manager, (inner, audit) =>
        prepareMailing(inner, audit, manager, { templateCode: "VERAO", clientIds: [done.clientId] }, later),
      );
      expect(other.chats).toHaveLength(1);
      const monthOn = new Date(NOW.getTime() + 31 * 86_400_000);
      const after = await as(tx, manager, (inner, audit) =>
        prepareMailing(
          inner,
          audit,
          manager,
          { templateCode: "INDICA", clientIds: [done.clientId] },
          monthOn,
        ),
      );
      expect(after.chats).toHaveLength(1);
    });
  });

  it("refuses an installer, an unknown or service template and too many chats, writing nothing", async () => {
    await inWorld(async (tx) => {
      const installer = await personOf(tx, "installer");
      const manager = await personOf(tx, "manager");
      const { yes } = await clientsByConsent(tx);
      const before = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_queue`);

      expect(
        await code(
          as(tx, installer, (inner, audit) =>
            prepareMailing(inner, audit, installer, { templateCode: "VERAO", clientIds: [yes[0]!.id] }),
          ),
        ),
      ).toBe("FORBIDDEN");
      for (const templateCode of ["NOPE", "RETORNO"])
        expect(
          await code(
            as(tx, manager, (inner, audit) =>
              prepareMailing(inner, audit, manager, { templateCode, clientIds: [yes[0]!.id] }),
            ),
          ),
        ).toBe("TEMPLATE_NOT_FOUND");
      const tooMany = Array.from(
        { length: MAX_BATCH + 1 },
        (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, "0")}`,
      );
      expect(
        await code(
          as(tx, manager, (inner, audit) =>
            prepareMailing(inner, audit, manager, { templateCode: "VERAO", clientIds: tooMany }),
          ),
        ),
      ).toBe("TOO_MANY");
      expect(
        await code(
          as(tx, manager, (inner, audit) =>
            openMailingChat(inner, audit, manager, "00000000-0000-7000-8000-000000000000"),
          ),
        ),
      ).toBe("NOT_FOUND");

      const after = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_queue`);
      expect(after).toEqual(before);
    });
  });
});
