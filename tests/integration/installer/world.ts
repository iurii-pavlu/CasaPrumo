/**
 * Shared world of the installer integration tests (B-21a, B-23): the demo
 * seed plus one job for today of two installers, run as the app role
 * (casaprumo_app) with row-level security, always rolled back.
 */
import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll } from "vitest";
import * as schema from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import type { AuditContext, DbExecutor } from "@/server/audit";
import { JobFlowError } from "@/server/installer/errors";
import type { PhotoKind } from "@/features/installer/job-flow";
import { MemoryFileStorage } from "@/server/files";
import type { PreparedImage } from "@/server/files/images";
import { addJobPhoto } from "@/server/installer/photos";
import { runJobCommand, type JobCommand } from "@/server/installer/service";
import type { PixProvider } from "@/server/payments/types";
import { databaseUrl } from "../db/helpers";

const pool = new pg.Pool({ connectionString: databaseUrl(), max: 2 });
const db = drizzle({ client: pool, schema });
afterAll(() => pool.end());

export interface World {
  installerA: string;
  installerB: string;
  /** Today's job of A: order job_scheduled, R$ 450,00, one visit. */
  jobA: string;
  orderA: string;
  /** Today's job of B. */
  jobB: string;
  orderB: string;
  /** Adds a job (and its order unless one is given) owned by the installer. */
  addJob: (opts: {
    installer: string;
    orderId?: string;
    status?: string;
    amountCents?: number | null;
    scheduled?: string;
  }) => Promise<{ jobId: string; orderId: string }>;
}

export const run = (
  tx: DbExecutor,
  personId: string,
  jobId: string,
  command: JobCommand,
  now?: Date,
  pix?: PixProvider,
) => {
  const context: AuditContext = {
    actorType: "user",
    actorId: personId,
    actorRole: "installer",
    channel: "phone",
  };
  return runJobCommand(tx, context, { role: "installer", personId }, jobId, command, now, pix);
};

/** The S3 storage of these tests: in memory. */
export const photoStorage = new MemoryFileStorage();

/** A picture as `prepareImage` hands it over (the service never decodes it). */
export const preparedPhoto: PreparedImage = {
  bytes: Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4),
  mime: "image/webp",
  width: 4,
  height: 3,
};

/** Uploads one photo of the job as the installer (B-21b). */
export const photo = (
  tx: DbExecutor,
  personId: string,
  jobId: string,
  kind: PhotoKind = "after",
  now?: Date,
) =>
  addJobPhoto(
    tx,
    photoStorage,
    { actorType: "user", actorId: personId, actorRole: "installer", channel: "phone" },
    { personId },
    jobId,
    kind,
    preparedPhoto,
    now,
  );

/** A job made ready to finish: started, the whole checklist and two photos after the work. */
export async function readyToFinish(tx: DbExecutor, personId: string, jobId: string) {
  await run(tx, personId, jobId, { type: "start" });
  for (const item of ["vacuum", "floorProtection", "photos"] as const)
    await run(tx, personId, jobId, { type: "check", item, checked: true });
  await photo(tx, personId, jobId);
  await photo(tx, personId, jobId);
}

export async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof JobFlowError) return error.code;
    throw error;
  }
}

/** Seeds the demo plus two installers' jobs for today, then runs `fn` as the app role. Rolled back. */
export async function inWorld(fn: (tx: DbExecutor, world: World) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ list: string | null }>(
        sql`select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'`,
      );
      if (rows[0]?.list) await tx.execute(sql.raw(`truncate ${rows[0].list}`));
      await seedDemo(tx);
      // The demo's sprint ends on 24/01/2027 and a finished sprint stops counting (B-51b): these tests
      // record money and reviews today, so the sprint always holds today.
      await tx.execute(sql`update sprints set ends_on = greatest(ends_on, current_date + 30)`);
      // The demo leaves one job of its day running; these tests start from an idle installer.
      await tx.execute(
        sql`update jobs set finished_at = started_at + interval '2 hours' where started_at is not null and finished_at is null`,
      );

      const installerA = (
        await tx.execute<{ id: string }>(
          sql`select id from users where role = 'installer' and status = 'active' order by email limit 1`,
        )
      ).rows[0].id;
      const installerB = (
        await tx.execute<{ id: string }>(
          sql`insert into users (name, email, role, status) values ('Mestre Dois', 'mestre.dois@test.example', 'installer', 'active') returning id`,
        )
      ).rows[0].id;

      const addJob: World["addJob"] = async ({
        installer,
        orderId,
        status = "job_scheduled",
        amountCents = 45_000,
        scheduled = "now()",
      }) => {
        let order = orderId;
        if (!order) {
          order = (
            await tx.execute<{ id: string }>(
              sql`insert into orders (client_id, city_id, title, status, final_amount_cents)
                  select c.id, c.city_id, 'Cortina na sala', ${status}::order_status, ${amountCents}
                  from clients c where c.city_id is not null order by c.name limit 1
                  returning id`,
            )
          ).rows[0].id;
          await tx.execute(
            sql`insert into order_installers (order_id, user_id, share_bp) values (${order}, ${installer}, 10000)`,
          );
        }
        const jobId = (
          await tx.execute<{ id: string }>(
            sql`insert into jobs (order_id, installer_id, scheduled_at) values (${order}, ${installer}, ${sql.raw(scheduled)}) returning id`,
          )
        ).rows[0].id;
        return { jobId, orderId: order };
      };

      const a = await addJob({ installer: installerA });
      const b = await addJob({ installer: installerB });
      await tx.execute(sql`set local role casaprumo_app`);
      await fn(tx, {
        installerA,
        installerB,
        jobA: a.jobId,
        orderA: a.orderId,
        jobB: b.jobId,
        orderB: b.orderId,
        addJob,
      });
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}

/** As the owner login (outside row-level security) for checks. */
export async function asOwner<T>(tx: DbExecutor, fn: () => Promise<T>): Promise<T> {
  await tx.execute(sql`reset role`);
  try {
    return await fn();
  } finally {
    await tx.execute(sql`set local role casaprumo_app`);
  }
}

export const orderStatusOf = async (tx: DbExecutor, orderId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ status: string }>(
      sql`select status from orders where id = ${orderId}`,
    );
    return rows[0].status;
  });

export const journalOf = async (tx: DbExecutor, entityId: string) =>
  asOwner(tx, async () => {
    const { rows } = await tx.execute<{ section: string; action: string; channel: string }>(
      sql`select section, action, channel from audit_events where entity_id = ${entityId} order by seq`,
    );
    return rows.map((r) => `${r.section}/${r.action}/${r.channel}`);
  });
