import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowScopeOf, setRowScope, systemScope, withRowScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit";
import { loadInstallerDay } from "@/server/installer/day";
import { localDate } from "@/server/repositories/db/shared";
import { asOwner, inWorld, run } from "./world";

// MAP-2 on a real PostgreSQL, as the app role with row-level security (B-11): the route holds the
// person's own visits and the ones they help on, with the point and what the navigator looks for.

const routeOf = async (tx: DbExecutor, personId: string, now = new Date()) =>
  (
    await withRowScope(tx, rowScopeOf({ role: "installer", personId }), (scoped) =>
      loadInstallerDay(scoped, { personId, name: "Mestre" }, now),
    )
  ).route;

/** As the owner login under the server's scope: reading a route leaves an installer's behind. */
const asOffice = <T>(tx: DbExecutor, fn: () => Promise<T>) =>
  asOwner(tx, async () => {
    await setRowScope(tx, systemScope);
    return fn();
  });

/** A client of its own for the order, as the office fills the address in (MAP-1). */
const giveClient = (tx: DbExecutor, orderId: string, point: { lat: number; lng: number } | null) =>
  asOffice(tx, () =>
    tx.execute(sql`
      with c as (
        insert into clients (name, phone_e164, city_id, address, condo, district, access_status, place_lat, place_lng)
        select 'Marina Teste Souza', '+5547900009901', id, 'Rua XV de Novembro, 100', 'Ed. Teste, apto 12', 'Centro', 'cleared',
               ${point?.lat ?? null}::float8, ${point?.lng ?? null}::float8
        from cities where name = 'Blumenau'
        returning id, city_id
      )
      update orders set client_id = c.id, city_id = c.city_id from c where orders.id = ${orderId}`),
  );

describe("the installer's route (MAP-2)", () => {
  it("holds the person's own visits in time order and never another installer's", async () => {
    await inWorld(async (tx, w) => {
      await giveClient(tx, w.orderA, { lat: -26.9189, lng: -49.0661 });
      const mine = await routeOf(tx, w.installerA);
      expect(mine.map((s) => s.id)).not.toContain(w.jobB);
      expect(mine.find((s) => s.id === w.jobA)).toMatchObject({
        date: localDate(new Date()),
        clientFirstName: "Marina",
        place: "Ed. Teste, apto 12 · Rua XV de Novembro, 100",
        district: "Centro",
        cityId: "blumenau",
        accessStatus: "cleared",
        point: { lat: -26.9189, lng: -49.0661 },
        target: "-26.9189,-49.0661",
        leadName: null,
        state: "planned",
      });
      const order = mine.map((s) => `${s.date} ${s.time}`);
      expect(order).toEqual([...order].sort());

      expect((await routeOf(tx, w.installerB)).map((s) => s.id)).toEqual([w.jobB]);
    });
  });

  it("without a point the navigator gets the street, never the flat or the name", async () => {
    await inWorld(async (tx, w) => {
      await giveClient(tx, w.orderA, null);
      await run(tx, w.installerA, w.jobA, { type: "start" });
      const stop = (await routeOf(tx, w.installerA)).find((s) => s.id === w.jobA);
      expect(stop).toMatchObject({
        point: null,
        target: "Rua XV de Novembro, 100, Centro, Blumenau, SC",
        state: "running",
      });
    });
  });

  it("holds a visit the person helps on, named by its lead, and drops it once finished", async () => {
    await inWorld(async (tx, w) => {
      await asOffice(tx, async () => {
        await tx.execute(sql`update order_installers set share_bp = 6000 where order_id = ${w.orderA}`);
        await tx.execute(
          sql`insert into order_installers (order_id, user_id, share_bp) values (${w.orderA}, ${w.installerB}, 4000)`,
        );
      });
      const helping = (await routeOf(tx, w.installerB)).find((s) => s.id === w.jobA);
      expect(helping?.leadName).toBeTruthy();
      expect(helping?.state).toBe("planned");
      await asOffice(tx, () =>
        tx.execute(sql`update jobs set started_at = now(), finished_at = now() where id = ${w.jobA}`),
      );
      expect((await routeOf(tx, w.installerB)).map((s) => s.id)).toEqual([w.jobB]);
    });
  });
});
