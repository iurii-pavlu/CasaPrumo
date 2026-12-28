import { sql } from "drizzle-orm";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { AccessDenied } from "@/server/access/errors";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { loadInstallerDay } from "@/server/installer/day";
import { PhotoConsentError } from "@/server/photo-consent/errors";
import { requireMarketingPhoto } from "@/server/photo-consent/gate";
import { setPhotoConsent, type PhotoConsentInput } from "@/server/photo-consent/service";
import { exportPortfolioPhoto } from "@/server/portfolio/export";
import { dbRepositories } from "@/server/repositories/db";
import {
  asOwner,
  codeOf,
  inWorld,
  journalOf,
  photo,
  photoStorage,
  readyToFinish,
  run,
  type World,
} from "../installer/world";

// C-03 on a real PostgreSQL, as the app role with row-level security: the
// client's answer about the photos is recorded from the phone and in the
// order, nobody asked counts as «no», and no photo leaves the panel without
// a consent that stands at that moment and an `export` entry.

const consentCode = async (promise: Promise<unknown>): Promise<string | null> => {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof PhotoConsentError) return error.code;
    throw error;
  }
};

const contextOf = (actorId: string, actorRole: Role): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole,
  channel: "web",
});

interface Office {
  owner: string;
  manager: string;
  accountant: string;
}

async function officeOf(tx: DbExecutor): Promise<Office> {
  return asOwner(tx, async () => {
    const byRole = async (role: string) =>
      (
        await tx.execute<{ id: string }>(
          sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
        )
      ).rows[0].id;
    const manager = (
      await tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
      )
    ).rows[0].id;
    return { owner: await byRole("owner"), manager, accountant: await byRole("accountant") };
  });
}

const numberOf = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ number: number }>(
      sql`select number from orders where id = ${orderId}`,
    );
    return `#${String(rows[0].number).padStart(4, "0")}`;
  });

const storedConsent = (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ answer: string; via: string; recorded_by: string }>(
      sql`select answer, via, recorded_by from order_photo_consents where order_id = ${orderId}`,
    );
    return rows[0] ?? null;
  });

const answerInOffice = (
  tx: DbExecutor,
  actor: { id: string; role: Role },
  input: PhotoConsentInput,
): Promise<void> =>
  withAudit(tx, contextOf(actor.id, actor.role), (t, audit) => setPhotoConsent(t, audit, actor.id, input));

const exportsOf = (tx: DbExecutor) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ entity_id: string; summary_ru: string; section: string }>(
      sql`select entity_id, summary_ru, section from audit_events where action = 'export' and entity_type = 'portfolio_photo'
          and occurred_at >= transaction_timestamp() - interval '1 minute' order by seq`,
    );
    return rows;
  });

/** A finished job of A with one photo before and two after, stored as real pictures. */
async function finishedWork(tx: DbExecutor, w: World, answer?: "no" | "anonymous") {
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000);
  const { fileId: before } = await photo(tx, w.installerA, w.jobA, "before", at(0));
  await run(tx, w.installerA, w.jobA, { type: "start" });
  for (const item of ["vacuum", "floorProtection", "photos"] as const)
    await run(tx, w.installerA, w.jobA, { type: "check", item, checked: true });
  const { fileId: first } = await photo(tx, w.installerA, w.jobA, "after", at(1));
  const { fileId: second } = await photo(tx, w.installerA, w.jobA, "after", at(2));
  if (answer) await run(tx, w.installerA, w.jobA, { type: "photoConsent", answer });
  await run(tx, w.installerA, w.jobA, { type: "finish" });
  const picture = new Uint8Array(
    await sharp({ create: { width: 40, height: 30, channels: 3, background: "#8a6f52" } })
      .webp()
      .toBuffer(),
  );
  for (const [kind, id] of [
    ["before", before],
    ["after", first],
    ["after", second],
  ])
    await photoStorage.put(`jobs/${w.jobA}/${kind}/${id}.webp`, picture, "image/webp");
  return { before, first, second };
}

describe("the client's answer on the phone (C-03)", () => {
  it("is stored for the order on a tap, shown back, and journalled; Finish does not need it", async () => {
    await inWorld(async (tx, w) => {
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "photoConsent", answer: "anonymous" }))).toBe(
        "NOT_STARTED",
      );
      const started = await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(started.job.photoConsent).toBeNull();

      const yes = await run(tx, w.installerA, w.jobA, { type: "photoConsent", answer: "anonymous" });
      expect(yes.job.photoConsent).toBe("anonymous");
      expect(yes.job.status).toBe("running");
      expect(await storedConsent(tx, w.orderA)).toEqual({
        answer: "anonymous",
        via: "on_site",
        recorded_by: w.installerA,
      });
      // The same tap again writes nothing; every other step still shows the answer.
      const again = await run(tx, w.installerA, w.jobA, { type: "photoConsent", answer: "anonymous" });
      expect(again.repeated).toBe(true);
      const { job } = await photo(tx, w.installerA, w.jobA, "after");
      expect(job.photoConsent).toBe("anonymous");
      await run(tx, w.installerA, w.jobA, { type: "photoConsent", answer: "no" });
      expect((await storedConsent(tx, w.orderA))?.answer).toBe("no");
      expect(await journalOf(tx, w.orderA)).toEqual(["orders/update/phone", "orders/update/phone"]);

      const day = await withRowScope(tx, rowScopeOf({ role: "installer", personId: w.installerA }), (t) =>
        loadInstallerDay(t, { personId: w.installerA, name: "Mestre" }, new Date()),
      );
      expect(day.progress[w.jobA].photoConsent).toBe("no");
    });
  });

  it("refuses another installer's job and a finished one, and an unasked client stays unrecorded", async () => {
    await inWorld(async (tx, w) => {
      await readyToFinish(tx, w.installerA, w.jobA);
      expect(await codeOf(run(tx, w.installerB, w.jobA, { type: "photoConsent", answer: "anonymous" }))).toBe(
        "JOB_NOT_FOUND",
      );
      const finished = await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(finished.job.status).toBe("awaitingPayment");
      expect(finished.job.photoConsent).toBeNull();
      expect(await storedConsent(tx, w.orderA)).toBeNull();
      expect(await codeOf(run(tx, w.installerA, w.jobA, { type: "photoConsent", answer: "anonymous" }))).toBe(
        "ALREADY_FINISHED",
      );
    });
  });
});

describe("a «no» the client gave the office (C-03)", () => {
  it("is shown on the phone and stays, whatever the phone sends, until the office changes it", async () => {
    await inWorld(async (tx, w) => {
      const { owner, manager } = await officeOf(tx);
      const orderNumber = await numberOf(tx, w.orderA);
      const inOffice = (answer: "no" | "anonymous") =>
        answerInOffice(tx, { id: manager, role: "manager" }, { orderNumber, answer, via: "whatsapp" });
      const onPhone = (answer: "no" | "anonymous") =>
        run(tx, w.installerA, w.jobA, { type: "photoConsent", answer });
      const office = { answer: "no", via: "whatsapp", recorded_by: manager };

      await inOffice("no");
      const { job } = await run(tx, w.installerA, w.jobA, { type: "start" });
      expect(job).toMatchObject({ photoConsent: "no", photoConsentLocked: true });
      const day = await withRowScope(tx, rowScopeOf({ role: "installer", personId: w.installerA }), (t) =>
        loadInstallerDay(t, { personId: w.installerA, name: "Mestre" }, new Date()),
      );
      expect(day.progress[w.jobA]).toMatchObject({ photoConsent: "no", photoConsentLocked: true });

      expect(await codeOf(onPhone("anonymous"))).toBe("PHOTO_CONSENT_DECLINED");
      // A «no» on the phone keeps the office's record, so it opens no way to a «yes» either.
      expect((await onPhone("no")).repeated).toBe(true);
      expect(await codeOf(onPhone("anonymous"))).toBe("PHOTO_CONSENT_DECLINED");
      expect(await storedConsent(tx, w.orderA)).toEqual(office);
      expect(await journalOf(tx, w.orderA)).toEqual(["orders/update/web"]);

      // The office changes it; from a «yes» the installer may record that the client took it back.
      await answerInOffice(
        tx,
        { id: owner, role: "owner" },
        { orderNumber, answer: "anonymous", via: "phone" },
      );
      const back = await onPhone("no");
      expect(back.job.photoConsent).toBe("no");
      expect(back.job.photoConsentLocked).toBeUndefined();
      expect(await storedConsent(tx, w.orderA)).toMatchObject({ via: "on_site", recorded_by: w.installerA });
      // Their own «no» of the visit is theirs to correct.
      expect((await onPhone("anonymous")).job.photoConsent).toBe("anonymous");
    });
  });
});

describe("the client's answer in the order (C-03)", () => {
  it("is recorded by the owner and a manager, with how the client answered", async () => {
    await inWorld(async (tx, w) => {
      const { owner, manager } = await officeOf(tx);
      const orderNumber = await numberOf(tx, w.orderA);
      const yes = { orderNumber, answer: "anonymous", via: "whatsapp" } as const;
      await answerInOffice(tx, { id: manager, role: "manager" }, yes);
      expect(await storedConsent(tx, w.orderA)).toEqual({
        answer: "anonymous",
        via: "whatsapp",
        recorded_by: manager,
      });
      expect(await consentCode(answerInOffice(tx, { id: owner, role: "owner" }, yes))).toBe("UNCHANGED");
      await answerInOffice(tx, { id: owner, role: "owner" }, { ...yes, answer: "no", via: "phone" });
      expect(await storedConsent(tx, w.orderA)).toMatchObject({ answer: "no", recorded_by: owner });
      expect(await journalOf(tx, w.orderA)).toEqual(["orders/update/web", "orders/update/web"]);

      const forManager = await dbRepositories(
        tx,
        rowScopeOf({ role: "manager", personId: manager }),
      ).orders.load();
      expect(forManager.photoConsents?.[orderNumber]).toMatchObject({ answer: "no", via: "phone" });
    });
  });

  it("is refused to everyone else, for no such order, and as «on site»", async () => {
    await inWorld(async (tx, w) => {
      const { owner, accountant } = await officeOf(tx);
      const orderNumber = await numberOf(tx, w.orderA);
      const yes = { orderNumber, answer: "anonymous", via: "in_person" } as const;
      for (const [id, role] of [
        [accountant, "accountant"],
        [w.installerA, "installer"],
      ] as const)
        expect(await consentCode(answerInOffice(tx, { id, role }, yes)), role).toBe("FORBIDDEN");
      const ownerActor = { id: owner, role: "owner" } as const;
      expect(await consentCode(answerInOffice(tx, ownerActor, { ...yes, orderNumber: "#99999" }))).toBe(
        "ORDER_NOT_FOUND",
      );
      expect(
        await consentCode(
          answerInOffice(tx, ownerActor, { ...yes, via: "on_site" } as unknown as PhotoConsentInput),
        ),
      ).toBe("INVALID");
      expect(await storedConsent(tx, w.orderA)).toBeNull();
    });
  });

  it("is guarded in the database: who writes it, in whose name, and no delete", async () => {
    await inWorld(async (tx, w) => {
      const { owner, manager, accountant } = await officeOf(tx);
      const insertAs = (role: Role, personId: string, recordedBy = personId) =>
        tx
          .transaction(async (t) => {
            await setRowScope(t, rowScopeOf({ role, personId }));
            await t.execute(
              sql`insert into order_photo_consents (order_id, answer, via, answered_at, recorded_by)
                  values (${w.orderA}, 'anonymous', 'in_person', now(), ${recordedBy})`,
            );
          })
          .then(
            () => null,
            (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code,
          );
      expect(await insertAs("installer", w.installerA)).toBe("42501");
      expect(await insertAs("accountant", accountant)).toBe("42501");
      expect(await insertAs("manager", manager, owner)).toBe("42501");
      expect(await insertAs("manager", manager)).toBeNull();

      const seen = (role: Role, personId: string) =>
        withRowScope(tx, rowScopeOf({ role, personId }), async (t) => {
          const { rows } = await t.execute<{ n: number }>(
            sql`select count(*)::int as n from order_photo_consents`,
          );
          return rows[0].n;
        });
      expect(await seen("installer", w.installerA)).toBe(1);
      expect(await seen("installer", w.installerB)).toBe(0);
      expect(await seen("accountant", accountant)).toBe(0);
      expect(await seen("owner", owner)).toBe(1);

      const deleted = await tx
        .transaction(async (t) => {
          await setRowScope(t, systemScope);
          await t.execute(sql`delete from order_photo_consents`);
        })
        .then(
          () => null,
          (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code,
        );
      expect(deleted).toBe("42501");
    });
  });
});

describe("the gate and the portfolio (C-03)", () => {
  it("lists after-photos of consenting finished works only, and drops them when the client says no", async () => {
    await inWorld(async (tx, w) => {
      const { owner, manager, accountant } = await officeOf(tx);
      const { before, first, second } = await finishedWork(tx, w, "anonymous");
      const orderNumber = await numberOf(tx, w.orderA);
      const portfolio = (role: Role, personId: string) =>
        dbRepositories(tx, rowScopeOf({ role, personId })).portfolio.load();

      const shown = await portfolio("owner", owner);
      expect(shown.works).toHaveLength(1);
      expect(shown.works[0]).toMatchObject({ orderNumber, hasBefore: true });
      expect(shown.works[0].photos.map((p) => p.fileId)).toEqual([first, second]);
      expect(JSON.stringify(shown)).not.toContain(before);
      expect(shown.withoutConsent).toBe(0);
      expect((await portfolio("manager", manager)).works).toHaveLength(1);
      await expect(portfolio("accountant", accountant)).rejects.toBeInstanceOf(AccessDenied);
      await expect(portfolio("installer", w.installerA)).rejects.toBeInstanceOf(AccessDenied);

      await answerInOffice(tx, { id: owner, role: "owner" }, { orderNumber, answer: "no", via: "whatsapp" });
      expect(await portfolio("owner", owner)).toMatchObject({ works: [], withoutConsent: 1 });
    });
  });

  it("counts a finished work nobody was asked about as private", async () => {
    await inWorld(async (tx, w) => {
      const { owner } = await officeOf(tx);
      await finishedWork(tx, w);
      const data = await dbRepositories(tx, rowScopeOf({ role: "owner", personId: owner })).portfolio.load();
      expect(data).toMatchObject({ works: [], withoutConsent: 1 });
    });
  });

  it("lets a photo out only while the consent stands and nothing was deleted", async () => {
    await inWorld(async (tx, w) => {
      const { before, first } = await finishedWork(tx, w, "anonymous");
      const gate = () => withRowScope(tx, systemScope, (t) => requireMarketingPhoto(t, first));
      expect(await gate()).toMatchObject({ fileId: first, orderId: w.orderA, kind: "after", finished: true });
      // The consent covers both kinds; a caller that wants after-photos only says so.
      const afterOnly = (id: string) =>
        withRowScope(tx, systemScope, (t) => requireMarketingPhoto(t, id, { kind: "after" }));
      expect(await withRowScope(tx, systemScope, (t) => requireMarketingPhoto(t, before))).toMatchObject({
        kind: "before",
      });
      expect(await afterOnly(first)).toMatchObject({ fileId: first });
      expect(await consentCode(afterOnly(before))).toBe("PHOTO_NOT_FOUND");

      const without = async (change: ReturnType<typeof sql>, back: ReturnType<typeof sql>) => {
        await asOwner(tx, () => tx.execute(change));
        const code = await consentCode(gate());
        await asOwner(tx, () => tx.execute(back));
        return code;
      };
      expect(
        await without(
          sql`update files set exif_stripped = false where id = ${first}`,
          sql`update files set exif_stripped = true where id = ${first}`,
        ),
      ).toBe("NO_CONSENT");
      expect(
        await without(
          sql`update files set deleted_at = now() where id = ${first}`,
          sql`update files set deleted_at = null where id = ${first}`,
        ),
      ).toBe("NO_CONSENT");
      expect(await consentCode(withRowScope(tx, systemScope, (t) => requireMarketingPhoto(t, "nope")))).toBe(
        "PHOTO_NOT_FOUND",
      );
      // Last: an erased client (C-30) does not come back.
      await asOwner(tx, () =>
        tx.execute(
          sql`update clients set deleted_at = now() where id = (select client_id from orders where id = ${w.orderA})`,
        ),
      );
      expect(await consentCode(gate())).toBe("NO_CONSENT");
    });
  });

  it("downloads a JPEG without metadata or a client's name, for the owner alone, with an export entry", async () => {
    await inWorld(async (tx, w) => {
      const { owner, manager } = await officeOf(tx);
      const { before, second } = await finishedWork(tx, w, "anonymous");
      const orderNumber = await numberOf(tx, w.orderA);
      const take = (id: string, role: Role, fileId: string) =>
        exportPortfolioPhoto(tx, photoStorage, contextOf(id, role), id, fileId);

      const file = await take(owner, "owner", second);
      expect(file.fileName).toBe(`casa-prumo-obra-${orderNumber.slice(1)}-2.jpg`);
      const meta = await sharp(file.bytes).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.exif).toBeUndefined();
      const [entry, ...more] = await exportsOf(tx);
      expect(more).toEqual([]);
      expect(entry).toMatchObject({ entity_id: second, section: "marketing" });
      expect(entry.summary_ru).toContain(orderNumber);

      // A photo from before, a manager, and a photo whose client took the consent back: nothing leaves.
      expect(await consentCode(take(owner, "owner", before))).toBe("PHOTO_NOT_FOUND");
      expect(await consentCode(take(manager, "manager", second))).toBe("FORBIDDEN");
      await answerInOffice(
        tx,
        { id: manager, role: "manager" },
        { orderNumber, answer: "no", via: "whatsapp" },
      );
      expect(await consentCode(take(owner, "owner", second))).toBe("NO_CONSENT");
      expect(await exportsOf(tx)).toHaveLength(1);
    });
  });
});
