import { sql } from "drizzle-orm";
import type { Role } from "@/demo/types";
import { withAudit, type AuditContext, type DbExecutor } from "@/server/audit";
import { eraseClient, type ClientErasureRequest } from "@/server/clients/erase";
import { asOwner } from "../installer/world";
import { PLANTED, plantSql } from "./plant";

// Shared by the tests of erasing a client (C-30): the planted client, and where a word of theirs is left.

export type Rows = Record<string, unknown>;
export const rows = async <T extends Rows>(tx: DbExecutor, query: ReturnType<typeof sql>) =>
  asOwner(tx, async () => (await tx.execute<T>(query)).rows);

export async function personOf(tx: DbExecutor, role: Role): Promise<string> {
  const [found] = await rows<{ id: string }>(
    tx,
    sql`select id from users where role = ${role} and status = 'active' order by email limit 1`,
  );
  if (found) return found.id;
  const [made] = await rows<{ id: string }>(
    tx,
    sql`insert into users (name, email, role, status) values ('Pessoa Teste', ${`${role}@test.example`}, ${role}, 'active') returning id`,
  );
  return made!.id;
}

export const contextOf = (actorId: string, actorRole: Role): AuditContext => ({
  actorType: "user",
  actorId,
  actorRole,
  channel: "web",
});

export const erase = (
  tx: DbExecutor,
  actorId: string,
  request: Partial<ClientErasureRequest> & { clientId: string },
  role: Role = "owner",
) =>
  withAudit(tx, contextOf(actorId, role), (inner, audit) =>
    eraseClient(inner, audit, actorId, { typedName: PLANTED.name, moneySettled: false, ...request }),
  );

/** Plants the marker words and returns the client's id. */
export async function planted(tx: DbExecutor): Promise<string> {
  await asOwner(tx, async () => {
    for (const statement of plantSql) await tx.execute(sql.raw(statement));
  });
  const [client] = await rows<{ id: string }>(tx, sql`select id from clients where name = ${PLANTED.name}`);
  return client!.id;
}

/** Tables that still hold a planted word anywhere in a row, the journal included. */
export async function leaks(tx: DbExecutor): Promise<string[]> {
  return asOwner(tx, async () => {
    const { rows: tables } = await tx.execute<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
    );
    const pattern = PLANTED.leaks.join("|");
    const found: string[] = [];
    for (const { name } of tables) {
      const { rows: hit } = await tx.execute(
        sql`select 1 from ${sql.identifier(name)} as r where r::text ~* ${pattern} limit 1`,
      );
      if (hit.length > 0) found.push(name);
    }
    return found;
  });
}

export const foldersOf = async (tx: DbExecutor, clientId: string) =>
  (
    await rows<{ file_prefixes: string[] }>(
      tx,
      sql`select file_prefixes from client_erasures where client_id = ${clientId}`,
    )
  )[0]!.file_prefixes;
