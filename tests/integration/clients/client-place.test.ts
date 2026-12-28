import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ClientPlace } from "@/features/orders/client-place";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { withAudit, type DbExecutor } from "@/server/audit";
import { ClientPlaceError, saveClientPlace } from "@/server/clients/place";
import { loadInstallerDay } from "@/server/installer/day";
import { asOwner, inWorld, type World } from "../installer/world";

// MAP-1 on a real PostgreSQL, as the app role with row-level security: the
// owner or a manager enters where a client is; the installer of that client's
// order reads it and another installer does not; the journal never holds the
// address; erasing the client takes the point away in the database itself.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

type Staff = "manager" | "accountant" | "contractor";

const person = async (tx: DbExecutor, role: Staff, status = "active") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status)
          values ('Pessoa Teste', ${`map1-${role}-${status}@test.example`}, ${role}, ${status}) returning id`,
    )
  )[0]!.id;

const ownerOf = async (tx: DbExecutor) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from users where role = 'owner' and status = 'active' limit 1`,
    )
  )[0]!.id;

interface ClientRow extends Record<string, unknown> {
  id: string;
  name: string;
  address: string | null;
  condo: string | null;
  district: string | null;
  access_status: string | null;
  place_lat: number | null;
  place_lng: number | null;
  updated_at: Date;
}

const columns = sql.raw(
  "c.id, c.name, c.address, c.condo, c.district, c.access_status, c.place_lat, c.place_lng, c.updated_at",
);
const clientOf = async (tx: DbExecutor, id: string) =>
  (await rows<ClientRow>(tx, sql`select ${columns} from clients c where c.id = ${id}`))[0]!;
const versionOf = (c: ClientRow) => new Date(c.updated_at).toISOString();

/** The clients of the two installers' orders: the world gives both the same one, so B's gets another. */
async function twoClients(tx: DbExecutor, w: World): Promise<{ a: ClientRow; b: ClientRow }> {
  await rows(
    tx,
    sql`update orders set client_id =
          (select id from clients where id <> orders.client_id order by name desc limit 1)
        where id = ${w.orderB} returning id`,
  );
  const of = async (orderId: string) =>
    (
      await rows<ClientRow>(
        tx,
        sql`select ${columns} from clients c join orders o on o.client_id = c.id where o.id = ${orderId}`,
      )
    )[0]!;
  return { a: await of(w.orderA), b: await of(w.orderB) };
}

const place: ClientPlace = {
  address: "Rua Teste das Palmeiras, 77",
  condo: "Ed. Modelo, apto 501",
  district: "Centro",
  accessStatus: "pending",
  point: { lat: -26.991234, lng: -48.634321 },
};

const save = (
  tx: DbExecutor,
  actorId: string,
  client: ClientRow,
  input: Partial<Record<keyof ClientPlace, unknown>> = {},
  version = versionOf(client),
  now?: Date,
) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, (inner, audit) =>
    saveClientPlace(
      inner,
      audit,
      actorId,
      { clientId: client.id, version, place: { ...place, ...input } as never },
      now,
    ),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ClientPlaceError) return error.code;
    throw error;
  }
};

const journalOf = (tx: DbExecutor, clientId: string) =>
  rows<{ action: string; section: string; summary_ru: string; diff: unknown }>(
    tx,
    sql`select action, section, summary_ru, diff from audit_events
        where entity_type = 'client' and entity_id = ${clientId} order by seq`,
  );

const dayOf = (tx: DbExecutor, installer: string) =>
  withRowScope(tx, rowScopeOf({ role: "installer", personId: installer }), (scoped) =>
    loadInstallerDay(scoped, { personId: installer, name: "Mestre" }, new Date()),
  );

describe("where a client is (MAP-1)", () => {
  it("a manager and the owner save it; the journal names the fields, never the address", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      const manager = await person(tx, "manager");
      const first = await save(tx, manager, a, { address: "  Rua Teste das  Palmeiras, 77 " });
      const saved = await clientOf(tx, a.id);
      expect(saved).toMatchObject({
        name: a.name,
        address: place.address,
        condo: place.condo,
        district: place.district,
        access_status: "pending",
        place_lat: place.point!.lat,
        place_lng: place.point!.lng,
      });
      expect(first.version).toBe(versionOf(saved));

      const owner = await ownerOf(tx);
      await save(tx, owner, saved, { accessStatus: "cleared", point: null });
      expect(await clientOf(tx, a.id)).toMatchObject({
        address: place.address,
        access_status: "cleared",
        place_lat: null,
        place_lng: null,
      });

      const journal = await journalOf(tx, a.id);
      expect(journal).toHaveLength(2);
      expect(journal[1]).toMatchObject({
        section: "orders",
        action: "update",
        summary_ru: "Адрес клиента изменён: проход, точка на карте (не согласован → согласован)",
        diff: {
          before: { accessStatus: "pending" },
          after: { accessStatus: "cleared", changedFields: ["accessStatus", "point"] },
        },
      });
      const text = JSON.stringify(journal);
      for (const secret of ["Palmeiras", "Modelo", "Centro", "26.99", "48.63", a.name])
        expect(text).not.toContain(secret);
    });
  });

  it("the installer of the client's order sees the street and the flat, another installer does not", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      await save(tx, await ownerOf(tx), a);
      const own = await dayOf(tx, w.installerA);
      expect(own.jobs.find((j) => j.id === w.jobA)).toMatchObject({
        place: "Ed. Modelo, apto 501 · Rua Teste das Palmeiras, 77",
        district: "Centro",
        accessStatus: "pending",
      });
      expect(JSON.stringify(await dayOf(tx, w.installerB))).not.toContain("Palmeiras");
      // Row-level security, without the loader's own filter.
      const seen = (installer: string) =>
        withRowScope(
          tx,
          rowScopeOf({ role: "installer", personId: installer }),
          async (scoped) =>
            (await scoped.execute(sql`select place_lat from clients where id = ${a.id}`)).rows.length,
        );
      expect(await seen(w.installerA)).toBe(1);
      expect(await seen(w.installerB)).toBe(0);
    });
  });

  it("an accountant, a contractor, the installer, an inactive manager and nobody are refused", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      for (const actorId of [
        await person(tx, "accountant"),
        await person(tx, "contractor"),
        w.installerA,
        await person(tx, "manager", "inactive"),
        "00000000-0000-7000-8000-000000000000",
        "nobody",
      ])
        expect(await code(save(tx, actorId, a))).toBe("FORBIDDEN");
      expect(await clientOf(tx, a.id)).toEqual(a);
      expect(await journalOf(tx, a.id)).toEqual([]);
    });
  });

  it("checks the fields again and writes nothing when they are wrong or the same", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      const manager = await person(tx, "manager");
      await expect(
        save(tx, manager, a, { condo: "x".repeat(121), accessStatus: "open", point: { lat: 10, lng: 10 } }),
      ).rejects.toMatchObject({
        code: "INVALID",
        fields: { condo: "long", accessStatus: "unknown", point: "outside" },
      });
      expect(await clientOf(tx, a.id)).toEqual(a);
      await save(tx, manager, a);
      const saved = await clientOf(tx, a.id);
      expect(await code(save(tx, manager, saved))).toBe("UNCHANGED");
      expect(await journalOf(tx, a.id)).toHaveLength(1);
    });
  });

  it("two people from the same screen: the second looks again, not overwrites", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      const manager = await person(tx, "manager");
      const at = new Date(a.updated_at);
      await save(tx, manager, a, {}, versionOf(a), at);
      expect(await code(save(tx, await ownerOf(tx), a, { address: "Rua Outra, 1" }, versionOf(a), at))).toBe(
        "STALE",
      );
      expect((await clientOf(tx, a.id)).address).toBe(place.address);
      expect(await code(save(tx, manager, { ...a, id: "x" }))).toBe("NOT_FOUND");
    });
  });

  it("erasing the client takes the point away, and an erased client gets none", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      const manager = await person(tx, "manager");
      await save(tx, manager, a);
      await rows(tx, sql`update clients set deleted_at = now() where id = ${a.id} returning id`);
      const erased = await clientOf(tx, a.id);
      expect(erased).toMatchObject({ place_lat: null, place_lng: null });
      expect(await code(save(tx, manager, erased))).toBe("NOT_FOUND");
    });
  });

  it("the database keeps no half point", async () => {
    await inWorld(async (tx, w) => {
      const { a } = await twoClients(tx, w);
      await expect(
        asOwner(tx, () =>
          tx.transaction((sp) =>
            sp.execute(sql`update clients set place_lat = -26.9, place_lng = null where id = ${a.id}`),
          ),
        ),
      ).rejects.toMatchObject({ cause: { constraint: "clients_place_point" } });
    });
  });
});
