import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { describe, expect, it } from "vitest";
import { systemContext, withAudit, type AuditRecorder, type DbExecutor } from "@/server/audit";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments";
import { bookPix } from "@/server/payments/booking";
import {
  dispatchReviewRequests,
  markReviewReceived,
  maskReviewer,
  openReviewRequest,
  ReviewError,
  saveReviewRules,
} from "@/server/reviews/service";
import { asOwner, inWorld, readyToFinish, run, type World } from "../installer/world";

// B-26 on a real PostgreSQL, as the app role with row-level security: an order
// paid by Pix plans its review request for +2 h; the dispatch job prepares the
// message once it is due and a Google review link is set; the order's
// installer opens it in WhatsApp («Pedir avaliação»), the owner records the
// review that came back. Every write has its journal entry, without the
// client's name, phone or the text.

const LINK = "https://g.page/r/casa-prumo-exemplo/review";
const HOUR = 3_600_000;

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    )
  )[0]!.id;

const as = <T>(
  tx: DbExecutor,
  actorId: string,
  role: "owner" | "installer",
  work: (inner: DbExecutor, audit: AuditRecorder) => Promise<T>,
) => withAudit(tx, { actorType: "user", actorId, actorRole: role, channel: "web" }, work);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (error) {
    if (error instanceof ReviewError) return error.code;
    throw error;
  }
};

/** Finishes B's job and pays it by Pix through the bank mock; returns when the bank says it was paid. */
async function payB(tx: DbExecutor, w: World): Promise<Date> {
  const pix = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
  await readyToFinish(tx, w.installerB, w.jobB);
  await run(tx, w.installerB, w.jobB, { type: "finish" }, undefined, pix);
  const [charge] = await rows<{ txid: string }>(
    tx,
    sql`select txid from pix_charges where order_id = ${w.orderB} and status = 'active'`,
  );
  const { pix: received } = pix.simulatePayment({ txid: charge.txid, payerName: "Joana Silva" });
  const outcome = await bookPix(tx, systemContext("webhook"), received, {
    provider: "mock",
    source: "webhook",
  });
  expect(outcome).toMatchObject({ kind: "booked", orderStatus: "paid" });
  return received.paidAt;
}

const requestOf = (tx: DbExecutor, orderId: string) =>
  rows<{
    id: string;
    status: string;
    due_at: Date;
    message_id: string | null;
    sent_at: Date | null;
    rating: number | null;
    review_id: string | null;
  }>(
    tx,
    sql`select id, status, due_at, message_id, sent_at, rating, review_id from review_requests where order_id = ${orderId}`,
  ).then((r) => r[0]);

const reviewStatusOf = (tx: DbExecutor, orderId: string) =>
  rows<{ review_status: string }>(tx, sql`select review_status from orders where id = ${orderId}`).then(
    (r) => r[0]!.review_status,
  );

describe("review request after payment (B-26)", () => {
  it("is planned at payment, prepared when due, opened by the installer and received by the owner", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      const paidAt = await payB(tx, w);

      const planned = await requestOf(tx, w.orderB);
      expect(planned).toMatchObject({ status: "queued", message_id: null, sent_at: null });
      expect(new Date(planned!.due_at).getTime()).toBe(paidAt.getTime() + 2 * HOUR);

      // Not due yet: the job prepares nothing.
      const early = await dispatchReviewRequests(tx, systemContext("job"), new Date(paidAt.getTime() + HOUR));
      expect(early).toMatchObject({ prepared: 0, failed: 0 });
      // Due, but no Google link yet: it waits.
      const noLink = await dispatchReviewRequests(
        tx,
        systemContext("job"),
        new Date(paidAt.getTime() + 3 * HOUR),
      );
      expect(noLink.waitingForLink).toBeGreaterThanOrEqual(1);
      expect((await requestOf(tx, w.orderB))!.message_id).toBeNull();
      expect(
        await code(
          as(tx, w.installerB, "installer", (i, a) =>
            openReviewRequest(i, a, w.installerB, { jobId: w.jobB }),
          ),
        ),
      ).toBe("NO_LINK");

      await as(tx, owner, "owner", (i, a) =>
        saveReviewRules(i, a, owner, { delayMinutes: 120, googleReviewUrl: LINK }),
      );
      const done = await dispatchReviewRequests(
        tx,
        systemContext("job"),
        new Date(paidAt.getTime() + 3 * HOUR),
      );
      expect(done.prepared).toBeGreaterThanOrEqual(1);
      const prepared = await requestOf(tx, w.orderB);
      expect(prepared).toMatchObject({ status: "queued" });
      expect(prepared!.message_id).not.toBeNull();
      const [message] = await rows<{ status: string; rendered_text: string; wa_link: string }>(
        tx,
        sql`select status, rendered_text, wa_link from message_queue where id = ${prepared!.message_id}`,
      );
      expect(message.status).toBe("prepared");
      expect(message.rendered_text).toMatch(/^Olá, \S+! /);
      expect(message.rendered_text).toContain(LINK);
      expect(message.wa_link).toMatch(/^https:\/\/wa\.me\/\d{10,13}\?text=/);
      // A second run prepares it again: never.
      const again = await dispatchReviewRequests(
        tx,
        systemContext("job"),
        new Date(paidAt.getTime() + 4 * HOUR),
      );
      expect(again.prepared).toBe(0);

      // Another installer's job is not found; the order's installer opens the chat.
      expect(
        await code(
          as(tx, w.installerA, "installer", (i, a) =>
            openReviewRequest(i, a, w.installerA, { jobId: w.jobB }),
          ),
        ),
      ).toBe("NOT_FOUND");
      expect(
        await code(
          as(tx, w.installerA, "installer", (i, a) =>
            openReviewRequest(i, a, w.installerA, { orderId: w.orderB }),
          ),
        ),
      ).toBe("NOT_FOUND");
      const opened = await as(tx, w.installerB, "installer", (i, a) =>
        openReviewRequest(i, a, w.installerB, { jobId: w.jobB }),
      );
      expect(opened).toMatchObject({ messageId: prepared!.message_id, repeated: false });
      expect(opened.text).toContain(LINK);
      const sent = await requestOf(tx, w.orderB);
      expect(sent).toMatchObject({ status: "sent", message_id: prepared!.message_id });
      expect(sent!.sent_at).not.toBeNull();
      expect(await reviewStatusOf(tx, w.orderB)).toBe("sent");
      const [sentMessage] = await rows<{ status: string }>(
        tx,
        sql`select status from message_queue where id = ${opened.messageId}`,
      );
      expect(sentMessage.status).toBe("sent_marked");
      // A second tap opens the same chat; only the journal records it.
      const repeat = await as(tx, w.installerB, "installer", (i, a) =>
        openReviewRequest(i, a, w.installerB, { jobId: w.jobB }),
      );
      expect(repeat).toEqual({ ...opened, repeated: true });
      // The client's phone changed since (C-29): the chat opens on the new number, with the same text,
      // and the message log still says where the request went first.
      await rows(
        tx,
        sql`update clients set phone_e164 = '+5547900007777'
            where id = (select client_id from orders where id = ${w.orderB}) returning id`,
      );
      const moved = await as(tx, w.installerB, "installer", (i, a) =>
        openReviewRequest(i, a, w.installerB, { jobId: w.jobB }),
      );
      expect(moved).toEqual({
        ...opened,
        repeated: true,
        waLink: `https://wa.me/5547900007777?text=${encodeURIComponent(opened.text)}`,
      });
      const [logged] = await rows<{ wa_link: string }>(
        tx,
        sql`select wa_link from message_queue where id = ${opened.messageId}`,
      );
      expect(logged!.wa_link).toBe(opened.waLink);

      // The installer cannot record the review; the owner can, once, with 1–5 stars.
      expect(
        await code(
          as(tx, w.installerB, "installer", (i, a) => markReviewReceived(i, a, w.installerB, w.orderB, 5)),
        ),
      ).toBe("FORBIDDEN");
      expect(await code(as(tx, owner, "owner", (i, a) => markReviewReceived(i, a, owner, w.orderB, 6)))).toBe(
        "INVALID",
      );
      const received = await as(tx, owner, "owner", (i, a) => markReviewReceived(i, a, owner, w.orderB, 5));
      expect(received).toMatchObject({ rating: 5 });
      expect(await requestOf(tx, w.orderB)).toMatchObject({
        status: "received",
        rating: 5,
        review_id: received.reviewId,
      });
      expect(await reviewStatusOf(tx, w.orderB)).toBe("received");
      const [review] = await rows<{
        platform: string;
        rating: number;
        order_id: string;
        author_masked: string | null;
      }>(
        tx,
        sql`select platform, rating, order_id, author_masked from reviews where id = ${received.reviewId}`,
      );
      expect(review).toMatchObject({ platform: "google", rating: 5, order_id: w.orderB });
      expect(await code(as(tx, owner, "owner", (i, a) => markReviewReceived(i, a, owner, w.orderB, 4)))).toBe(
        "ALREADY_RECEIVED",
      );

      const journal = await rows<{ action: string; summary_ru: string; diff: unknown }>(
        tx,
        sql`select action, summary_ru, diff from audit_events where entity_type = 'review_request' and entity_id = ${planned!.id} order by seq`,
      );
      expect(journal.map((j) => j.action)).toEqual([
        "create",
        "send_prepared",
        "send_prepared",
        "send_prepared",
        // Opened again after the phone changed (C-29).
        "send_prepared",
        "update",
      ]);
      expect(journal[0]!.summary_ru).toMatch(
        /^Просьба об отзыве по заказу #\d{4} запланирована на \d\d\.\d\d \d\d:\d\d$/,
      );
      expect(journal[1]!.summary_ru).toMatch(/готова, ждёт отправки в WhatsApp$/);
      expect(journal[2]!.summary_ru).toMatch(/открыта в WhatsApp$/);
      expect(journal[3]!.summary_ru).toMatch(/снова открыта в WhatsApp$/);
      expect(journal[4]!.summary_ru).toMatch(/снова открыта в WhatsApp$/);
      expect(journal[5]!.summary_ru).toMatch(/получен: 5★$/);
      expect(JSON.stringify(journal)).not.toContain("Olá");
      expect(JSON.stringify(journal)).not.toContain("wa.me");
    });
  });

  it("opens before it is due, and refuses an order that is not paid or a review not asked yet", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await as(tx, owner, "owner", (i, a) =>
        saveReviewRules(i, a, owner, { delayMinutes: 120, googleReviewUrl: LINK }),
      );
      // A's order is not paid.
      expect(
        await code(as(tx, owner, "owner", (i, a) => openReviewRequest(i, a, owner, { orderId: w.orderA }))),
      ).toBe("NOT_PAID");
      await payB(tx, w);
      expect(await code(as(tx, owner, "owner", (i, a) => markReviewReceived(i, a, owner, w.orderB, 5)))).toBe(
        "NOT_SENT",
      );
      // The owner opens it right after the payment, without the job's message.
      const opened = await as(tx, owner, "owner", (i, a) =>
        openReviewRequest(i, a, owner, { orderId: w.orderB }),
      );
      expect(opened.repeated).toBe(false);
      expect(await requestOf(tx, w.orderB)).toMatchObject({ status: "sent", message_id: opened.messageId });
      // Due later: nothing to prepare for a request already sent.
      const later = await dispatchReviewRequests(tx, systemContext("job"), new Date(Date.now() + 3 * HOUR));
      expect((await requestOf(tx, w.orderB))!.message_id).toBe(opened.messageId);
      expect(later.failed).toBe(0);
    });
  });

  it("a broken setting never stops the payment; the job plans the request once it is fixed", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, version, effective_from)
              values ('reviews.request', '{"delayMinutes": "two hours"}'::jsonb, 1, now() - interval '1 minute')`,
        ),
      );
      await payB(tx, w);
      expect(await requestOf(tx, w.orderB)).toBeUndefined();
      const broken = await dispatchReviewRequests(tx, systemContext("job"));
      expect(broken.failed).toBeGreaterThanOrEqual(1);
      expect(await requestOf(tx, w.orderB)).toBeUndefined();

      await as(tx, owner, "owner", (i, a) =>
        saveReviewRules(i, a, owner, { delayMinutes: 30, googleReviewUrl: LINK }),
      );
      const fixed = await dispatchReviewRequests(tx, systemContext("job"));
      expect(fixed.queued).toBeGreaterThanOrEqual(1);
      expect(await requestOf(tx, w.orderB)).toMatchObject({ status: "queued" });
    });
  });

  it("only the owner saves the rules, and only a Google link", async () => {
    await inWorld(async (tx, w) => {
      const owner = await ownerOf(tx);
      expect(
        await code(
          as(tx, w.installerA, "installer", (i, a) =>
            saveReviewRules(i, a, w.installerA, { delayMinutes: 60, googleReviewUrl: LINK }),
          ),
        ),
      ).toBe("FORBIDDEN");
      const [manager] = await asOwner(tx, () =>
        tx
          .insert(schema.users)
          .values({ name: "Gerente Teste", email: "gerente-review@test.example", role: "manager" })
          .returning({ id: schema.users.id }),
      );
      expect(
        await code(
          withAudit(
            tx,
            { actorType: "user", actorId: manager.id, actorRole: "manager", channel: "web" },
            (i, a) => saveReviewRules(i, a, manager.id, { delayMinutes: 60, googleReviewUrl: LINK }),
          ),
        ),
      ).toBe("FORBIDDEN");
      for (const bad of [
        "http://g.page/r/x/review",
        "https://sites.google.com/view/avaliacao",
        "https://g.page.evil.example/r",
        "https://example.com/review",
      ])
        expect(
          await code(
            as(tx, owner, "owner", (i, a) =>
              saveReviewRules(i, a, owner, { delayMinutes: 60, googleReviewUrl: bad }),
            ),
          ),
        ).toBe("INVALID");
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            saveReviewRules(i, a, owner, { delayMinutes: 2000, googleReviewUrl: LINK }),
          ),
        ),
      ).toBe("INVALID");
      await as(tx, owner, "owner", (i, a) =>
        saveReviewRules(i, a, owner, { delayMinutes: 90, googleReviewUrl: LINK }),
      );
      expect(
        await code(
          as(tx, owner, "owner", (i, a) =>
            saveReviewRules(i, a, owner, { delayMinutes: 90, googleReviewUrl: LINK }),
          ),
        ),
      ).toBe("UNCHANGED");
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'setting' and entity_id = 'reviews.request' order by seq desc limit 1`,
      );
      expect(entry!.summary_ru).toBe(
        "Просьба об отзыве: через 120 → 90 мин после оплаты; ссылка на отзыв в Google задана",
      );
    });
  });

  it("masks the reviewer as Google shows one", () => {
    expect(maskReviewer("Fernanda Souza Lima")).toBe("Fernanda L.");
    expect(maskReviewer("Beatriz")).toBe("Beatriz");
    expect(maskReviewer("  ")).toBe("");
  });
});
