import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { defaultMeasurementTemplates, type MeasurementTemplates } from "@/lib/measurements";
import { auditContextFromRequest, withAudit, type DbExecutor } from "@/server/audit";
import {
  loadMeasurementTemplates,
  MEASUREMENT_TEMPLATES_KEY,
  MeasurementTemplatesError,
  saveMeasurementTemplates,
} from "@/server/settings/measurement-templates";
import { databaseUrl } from "../db/helpers";

// C-06 on a real PostgreSQL, as the app role: the owner's templates are saved as versions of
// `measurements.templates` with a journal entry; a manager, a list outside the limits, an old form
// and an unchanged list are refused with nothing written.

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

async function seeded(fn: (tx: DbExecutor, p: { owner: string; manager: string }) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      const owner = await tx.execute<{ id: string }>(sql`select id from users where role = 'owner' limit 1`);
      const manager = await tx.execute<{ id: string }>(
        sql`insert into users (name, email, role, status) values ('Gerente Teste', 'gerente@test.example', 'manager', 'active') returning id`,
      );
      await tx.execute(sql`set local role casaprumo_app`);
      await fn(tx, { owner: owner.rows[0].id, manager: manager.rows[0].id });
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

const save = (
  tx: DbExecutor,
  actorId: string,
  role: "owner" | "manager",
  next: MeasurementTemplates,
  expectedVersion: number,
) =>
  withAudit(
    tx,
    auditContextFromRequest(new Headers({ "user-agent": "vitest" }), {
      actorType: "user",
      actorId,
      actorRole: role,
    }),
    (inner, audit) => saveMeasurementTemplates(inner, audit, actorId, next, expectedVersion),
  );

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof MeasurementTemplatesError) return error.code;
    throw error;
  }
}

const versions = async (tx: DbExecutor) =>
  (
    await tx
      .select({ version: schema.settings.version, createdBy: schema.settings.createdBy })
      .from(schema.settings)
      .where(eq(schema.settings.key, MEASUREMENT_TEMPLATES_KEY))
      .orderBy(schema.settings.version)
  ).map((r) => ({ ...r }));

const changed = (): MeasurementTemplates => {
  const next = structuredClone(defaultMeasurementTemplates) as MeasurementTemplates;
  const [first, second, ...rest] = next.tv_mount;
  next.tv_mount = [second, { ...first, labelRu: "Вся стена", unit: "m" }, ...rest.slice(0, -1)];
  next.furniture_assembly.push({
    key: "altura-da-janela",
    labelRu: "Высота подоконника",
    labelPt: "Altura da janela",
    unit: "cm",
  });
  return next;
};

describe("measurement templates (C-06)", () => {
  it("gives the starting list until the owner saves, then each save is a version with its entry", () =>
    seeded(async (tx, p) => {
      expect(await loadMeasurementTemplates(tx, new Date())).toEqual({
        templates: defaultMeasurementTemplates,
        version: 0,
      });

      const next = changed();
      await save(tx, p.owner, "owner", next, 0);
      expect(await loadMeasurementTemplates(tx, new Date(Date.now() + 1000))).toEqual({
        templates: next,
        version: 1,
      });

      const entry = await tx.execute<{ section: string; action: string; summary_ru: string }>(
        sql`select section, action, summary_ru from audit_events where entity_id = ${MEASUREMENT_TEMPLATES_KEY} order by seq desc limit 1`,
      );
      expect(entry.rows[0]).toMatchObject({ section: "settings", action: "create" });
      const summary = entry.rows[0].summary_ru;
      expect(summary).toContain("крепление ТВ: ");
      expect(summary).toContain("«Ширина стены» → «Вся стена»");
      expect(summary).toContain("«Вся стена»: см → м");
      expect(summary).toContain("убрано «От розетки до центра экрана»");
      expect(summary).toContain("изменён порядок полей");
      expect(summary).toContain("сборка мебели: добавлено «Высота подоконника» (см)");
      expect(summary).not.toContain("шторы");

      const third = structuredClone(next);
      third.curtains_blinds.pop();
      await save(tx, p.owner, "owner", third, 1);
      expect(await versions(tx)).toEqual([
        { version: 1, createdBy: p.owner },
        { version: 2, createdBy: p.owner },
      ]);
    }));

  it("refuses a manager, an old form, an unchanged list and a list outside the limits", () =>
    seeded(async (tx, p) => {
      expect(await codeOf(save(tx, p.manager, "manager", changed(), 0))).toBe("FORBIDDEN");
      expect(await codeOf(save(tx, p.owner, "owner", defaultMeasurementTemplates, 0))).toBe("UNCHANGED");

      const empty = { ...changed(), tv_mount: [] };
      expect(await codeOf(save(tx, p.owner, "owner", empty, 0))).toBe("INVALID");
      const twice = changed();
      twice.tv_mount.push({ ...twice.tv_mount[0] });
      expect(await codeOf(save(tx, p.owner, "owner", twice, 0))).toBe("INVALID");
      const nameless = changed();
      nameless.tv_mount[0] = { ...nameless.tv_mount[0], labelPt: " " };
      expect(await codeOf(save(tx, p.owner, "owner", nameless, 0))).toBe("INVALID");
      expect(await versions(tx)).toEqual([]);

      await save(tx, p.owner, "owner", changed(), 0);
      expect(await codeOf(save(tx, p.owner, "owner", defaultMeasurementTemplates, 0))).toBe("STALE");
      expect(await versions(tx)).toHaveLength(1);
    }));

  it("stops on a stored list that does not parse instead of showing the starting one", () =>
    seeded(async (tx) => {
      await tx.execute(sql`reset role`);
      await tx.execute(
        sql`insert into settings (key, value) values (${MEASUREMENT_TEMPLATES_KEY}, '{"tv_mount": []}'::jsonb)`,
      );
      expect(await codeOf(loadMeasurementTemplates(tx, new Date(Date.now() + 1000)))).toBe(
        "SETTINGS_INVALID",
      );
    }));
});
