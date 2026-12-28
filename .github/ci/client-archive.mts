/**
 * For the restore rehearsal in CI (LGPD, C-30c), as plain Node on the rehearsal's own database and
 * storage: `erase <client id>` erases a client with their closed archive, as the owner's action does
 * once its checks are passed; `check <client id> <file>` opens the archive and compares its one photo.
 */
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDb } from "@/db/client";
import { clients } from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { systemContext } from "@/server/audit";
import { addArchiveRow, gatherArchive } from "@/server/clients/archive";
import {
  archivedPhotos,
  archiveStore,
  readPhoto,
  readRecord,
  writeRecord,
} from "@/server/clients/archive-store";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { fileStorage } from "@/server/files/storage";

if (!process.env.DATABASE_URL) process.loadEnvFile(".env");
const [, , command, clientId, file] = process.argv;
const store = archiveStore(fileStorage());
if (!store || !clientId) throw new Error("No file storage or no client");
const db = createDb(process.env.DATABASE_URL!);
try {
  if (command === "erase") {
    const now = new Date();
    await db.transaction(async (tx) => {
      await setRowScope(tx, systemScope);
      const record = await gatherArchive(tx, clientId, now);
      if (!record) throw new Error("Nothing to keep");
      await tx.update(clients).set({ deletedAt: now }).where(eq(clients.id, clientId));
      await addArchiveRow(tx, clientId, now, record.messages.length);
      await writeRecord(store, record);
    });
    console.log(await eraseClientFiles(db, store.storage, systemContext("system"), { clientId }));
  } else {
    const record = await readRecord(store, clientId);
    const photos = await archivedPhotos(store.storage, clientId);
    if (!record?.messages.some((m) => m.text === "ci archive")) throw new Error("The message is not there");
    if (photos.length !== 1) throw new Error(`${photos.length} photos in the archive, not 1`);
    const photo = await readPhoto(store, clientId, photos[0]!);
    if (!photo?.equals(readFileSync(file!))) throw new Error("The photo is another one");
    console.log(`archive of ${record.orders.length} order(s) opens: ok`);
  }
} finally {
  await db.$client.end();
}
