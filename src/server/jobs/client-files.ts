import { and, eq, gt } from "drizzle-orm";
import { notificationOutbox } from "@/db/schema";
import { systemScope, withRowScope } from "@/server/access/rows";
import { systemContext, type DbExecutor } from "@/server/audit";
import type { OffsiteStore } from "@/server/backups";
import { closeErasedCharges } from "@/server/clients/erase-charges";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { checkErasureList, type CheckedList } from "@/server/clients/erase-offsite";
import { fileStorage, type FileStorage } from "@/server/files/storage";
import { queueNotification } from "@/server/notifications/outbox";
import { appPixProvider } from "@/server/payments/app-provider";
import type { PixProvider } from "@/server/payments/types";
import { offsiteStoreFromEnv } from "./client-erasures-offsite";
import type { JobDefinition } from "./types";

const REPEAT = "npm run backup -- repeat-erasures (server: sh deploy/backup.sh repeat-erasures)";

/** What the owner reads when an erased client is live again: this must not look like any failed job. */
export function erasedButLiveTexts({
  back,
  notCertain,
}: Pick<CheckedList, "back" | "notCertain">): Record<"ru" | "pt-BR", string> {
  const ru: string[] = [];
  const pt: string[] = [];
  if (back.length > 0) {
    ru.push(
      `После восстановления из бэкапа в панель вернулись клиенты, удалённые по их запросу (LGPD): ${back.length}. Их нужно стереть снова: на сервере, в папке панели, запустите sh deploy/backup.sh repeat-erasures.`,
    );
    pt.push(
      `Depois da restauração do backup, voltaram ao painel clientes apagados a pedido deles (LGPD): ${back.length}. É preciso apagá-los de novo: no servidor, na pasta do painel, rode sh deploy/backup.sh repeat-erasures.`,
    );
  }
  if (notCertain.length > 0) {
    ru.push(
      `В списке удалённых клиентов (LGPD) есть клиенты, которые в панели живы, и причина неизвестна: ${notCertain.length}. Ничего не стёрто, решить должны вы. Что делать: docs/RUNBOOK_RESTORE.ru.md, «В списке, но в панели».`,
    );
    pt.push(
      `Na lista de clientes apagados (LGPD) há clientes que continuam ativos no painel, sem motivo conhecido: ${notCertain.length}. Nada foi apagado; a decisão é sua. O que fazer: docs/RUNBOOK_RESTORE.md, «On the list but live».`,
    );
  }
  return { ru: `Casa Prumo: ${ru.join(" ")}`, "pt-BR": `Casa Prumo: ${pt.join(" ")}` };
}

/** Starts with the job's name, so the general message about a failed job does not follow this one. */
const ALERT_ENTITY = "client_files_erase,erased_but_live";

/** Tells the owner about such clients at once, and again every day while there are any. */
async function alertErasedButLive(db: DbExecutor, list: CheckedList): Promise<void> {
  const [told] = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({ id: notificationOutbox.id })
      .from(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.entityId, ALERT_ENTITY),
          gt(notificationOutbox.createdAt, new Date(Date.now() - 24 * 3_600_000)),
        ),
      )
      .limit(1),
  );
  if (told) return;
  await queueNotification(db, {
    event: "jobProblem",
    entityType: "job",
    entityId: ALERT_ENTITY,
    texts: erasedButLiveTexts(list),
  });
}

/**
 * BACKEND §5 `client_files_erase` (C-30, LGPD): every hour removes the files of erased clients that
 * the owner's action could not remove at once (src/server/clients/erase-files.ts), withdraws their
 * Pix QR codes that are still payable (erase-charges.ts), and compares the list of erased clients in
 * the offsite bucket with the database: puts back what the list lacks, and finds clients on it who
 * are live here (erase-offsite.ts). Usually there is nothing to do. Files that stay, a list that
 * cannot be completed or read, or such a client fail the run, so the worker tells the owner after its
 * retries; about a client it says so itself. A QR code the bank does not confirm does not fail it: it
 * expires, and a payment is not lost.
 */
export function clientFilesEraseJob(
  storage: () => FileStorage | null = () => fileStorage(),
  offsite: () => OffsiteStore | null = offsiteStoreFromEnv,
  provider: () => PixProvider = appPixProvider,
  env: Record<string, string | undefined> = process.env,
): JobDefinition {
  return {
    name: "client_files_erase",
    description:
      "Removes the files and Pix QR codes left of clients erased at their request, and checks the list of erased clients",
    schedule: "35 * * * *",
    async run({ db, signal }) {
      const context = systemContext("job");
      const target = storage();
      // Without a storage there are no files to remove either.
      const files = target
        ? await eraseClientFiles(db, target, context, { env })
        : { done: 0, files: 0, archived: 0, failed: 0 };
      const charges = await closeErasedCharges(db, provider, context);
      if (files.done > 0 || files.failed > 0 || charges.closed > 0 || charges.left > 0)
        console.log(JSON.stringify({ level: "info", msg: "erased clients", ...files, charges }));
      const store = offsite();
      const list = store ? await checkErasureList(db, store, { env, signal }) : null;
      if (list && list.putBack > 0)
        console.warn(
          JSON.stringify({ level: "warn", msg: "erased clients put back on the list", count: list.putBack }),
        );
      const problems = [
        files.failed > 0 ? `Files of ${files.failed} erased client(s) are still in the storage` : null,
        list && list.back.length > 0
          ? `${list.back.length} erased client(s) are back after a restore: run ${REPEAT}`
          : null,
        list && list.notCertain.length > 0
          ? `On the list of erased clients but live here, nothing was changed, a person decides (docs/RUNBOOK_RESTORE.md): ${list.notCertain.join(", ")}`
          : null,
        ...(list?.problems ?? []),
      ].filter((p) => p !== null);
      if (list && list.back.length + list.notCertain.length > 0) await alertErasedButLive(db, list);
      if (problems.length > 0) throw new Error(problems.join("; "));
    },
  };
}

export const clientFilesErase = clientFilesEraseJob();
