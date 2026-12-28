import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Role } from "@/demo/types";
import { defaultMeasurementTemplates } from "@/lib/measurements";
import { rowScopeOf, setRowScope, systemScope, withRowScope, type RowScope } from "@/server/access/rows";
import type { AuditContext, DbExecutor } from "@/server/audit";
import { loadInstallerDay } from "@/server/installer/day";
import { JobFlowError } from "@/server/installer/errors";
import { MeasurementError } from "@/server/measurements/errors";
import {
  addMeasurementPhoto,
  MAX_SETS,
  MAX_VALUE_PHOTOS,
  openMeasurementPhoto,
  readOrderMeasurements,
  saveMeasurements,
  type MeasurementInput,
} from "@/server/measurements/service";
import { asOwner, inWorld, photoStorage, preparedPhoto, readyToFinish, run } from "../installer/world";

// C-06 on a real PostgreSQL, as the app role with row-level security: an installer measures on
// their own started job through the server service only; the owner, the manager and the installers
// of the order read the sets, nobody else; the journal has the values but no free text.

const contextOf = (personId: string): AuditContext => ({
  actorType: "user",
  actorId: personId,
  actorRole: "installer",
  channel: "phone",
});

const save = (tx: DbExecutor, personId: string, jobId: string, input: MeasurementInput, now?: Date) =>
  saveMeasurements(tx, contextOf(personId), { personId }, jobId, input, now);

const photoOf = (tx: DbExecutor, personId: string, jobId: string, setId: string, field: string) =>
  addMeasurementPhoto(
    tx,
    photoStorage,
    contextOf(personId),
    { personId },
    jobId,
    { setId, field },
    preparedPhoto,
  );

const value = (field: string, valueMm: number, note: string | null = null) => ({
  field,
  valueMm,
  unit: "cm" as const,
  note,
});

const curtain = (over: Partial<MeasurementInput> = {}): MeasurementInput => ({
  setId: randomUUID(),
  jobType: "curtains_blinds",
  place: "Sala, janela 1",
  values: [value("largura-do-vao", 1850), value("altura-do-vao", 2400, "Parede de gesso")],
  ...over,
});

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof MeasurementError || error instanceof JobFlowError) return error.code;
    throw error;
  }
}

/** The PostgreSQL error code of `fn` under `scope` (in a savepoint), or null. */
async function pgCodeOf(tx: DbExecutor, scope: RowScope, statement: ReturnType<typeof sql>) {
  try {
    await tx.transaction(async (inner) => {
      await setRowScope(inner, scope);
      await inner.execute(statement);
    });
    return null;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code ?? "unknown";
  }
}

const addPerson = (tx: DbExecutor, role: Role) =>
  asOwner(tx, async () => {
    // The scope of an earlier read outlives its savepoint, and only the server or the owner adds people.
    await setRowScope(tx, systemScope);
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into users (name, email, role, status) values (${`Pessoa ${role}`}, ${`${role}.c06@test.example`}, ${role}::user_role, 'active') returning id`,
    );
    return rows[0].id;
  });

const journal = (tx: DbExecutor, setId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ action: string; channel: string; summary_ru: string; diff: unknown }>(
      sql`select action, channel, summary_ru, diff from audit_events where entity_type = 'measurement_set' and entity_id = ${setId} order by seq`,
    );
    return rows;
  });

describe("measurements on a job (C-06)", () => {
  it("saves a set on the person's started job with the template's names, the time and the journal", async () => {
    await inWorld(async (tx, w) => {
      const input = curtain();
      expect(await codeOf(save(tx, w.installerA, w.jobA, input))).toBe("NOT_STARTED");
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const now = new Date();
      const set = await save(tx, w.installerA, w.jobA, input, now);
      expect(set).toMatchObject({
        id: input.setId,
        orderId: w.orderA,
        jobId: w.jobA,
        jobType: "curtains_blinds",
        place: "Sala, janela 1",
        takenBy: { id: w.installerA },
        takenAt: now.toISOString(),
      });
      const [width, height] = defaultMeasurementTemplates.curtains_blinds;
      expect(set.values).toEqual([
        {
          field: "largura-do-vao",
          labelRu: width.labelRu,
          labelPt: width.labelPt,
          valueMm: 1850,
          unit: "cm",
          note: null,
          photoFileId: null,
        },
        {
          field: "altura-do-vao",
          labelRu: height.labelRu,
          labelPt: height.labelPt,
          valueMm: 2400,
          unit: "cm",
          note: "Parede de gesso",
          photoFileId: null,
        },
      ]);

      const entries = await journal(tx, input.setId);
      expect(entries.map((e) => `${e.action}/${e.channel}`)).toEqual(["create/phone"]);
      expect(JSON.stringify(entries[0].diff)).toContain("1850");
      // Free text about the client's home stays out of the journal (LGPD).
      const written = JSON.stringify(entries);
      expect(written).not.toContain("janela 1");
      expect(written).not.toContain("gesso");
    });
  });

  it("adds and corrects fields of the same set, and writes nothing for a repeated save", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      const first = await save(tx, w.installerA, w.jobA, input);
      expect(await save(tx, w.installerA, w.jobA, input)).toEqual(first);
      expect(await journal(tx, input.setId)).toHaveLength(1);

      const next = await save(tx, w.installerA, w.jobA, {
        ...input,
        values: [value("largura-do-vao", 1860), value("piso-ao-teto", 2600)],
      });
      expect(next.values.map((v) => [v.field, v.valueMm])).toEqual([
        ["largura-do-vao", 1860],
        ["altura-do-vao", 2400],
        ["piso-ao-teto", 2600],
      ]);
      const entries = await journal(tx, input.setId);
      expect(entries.map((e) => e.action)).toEqual(["create", "update"]);
      expect(entries[1].diff).toEqual({
        before: { "largura-do-vao": { mm: 1850, unit: "cm" } },
        after: { "largura-do-vao": { mm: 1860, unit: "cm" }, "piso-ao-teto": { mm: 2600, unit: "cm" } },
      });

      const moved = await save(tx, w.installerA, w.jobA, {
        ...input,
        place: "  ",
        values: [value("piso-ao-teto", 2600)],
      });
      expect(moved.place).toBeNull();
    });
  });

  it("keeps the names of the day when the owner changes the template, also in the middle of a set", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      const old = await save(tx, w.installerA, w.jobA, input);
      const templates = structuredClone(defaultMeasurementTemplates);
      templates.curtains_blinds.splice(0, 2, {
        key: "nova-medida",
        labelRu: "Новый размер",
        labelPt: "Nova medida",
        unit: "mm",
      });
      await asOwner(tx, () =>
        tx.execute(
          sql`insert into settings (key, value, effective_from) values ('measurements.templates', ${JSON.stringify(templates)}::jsonb, now() - interval '1 minute')`,
        ),
      );
      // A field the set holds can still be corrected; one it never had follows the new template.
      const corrected = await save(tx, w.installerA, w.jobA, {
        ...input,
        values: [value("largura-do-vao", 1900), value("nova-medida", 10)],
      });
      expect(corrected.values.find((v) => v.field === "largura-do-vao")).toEqual({
        ...old.values[0],
        valueMm: 1900,
      });
      expect(corrected.values.find((v) => v.field === "nova-medida")?.labelRu).toBe("Новый размер");
      expect(await codeOf(save(tx, w.installerA, w.jobA, curtain()))).toBe("UNKNOWN_FIELD");
    });
  });

  it("refuses another's job or set, a finished job, wrong input and a set too many", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      await run(tx, w.installerB, w.jobB, { type: "start" });
      const input = curtain();
      await save(tx, w.installerA, w.jobA, input);

      expect(await codeOf(save(tx, w.installerB, w.jobA, curtain()))).toBe("JOB_NOT_FOUND");
      // B names A's set on their own job: no such set, and A's stays as it was.
      expect(await codeOf(save(tx, w.installerB, w.jobB, input))).toBe("SET_NOT_FOUND");
      expect(await codeOf(photoOf(tx, w.installerB, w.jobB, input.setId, "largura-do-vao"))).toBe(
        "SET_NOT_FOUND",
      );
      const manager = await addPerson(tx, "manager");
      expect(await codeOf(save(tx, manager, w.jobA, curtain()))).toBe("FORBIDDEN");

      for (const wrong of [
        { ...curtain(), setId: "1" },
        curtain({ values: [] }),
        curtain({ values: [value("largura-do-vao", 10.5)] }),
        curtain({ values: [value("largura-do-vao", -1)] }),
        curtain({ values: [value("largura-do-vao", 100_001)] }),
        curtain({ values: [value("largura-do-vao", 1), value("largura-do-vao", 2)] }),
        curtain({ place: "x".repeat(81) }),
        { ...input, jobType: "tv_mount" as const, values: [value("largura-da-parede", 1)] },
      ])
        expect(await codeOf(save(tx, w.installerA, w.jobA, wrong))).toBe("INVALID_INPUT");
      expect(await codeOf(save(tx, w.installerA, w.jobA, curtain({ values: [value("cor", 1)] })))).toBe(
        "UNKNOWN_FIELD",
      );

      await asOwner(tx, () =>
        tx.execute(
          sql`insert into measurement_sets (order_id, job_id, job_type, taken_by, taken_at)
              select ${w.orderB}, ${w.jobB}, 'tv_mount', ${w.installerB}, now() from generate_series(1, ${MAX_SETS}::int)`,
        ),
      );
      expect(await codeOf(save(tx, w.installerB, w.jobB, curtain()))).toBe("TOO_MANY_SETS");
    });
  });

  it("closes the record at Finish", async () => {
    await inWorld(async (tx, w) => {
      await readyToFinish(tx, w.installerA, w.jobA);
      const input = curtain();
      await save(tx, w.installerA, w.jobA, input);
      await run(tx, w.installerA, w.jobA, { type: "finish" });
      expect(
        await codeOf(save(tx, w.installerA, w.jobA, { ...input, values: [value("piso-ao-teto", 1)] })),
      ).toBe("ALREADY_FINISHED");
      expect(await codeOf(photoOf(tx, w.installerA, w.jobA, input.setId, "largura-do-vao"))).toBe(
        "ALREADY_FINISHED",
      );
    });
  });

  it("keeps a photo with its value and opens it only for those who read the order", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      await save(tx, w.installerA, w.jobA, input);
      expect(await codeOf(photoOf(tx, w.installerA, w.jobA, input.setId, "piso-ao-teto"))).toBe(
        "FIELD_NOT_FOUND",
      );
      const first = await photoOf(tx, w.installerA, w.jobA, input.setId, "largura-do-vao");
      const { set, fileId } = await photoOf(tx, w.installerA, w.jobA, input.setId, "largura-do-vao");
      expect(set.values[0].photoFileId).toBe(fileId);
      expect((await journal(tx, input.setId)).map((e) => e.action)).toEqual([
        "create",
        "photo_recorded",
        "photo_recorded",
      ]);
      // They are not the job's photos: Finish still asks for those.
      const job = await run(tx, w.installerA, w.jobA, { type: "check", item: "vacuum", checked: true });
      expect(job.job.photosAfter).toBe(0);

      const owner = await asOwner(
        tx,
        async () =>
          (await tx.execute<{ id: string }>(sql`select id from users where role = 'owner' limit 1`)).rows[0]
            .id,
      );
      const open = (role: Role, personId: string, order = w.orderA, file = fileId) =>
        openMeasurementPhoto(tx, photoStorage, { role, personId }, order, file);
      expect((await open("installer", w.installerA))?.mime).toBe("image/webp");
      expect(await open("owner", owner)).not.toBeNull();
      expect(await open("installer", w.installerB)).toBeNull();
      expect(await open("accountant", await addPerson(tx, "accountant"))).toBeNull();
      // Under another order, or the photo a newer one replaced: nothing.
      expect(await open("owner", owner, w.orderB)).toBeNull();
      expect(await open("owner", owner, w.orderA, first.fileId)).toBeNull();

      for (let i = 2; i < MAX_VALUE_PHOTOS; i += 1)
        await photoOf(tx, w.installerA, w.jobA, input.setId, "largura-do-vao");
      expect(await codeOf(photoOf(tx, w.installerA, w.jobA, input.setId, "largura-do-vao"))).toBe(
        "TOO_MANY_PHOTOS",
      );
    });
  });

  it("shows an order's sets to the office and its installers only, helpers too", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      await save(tx, w.installerA, w.jobA, input);
      const seen = async (role: Role, personId: string) =>
        (await readOrderMeasurements(tx, { role, personId }, w.orderA)).map((s) => s.id);
      // The database alone, without the service's own filter.
      const rows = (role: Role, personId: string) =>
        tx.transaction(async (inner) => {
          await setRowScope(inner, rowScopeOf({ role, personId }));
          const { rows } = await inner.execute<{ sets: number; vals: number }>(
            sql`select (select count(*)::int from measurement_sets) as sets, (select count(*)::int from measurements) as vals`,
          );
          return [rows[0].sets, rows[0].vals];
        });

      for (const role of ["owner", "manager"] as const) {
        const id = await addPerson(tx, role);
        expect(await seen(role, id), role).toEqual([input.setId]);
        expect(await rows(role, id), role).toEqual([1, 2]);
      }
      for (const role of ["accountant", "contractor"] as const) {
        const id = await addPerson(tx, role);
        expect(await seen(role, id), role).toEqual([]);
        expect(await rows(role, id), role).toEqual([0, 0]);
      }
      expect(await seen("installer", w.installerA)).toEqual([input.setId]);
      expect(await rows("installer", w.installerA)).toEqual([1, 2]);
      expect(await seen("installer", w.installerB)).toEqual([]);
      expect(await rows("installer", w.installerB)).toEqual([0, 0]);

      // B joins the order as a helper (B1c) and now sees what A measured, but cannot write it.
      await asOwner(tx, async () => {
        await tx.execute(sql`update order_installers set share_bp = 6000 where order_id = ${w.orderA}`);
        await tx.execute(
          sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderA}, ${w.installerB}, 4000)`,
        );
      });
      expect(await seen("installer", w.installerB)).toEqual([input.setId]);
      expect(await rows("installer", w.installerB)).toEqual([1, 2]);
      expect(await codeOf(save(tx, w.installerB, w.jobA, input))).toBe("JOB_NOT_FOUND");

      // Taken off the order, B no longer reads them.
      await asOwner(tx, () =>
        tx.execute(
          sql`delete from order_installers where order_id = ${w.orderA} and user_id = ${w.installerB}`,
        ),
      );
      expect(await seen("installer", w.installerB)).toEqual([]);
      expect(await rows("installer", w.installerB)).toEqual([0, 0]);
    });
  });

  it("puts the sets of today's orders on the phone, and takes them away with the order (C-08)", async () => {
    await inWorld(async (tx, w) => {
      const phone = (personId: string) =>
        withRowScope(tx, rowScopeOf({ role: "installer", personId }), (scoped) =>
          loadInstallerDay(scoped, { personId, name: "Mestre" }, new Date()),
        ).then((day) => day.measurements);
      expect((await phone(w.installerA)).templates).toEqual(defaultMeasurementTemplates);
      expect((await phone(w.installerA)).byJob[w.jobA]).toEqual([]);

      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      const set = await save(tx, w.installerA, w.jobA, input);
      const { byJob } = await phone(w.installerA);
      expect(byJob[w.jobA]).toEqual([{ ...set, mine: true }]);
      expect(JSON.stringify(await phone(w.installerB))).not.toContain(input.setId);

      // A second visit of the same order by B: A's set is there to read, not to continue.
      await asOwner(tx, async () => {
        await tx.execute(sql`update order_installers set share_bp = 6000 where order_id = ${w.orderA}`);
        await tx.execute(
          sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderA}, ${w.installerB}, 4000)`,
        );
      });
      const visit = await asOwner(tx, () => w.addJob({ installer: w.installerB, orderId: w.orderA }));
      expect((await phone(w.installerB)).byJob[visit.jobId]).toEqual([{ ...set, mine: false }]);
      expect(await codeOf(save(tx, w.installerB, visit.jobId, input))).toBe("NOT_STARTED");

      // The visit goes to A and B is taken off the order, as «Сменить мастера» does: B gets none of it.
      await asOwner(tx, async () => {
        await tx.execute(sql`update jobs set installer_id = ${w.installerA} where id = ${visit.jobId}`);
        await tx.execute(
          sql`delete from order_installers where order_id = ${w.orderA} and user_id = ${w.installerB}`,
        );
      });
      expect(JSON.stringify(await phone(w.installerB))).not.toContain(input.setId);
    });
  });

  it("lets no installer write a row directly and nobody delete one", async () => {
    await inWorld(async (tx, w) => {
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const input = curtain();
      await save(tx, w.installerA, w.jobA, input);
      const installer = rowScopeOf({ role: "installer", personId: w.installerA });
      expect(
        await pgCodeOf(
          tx,
          installer,
          sql`insert into measurement_sets (order_id, job_id, job_type, taken_by, taken_at) values (${w.orderA}, ${w.jobA}, 'tv_mount', ${w.installerA}, now())`,
        ),
      ).toBe("42501");
      expect(
        await pgCodeOf(
          tx,
          installer,
          sql`insert into measurements (set_id, position, field, label_ru, label_pt, value_mm, unit) values (${input.setId}, 0, 'x', 'x', 'x', 1, 'mm')`,
        ),
      ).toBe("42501");
      // An update passes the policies on no row at all.
      const touched = await tx.transaction(async (inner) => {
        await setRowScope(inner, installer);
        const sets = await inner.execute(
          sql`update measurement_sets set taken_at = now() - interval '1 day'`,
        );
        const values = await inner.execute(sql`update measurements set value_mm = 1`);
        return [sets.rowCount, values.rowCount];
      });
      expect(touched).toEqual([0, 0]);
      for (const table of ["measurement_sets", "measurements"])
        expect(await pgCodeOf(tx, systemScope, sql.raw(`delete from ${table}`)), table).toBe("42501");
    });
  });

  it("ties a set to a job of its own order", async () => {
    await inWorld(async (tx, w) => {
      expect(
        await pgCodeOf(
          tx,
          systemScope,
          sql`insert into measurement_sets (order_id, job_id, job_type, taken_by, taken_at) values (${w.orderA}, ${w.jobB}, 'tv_mount', ${w.installerB}, now())`,
        ),
      ).toBe("23503");
      // One typed in the office has no job (C-10).
      expect(
        await pgCodeOf(
          tx,
          systemScope,
          sql`insert into measurement_sets (order_id, job_type, taken_by, taken_at) values (${w.orderA}, 'tv_mount', ${w.installerB}, now())`,
        ),
      ).toBeNull();
    });
  });
});
