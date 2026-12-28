import { describe, expect, it } from "vitest";
import {
  ERASED_FOLDER,
  erasedHere,
  inFolders,
  isPracticeCopy,
  panelOf,
  readErasureList,
  saveErasure,
  type ErasurePanel,
} from "./erasure-list";
import { MemoryOffsiteStore } from "./offsite-store";

// C-30b, docs/LGPD.md «Backups»: the list of erased clients outside the database.

const CLIENT = "01a2b934-365a-73a5-b7db-000000000001";
const JOB = "jobs/01a2b934-365a-73a5-b7db-000000000002/";
const QUOTE = "quotes/01a2b934-365a-73a5-b7db-000000000003/";
const KEY = `erasures/${CLIENT}.json`;
const erasedAt = new Date("2027-01-10T12:00:00Z");
const later = new Date("2027-01-11T12:00:00Z");

const SERVER: ErasurePanel = { database: "7449", panel: panelOf("https://painel.example.com") };
const PC: ErasurePanel = { database: "7449", panel: panelOf("http://localhost:3000") };

describe("the list of erased clients in the offsite bucket", () => {
  it("holds random ids, a time and which panel, nothing else", async () => {
    const store = new MemoryOffsiteStore();
    expect(await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] })).toBe(true);
    expect([...store.objects.keys()]).toEqual([KEY]);
    expect(JSON.parse(store.objects.get(KEY)!.toString())).toEqual({
      clientId: CLIENT,
      folders: [JOB],
      erasedOn: [{ database: "7449", panel: SERVER.panel, erasedAt: "2027-01-10T12:00:00.000Z" }],
    });
    expect(SERVER.panel).toMatch(/^[0-9a-f]{16}$/);
    expect(await readErasureList(store, SERVER)).toEqual({
      entries: [{ clientId: CLIENT, folders: [JOB], erasedOn: [{ ...SERVER, erasedAt }] }],
      unreadable: [],
      unexpected: [],
      checkedAt: null,
    });
  });

  it("keeps the first time and every folder it ever knew, and writes nothing when nothing is new", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [QUOTE] });
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt: later, folders: [JOB] });
    const { entries } = await readErasureList(store, SERVER);
    expect(entries).toEqual([
      { clientId: CLIENT, folders: [JOB, QUOTE], erasedOn: [{ ...SERVER, erasedAt }] },
    ]);
    expect(await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt: later, folders: [JOB] })).toBe(
      false,
    );
    expect(store.puts).toBe(2);
  });

  it("knows which panel an erasure is from: a copy on a PC never speaks for the server", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, PC, { clientId: CLIENT, erasedAt, folders: [JOB] });
    const onPc = (await readErasureList(store, SERVER)).entries[0]!;
    expect(erasedHere(onPc, SERVER)).toBeNull();
    expect(erasedHere(onPc, PC)).toEqual(erasedAt);
    expect(erasedHere(onPc, { ...PC, database: "1234" })).toBeNull();

    // Erased on the server too, later: from then on it counts there, with the server's own time.
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt: later, folders: [JOB] });
    const both = (await readErasureList(store, SERVER)).entries[0]!;
    expect(erasedHere(both, SERVER)).toEqual(later);
    expect(erasedHere(both, { database: "7449", panel: panelOf("https://outro.example.com") })).toBeNull();
    // The other way round it does: people erased on the server are erased in a trial restore as well.
    expect(erasedHere({ ...both, erasedOn: [{ ...SERVER, erasedAt }] }, PC)).toEqual(erasedAt);
  });

  it("knows a PC copy of a server's database by the server's own list", async () => {
    const store = new MemoryOffsiteStore();
    store.objects.set("erasures/list-7449-local.json", Buffer.from("{}"));
    expect(await isPracticeCopy(store, PC)).toBe(false);
    store.objects.set(`erasures/list-7449-${SERVER.panel}.json`, Buffer.from("{}"));
    expect(await isPracticeCopy(store, PC)).toBe(true);
    expect(await isPracticeCopy(store, SERVER)).toBe(false);
    expect(await isPracticeCopy(store, { ...PC, database: "1234" })).toBe(false);
  });

  it("says when it was last compared with this panel's database", async () => {
    const store = new MemoryOffsiteStore();
    const note = (key: string, body: string) =>
      store.objects.set(`erasures/list-${key}.json`, Buffer.from(body));
    note("1234-local", JSON.stringify({ checkedAt: later }));
    note("7449-local", JSON.stringify({ checkedAt: later }));
    expect((await readErasureList(store, SERVER)).checkedAt).toBeNull();
    note(`7449-${SERVER.panel}`, "{");
    expect((await readErasureList(store, SERVER)).checkedAt).toBeNull();
    note(`7449-${SERVER.panel}`, JSON.stringify({ checkedAt: erasedAt }));
    expect(await readErasureList(store, SERVER)).toMatchObject({ checkedAt: erasedAt, unexpected: [] });
  });

  const on = [{ ...SERVER, erasedAt }];
  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["another client's", JSON.stringify({ clientId: JOB, folders: [], erasedOn: on })],
    ["of no panel", JSON.stringify({ clientId: CLIENT, folders: [], erasedOn: [] })],
    ["without a time", JSON.stringify({ clientId: CLIENT, folders: [], erasedOn: [SERVER] })],
    [
      "with a folder that is not a visit's or a quote's",
      JSON.stringify({ clientId: CLIENT, folders: ["audit/"], erasedOn: on }),
    ],
  ])("names an entry that cannot be read (%s), reads the rest, and writes it anew", async (_what, body) => {
    const store = new MemoryOffsiteStore();
    const other = CLIENT.replace(/1$/, "9");
    await saveErasure(store, SERVER, { clientId: other, erasedAt, folders: [QUOTE] });
    store.objects.set(KEY, Buffer.from(body));
    store.objects.set("erasures/notes.txt", Buffer.from("x"));
    const list = await readErasureList(store, SERVER);
    expect(list.entries.map((e) => e.clientId)).toEqual([other]);
    expect(list).toMatchObject({ unreadable: [CLIENT], unexpected: ["erasures/notes.txt"] });
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] });
    expect((await readErasureList(store, SERVER)).unreadable).toEqual([]);
  });

  it("fails when the bucket does not answer: that is not an empty list", async () => {
    const store = new MemoryOffsiteStore();
    await saveErasure(store, SERVER, { clientId: CLIENT, erasedAt, folders: [JOB] });
    store.get = () => Promise.reject(new Error("timeout"));
    await expect(readErasureList(store, SERVER)).rejects.toThrow("timeout");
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
