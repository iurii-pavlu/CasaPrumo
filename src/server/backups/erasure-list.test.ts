import { describe, expect, it } from "vitest";
import { ERASED_FOLDER, inFolders, savedErasureIds, savedErasures, saveErasure } from "./erasure-list";
import { MemoryOffsiteStore } from "./offsite-store";

// C-30b, docs/LGPD.md «Backups»: the list of erased clients outside the database.

const CLIENT = "01a2b934-365a-73a5-b7db-000000000001";
const JOB = "jobs/01a2b934-365a-73a5-b7db-000000000002/";
const QUOTE = "quotes/01a2b934-365a-73a5-b7db-000000000003/";
const KEY = `erasures/${CLIENT}.json`;
const erasedAt = new Date("2027-01-10T12:00:00Z");

describe("the list of erased clients in the offsite bucket", () => {
  it("holds random ids and a time, nothing else", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, { clientId: CLIENT, erasedAt, folders: [JOB] });
    expect([...store.objects.keys()]).toEqual([KEY]);
    expect(JSON.parse(store.objects.get(KEY)!.toString())).toEqual({
      clientId: CLIENT,
      erasedAt: "2027-01-10T12:00:00.000Z",
      folders: [JOB],
    });
    expect(await savedErasureIds(store)).toEqual([CLIENT]);
    expect(await savedErasures(store)).toEqual([{ clientId: CLIENT, erasedAt, folders: [JOB] }]);
  });

  it("keeps the first time and every folder it ever knew, and writes nothing when nothing is new", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, { clientId: CLIENT, erasedAt, folders: [QUOTE] });
    await saveErasure(store, { clientId: CLIENT, erasedAt: new Date(), folders: [JOB] });
    expect(await savedErasures(store)).toEqual([{ clientId: CLIENT, erasedAt, folders: [JOB, QUOTE] }]);
    await saveErasure(store, { clientId: CLIENT, erasedAt: new Date(), folders: [JOB] });
    expect(store.puts).toBe(2);
  });

  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["another client's", JSON.stringify({ clientId: JOB, erasedAt, folders: [] })],
    ["without a time", JSON.stringify({ clientId: CLIENT, folders: [] })],
    [
      "with a folder that is not a visit's or a quote's",
      JSON.stringify({ clientId: CLIENT, erasedAt, folders: ["audit/"] }),
    ],
  ])("stops at an entry that cannot be read (%s) instead of skipping it", async (_what, body) => {
    const store = new MemoryOffsiteStore();
    store.objects.set(KEY, Buffer.from(body));
    await expect(savedErasures(store)).rejects.toThrow(/cannot be read/);
  });

  it("stops at an object that is not of the list", async () => {
    const store = new MemoryOffsiteStore();
    store.objects.set("erasures/notes.txt", Buffer.from("x"));
    await expect(savedErasureIds(store)).rejects.toThrow(/Unexpected object/);
  });

  it("matches a file by its whole folder", () => {
    const folders = new Set([JOB]);
    expect(inFolders(`${JOB}before/a.webp`, folders)).toBe(true);
    expect(inFolders(`${JOB.slice(0, -1)}9/a.webp`, folders)).toBe(false);
    expect(inFolders("jobs", folders)).toBe(false);
    expect(ERASED_FOLDER.test(JOB)).toBe(true);
    expect(ERASED_FOLDER.test("jobs/")).toBe(false);
    expect(ERASED_FOLDER.test(`${JOB}../`)).toBe(false);
  });
});
