import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { LeadDraft } from "@/features/orders/new-lead";
import { withAudit, type DbExecutor } from "@/server/audit";
import { changeClientPhone, ClientPhoneError } from "@/server/clients/phone";
import { intakeLead } from "@/server/leads/intake";
import { asOwner, inWorld } from "../installer/world";

// C-29 on a real PostgreSQL, as the app role with row-level security: the owner
// or a manager changes a client's phone. The number follows the lead form's
// rules, another client's number is refused, a change someone did not see is
// never overwritten, the journal keeps only the last digits, and a later lead
// finds the client by the new number only.

async function rows<T extends Record<string, unknown>>(tx: DbExecutor, query: ReturnType<typeof sql>) {
  return asOwner(tx, async () => (await tx.execute<T>(query)).rows);
}

type Staff = "manager" | "accountant" | "installer" | "contractor";

const person = async (tx: DbExecutor, role: Staff, status = "active") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`insert into users (name, email, role, status)
          values ('Pessoa Teste', ${`c29-${role}-${status}@test.example`}, ${role}, ${status}) returning id`,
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
  phone: string;
  updated_at: Date;
}

const clientsOf = (tx: DbExecutor) =>
  rows<ClientRow>(
    tx,
    sql`select id, name, phone_e164 as phone, updated_at from clients where deleted_at is null order by name, id`,
  );
const clientOf = async (tx: DbExecutor, id: string) =>
  (
    await rows<ClientRow>(
      tx,
      sql`select id, name, phone_e164 as phone, updated_at from clients where id = ${id}`,
    )
  )[0]!;
/** The version as the screen gets it: milliseconds, as a JS Date carries them. */
const versionOf = (c: ClientRow) => new Date(c.updated_at).toISOString();

const change = (
  tx: DbExecutor,
  actorId: string,
  input: { clientId: string; phone: string; version: string },
  now?: Date,
) =>
  withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, (inner, audit) =>
    changeClientPhone(inner, audit, actorId, input, now),
  );

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "saved";
  } catch (error) {
    if (error instanceof ClientPhoneError) return error.code;
    throw error;
  }
};

const journalOf = (tx: DbExecutor, clientId: string) =>
  rows<{ action: string; section: string; summary_ru: string; diff: unknown }>(
    tx,
    sql`select action, section, summary_ru, diff from audit_events
        where entity_type = 'client' and entity_id = ${clientId} order by seq`,
  );

const lead = (tx: DbExecutor, actorId: string, phone: string) => {
  const draft: LeadDraft = {
    phone,
    name: "Contato Novo",
    cityId: "blumenau",
    district: "",
    task: "Cortina no quarto",
    source: "other",
    campaignCode: "",
    consent: false,
  };
  return withAudit(tx, { actorType: "user", actorId, actorRole: "manager", channel: "web" }, (inner, audit) =>
    intakeLead(inner, audit, actorId, draft),
  );
};

describe("changing a client's phone (C-29)", () => {
  it("the owner and a manager change it; the journal keeps only the last four digits", async () => {
    await inWorld(async (tx) => {
      const [client] = await clientsOf(tx);
      const manager = await person(tx, "manager");
      const owner = await ownerOf(tx);

      const first = await change(tx, manager, {
        clientId: client!.id,
        phone: "(47) 98888-1234",
        version: versionOf(client!),
      });
      const changed = await clientOf(tx, client!.id);
      expect(changed.phone).toBe("+5547988881234");
      expect(changed.name).toBe(client!.name);
      expect(first.version).toBe(versionOf(changed));
      expect(first.version).not.toBe(versionOf(client!));

      // The owner goes on from the version the manager's change left; a landline is a phone too.
      await change(tx, owner, { clientId: client!.id, phone: "+55 47 3322-1100", version: first.version });
      expect((await clientOf(tx, client!.id)).phone).toBe("+554733221100");

      const journal = await journalOf(tx, client!.id);
      expect(journal).toHaveLength(2);
      const old = client!.phone.slice(-4);
      expect(journal[0]).toMatchObject({ action: "update", section: "orders" });
      expect(journal[0]!.summary_ru).toMatch(
        new RegExp(`^Телефон клиента изменён: \\+55•+${old} → \\+55•+1234$`),
      );
      expect(journal[0]!.diff).toEqual({
        before: { phoneE164: expect.stringMatching(new RegExp(`^\\+55•+${old}$`)) },
        after: { phoneE164: expect.stringMatching(/^\+55•+1234$/) },
      });
      // Neither number nor the client's name reaches the journal.
      const text = JSON.stringify(journal);
      expect(text).not.toMatch(/\d{5}/);
      expect(text).not.toContain(client!.name);
    });
  });

  it("an accountant, a contractor, an installer, an inactive manager and nobody are refused, writing nothing", async () => {
    await inWorld(async (tx, world) => {
      const [client] = await rows<ClientRow>(
        tx,
        sql`select c.id, c.name, c.phone_e164 as phone, c.updated_at
            from clients c join orders o on o.client_id = c.id where o.id = ${world.orderA}`,
      );
      const input = { clientId: client!.id, phone: "(47) 98888-1234", version: versionOf(client!) };
      const refused = [
        await person(tx, "accountant"),
        await person(tx, "contractor"),
        // The installer of this client's own order.
        world.installerA,
        await person(tx, "manager", "inactive"),
        "00000000-0000-7000-8000-000000000000",
        "nobody",
      ];
      for (const actorId of refused) expect(await code(change(tx, actorId, input))).toBe("FORBIDDEN");
      expect(await clientOf(tx, client!.id)).toEqual(client);
      expect(await journalOf(tx, client!.id)).toEqual([]);
    });
  });

  it("follows the lead form's phone rules and writes nothing for the same number", async () => {
    await inWorld(async (tx) => {
      const manager = await person(tx, "manager");
      const [client] = await clientsOf(tx);
      const save = (phone: string) =>
        change(tx, manager, { clientId: client!.id, phone, version: versionOf(client!) });
      await expect(save("  ")).rejects.toMatchObject({ code: "INVALID", field: "required" });
      for (const phone of ["12345", "+1 202 555 0100", "abc"])
        await expect(save(phone)).rejects.toMatchObject({ code: "INVALID", field: "invalid" });
      // The number it already has, typed another way.
      expect(await code(save(client!.phone.slice(3)))).toBe("UNCHANGED");
      expect(await clientOf(tx, client!.id)).toEqual(client);
      expect(await journalOf(tx, client!.id)).toEqual([]);
    });
  });

  it("refuses the number of another client, naming them, and the number of an erased one", async () => {
    await inWorld(async (tx) => {
      const manager = await person(tx, "manager");
      const [client, other, erased] = await clientsOf(tx);
      await rows(tx, sql`update clients set deleted_at = now() where id = ${erased!.id} returning id`);
      const input = (phone: string) => ({ clientId: client!.id, phone, version: versionOf(client!) });
      await expect(change(tx, manager, input(other!.phone))).rejects.toMatchObject({
        code: "PHONE_TAKEN",
        takenBy: other!.name,
      });
      expect(await code(change(tx, manager, input(erased!.phone)))).toBe("PHONE_ERASED");
      // An erased client itself gets no new number.
      expect(
        await code(
          change(tx, manager, {
            clientId: erased!.id,
            phone: "(47) 98888-1234",
            version: versionOf(await clientOf(tx, erased!.id)),
          }),
        ),
      ).toBe("NOT_FOUND");
      expect(await clientOf(tx, client!.id)).toEqual(client);
      expect(await clientOf(tx, other!.id)).toEqual(other);
    });
  });

  it("two people from the same screen: the second is asked to look again, not overwritten", async () => {
    await inWorld(async (tx) => {
      const manager = await person(tx, "manager");
      const owner = await ownerOf(tx);
      const [client] = await clientsOf(tx);
      const version = versionOf(client!);
      // Even when the server's clock does not move between the two saves.
      const at = new Date(client!.updated_at);
      await change(tx, manager, { clientId: client!.id, phone: "(47) 98888-1234", version }, at);
      expect(
        await code(change(tx, owner, { clientId: client!.id, phone: "(47) 97777-4321", version }, at)),
      ).toBe("STALE");
      expect((await clientOf(tx, client!.id)).phone).toBe("+5547988881234");
      expect(
        await code(change(tx, owner, { clientId: client!.id, phone: "(47) 97777-4321", version: "" })),
      ).toBe("STALE");
      expect(await code(change(tx, owner, { clientId: "x", phone: "(47) 97777-4321", version }))).toBe(
        "NOT_FOUND",
      );
    });
  });

  it("a later lead finds the client by the new number; the old one makes a new client", async () => {
    await inWorld(async (tx) => {
      const manager = await person(tx, "manager");
      const [client] = await clientsOf(tx);
      await change(tx, manager, {
        clientId: client!.id,
        phone: "(47) 98888-1234",
        version: versionOf(client!),
      });

      const known = await lead(tx, manager, "47 98888-1234");
      expect(known).toMatchObject({ isNewClient: false, clientId: client!.id });

      const fresh = await lead(tx, manager, client!.phone);
      expect(fresh.isNewClient).toBe(true);
      expect(fresh.clientId).not.toBe(client!.id);
      expect((await clientOf(tx, fresh.clientId)).phone).toBe(client!.phone);
      // The old number is the new client's now: it cannot be taken back.
      expect(
        await code(
          change(tx, manager, {
            clientId: client!.id,
            phone: client!.phone,
            version: versionOf(await clientOf(tx, client!.id)),
          }),
        ),
      ).toBe("PHONE_TAKEN");
    });
  });
});
