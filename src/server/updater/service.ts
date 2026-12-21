/**
 * Updates from the panel (B-43b, docs/BACKEND.md §18, docs/adr/0015-updater-agent.md).
 *
 * The owner's side (`requestUpdaterCommand`) only adds a row to `updater_requests`,
 * after Settings has confirmed their password and 2FA for install, rollback and
 * reboot. The worker's side sends waiting rows to the updater agent within
 * seconds (`processUpdaterRequests`), copies the agent's state every minute
 * (`syncUpdater`) and asks GitHub once a night (`dailyUpdateCheck`). A finished
 * install, rollback or reboot goes into `update_runs`, the journal and, for the
 * owner, Telegram. The panel itself restarts during an install: whatever the
 * worker missed meanwhile it picks up from the agent's history at the next sync.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { recordAuditEvent, systemContext, type AuditRecorder } from "@/server/audit";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification, type NotificationTexts } from "@/server/notifications/outbox";
import {
  checkSchema,
  healthSchema,
  statusSchema,
  type AgentCommand,
  type AgentRun,
  type AskAgent,
} from "./agent";

export type UpdaterCommand = "check" | "install" | "rollback" | "reboot";

export class UpdaterError extends Error {
  readonly code: "BUSY" | "INVALID";
  constructor(code: "BUSY" | "INVALID", message: string) {
    super(message);
    this.code = code;
  }
}

/** A request the worker has not sent within this is not sent at all: an install must not start late. */
export const REQUEST_TTL_MS = 5 * 60_000;
/** Runs that ended longer ago than this are recorded quietly (a first sync on an older server). */
const ANNOUNCE_WINDOW_MS = 24 * 3_600_000;

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** The arguments a command may carry, checked; throws INVALID otherwise. */
export function commandArgs(command: UpdaterCommand, input: Record<string, unknown>): Record<string, string> {
  if (command === "install") {
    if (typeof input.version !== "string" || !VERSION.test(input.version))
      throw new UpdaterError("INVALID", "The version is X.Y.Z");
    return { version: input.version };
  }
  if (command === "reboot") {
    const at = input.at;
    if (at === "now" || at === "cancel") return { at };
    if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/.test(at))
      throw new UpdaterError("INVALID", 'The time is "now", "cancel" or an ISO time with its offset');
    return { at };
  }
  return {};
}

const commandLabel: Record<UpdaterCommand, string> = {
  check: "проверка обновлений",
  install: "установка обновления",
  rollback: "возврат к прошлой версии",
  reboot: "перезагрузка сервера",
};

/**
 * The owner asks for a command (row scope: the owner; inside the caller's
 * journalled transaction). One waiting request at a time.
 */
export async function requestUpdaterCommand(
  tx: DbExecutor,
  audit: AuditRecorder,
  personId: string,
  command: UpdaterCommand,
  input: Record<string, unknown>,
  now: Date = new Date(),
): Promise<{ id: string }> {
  const args = commandArgs(command, input);
  const [waiting] = await tx
    .select({ id: schema.updaterRequests.id })
    .from(schema.updaterRequests)
    .where(
      and(
        isNull(schema.updaterRequests.answeredAt),
        sql`${schema.updaterRequests.requestedAt} > ${new Date(now.getTime() - REQUEST_TTL_MS)}`,
      ),
    )
    .limit(1);
  if (waiting) throw new UpdaterError("BUSY", "Another command is waiting for the server");
  const [row] = await tx
    .insert(schema.updaterRequests)
    .values({ command, args, requestedBy: personId, requestedAt: now })
    .returning({ id: schema.updaterRequests.id });
  audit.record({
    section: "settings",
    action: command === "reboot" ? "server_reboot_requested" : `update_${command}_requested`,
    entityType: "updater_request",
    entityId: row!.id,
    summaryRu:
      command === "install"
        ? `Запрошена установка обновления v${args.version} (пароль и 2FA подтверждены)`
        : command === "rollback"
          ? "Запрошен возврат к прошлой версии панели (пароль и 2FA подтверждены)"
          : command === "reboot"
            ? args.at === "cancel"
              ? "Запрошена отмена запланированной перезагрузки сервера (пароль и 2FA подтверждены)"
              : `Запрошена перезагрузка сервера ${args.at === "now" ? "сейчас" : `на ${args.at}`} (пароль и 2FA подтверждены)`
            : "Запрошена проверка обновлений",
    diff: { after: { command, ...args } },
  });
  return { id: row!.id };
}

async function asSystem<T>(db: DbExecutor, fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    return fn(tx);
  });
}

async function saveState(
  db: DbExecutor,
  values: Partial<typeof schema.updaterState.$inferInsert>,
): Promise<void> {
  await asSystem(db, (tx) =>
    tx
      .insert(schema.updaterState)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: schema.updaterState.id, set: values }),
  );
}

/**
 * Sends the waiting requests to the agent, oldest first, and writes the answer
 * into each. A request older than 5 minutes, or one sent before the worker
 * stopped without an answer, is answered EXPIRED or LOST and never sent (again).
 */
export async function processUpdaterRequests(
  db: DbExecutor,
  ask: AskAgent,
  now: () => Date = () => new Date(),
) {
  let handled = 0;
  for (;;) {
    const picked = await asSystem(db, async (tx) => {
      const stale = new Date(now().getTime() - REQUEST_TTL_MS);
      await tx
        .update(schema.updaterRequests)
        .set({
          answeredAt: now(),
          ok: false,
          errorCode: sql`case when ${schema.updaterRequests.sentAt} is null then 'EXPIRED' else 'LOST' end`,
        })
        .where(and(isNull(schema.updaterRequests.answeredAt), lt(schema.updaterRequests.requestedAt, stale)));
      const [row] = await tx
        .select({
          id: schema.updaterRequests.id,
          command: schema.updaterRequests.command,
          args: schema.updaterRequests.args,
          email: schema.users.email,
        })
        .from(schema.updaterRequests)
        .innerJoin(schema.users, eq(schema.users.id, schema.updaterRequests.requestedBy))
        .where(and(isNull(schema.updaterRequests.answeredAt), isNull(schema.updaterRequests.sentAt)))
        .orderBy(schema.updaterRequests.requestedAt)
        .limit(1)
        .for("update", { of: schema.updaterRequests, skipLocked: true });
      if (!row) return null;
      await tx
        .update(schema.updaterRequests)
        .set({ sentAt: now() })
        .where(eq(schema.updaterRequests.id, row.id));
      return row;
    });
    if (!picked) return handled;
    handled += 1;
    const command = picked.command as UpdaterCommand;
    let args: Record<string, string>;
    try {
      args = commandArgs(command, picked.args as Record<string, unknown>);
    } catch {
      await answer(db, picked.id, now(), false, "INVALID", null);
      continue;
    }
    const reply = await ask(
      command as AgentCommand,
      command === "check" ? {} : { ...args, by: picked.email },
    );
    const result = reply.ok ? reply.result : { message: reply.message };
    await answer(db, picked.id, now(), reply.ok, reply.ok ? null : reply.error, result);
    if (command === "check" && reply.ok) await storeCheck(db, reply.result, now());
    if (command !== "check")
      await recordAuditEvent(db, systemContext("job"), {
        section: "settings",
        action: reply.ok ? `updater_${command}_accepted` : `updater_${command}_refused`,
        entityType: "updater_request",
        entityId: picked.id,
        summaryRu: reply.ok
          ? `Сервер принял команду: ${commandLabel[command]}`
          : `Сервер не принял команду «${commandLabel[command]}»: ${reply.error}`,
        ...(reply.ok ? {} : { result: "error" as const, errorCode: reply.error }),
      });
    if (reply.ok && (command === "install" || command === "rollback")) await syncUpdater(db, ask, now());
  }
}

async function answer(
  db: DbExecutor,
  id: string,
  at: Date,
  ok: boolean,
  errorCode: string | null,
  result: unknown,
): Promise<void> {
  await asSystem(db, (tx) =>
    tx
      .update(schema.updaterRequests)
      .set({ answeredAt: at, ok, errorCode, result: result ?? null })
      .where(eq(schema.updaterRequests.id, id)),
  );
}

async function storeCheck(db: DbExecutor, raw: unknown, at: Date) {
  const parsed = checkSchema.safeParse(raw);
  if (!parsed.success) return null;
  await saveState(db, { lastCheck: parsed.data, lastCheckAt: at });
  return parsed.data;
}

/** A reboot in the agent's history has no id of its own: one from its time. */
function rebootId(startedAt: string): string {
  return "reboot-" + createHash("sha256").update(startedAt).digest("hex").slice(0, 16);
}

export interface Finished {
  runId: string;
  kind: "install" | "rollback" | "reboot";
  version: string | null;
  fromVersion: string | null;
  by: string | null;
  startedAt: Date;
  endedAt: Date | null;
  seconds: number | null;
  outcome: "done" | "rolled_back" | "aborted" | "failed" | "scheduled";
  message: string | null;
  /** The database changed (true), did not (false), or the agent could not tell (null). */
  migrated: boolean | null;
  beforeMigrationAt: Date | null;
  requiresReboot: boolean;
  steps: unknown[];
}

function finishedOf(run: AgentRun, steps: unknown[] = []): Finished | null {
  if (run.outcome === "running") return null;
  return {
    runId: run.id,
    kind: run.kind,
    version: run.version,
    fromVersion: run.from ?? null,
    by: run.by ?? null,
    startedAt: new Date(run.startedAt),
    endedAt: run.endedAt ? new Date(run.endedAt) : null,
    seconds: run.seconds ?? null,
    outcome: run.outcome,
    message: run.message ?? null,
    migrated: run.migrated ?? null,
    beforeMigrationAt: run.beforeMigrationAt ? new Date(run.beforeMigrationAt) : null,
    requiresReboot: run.requiresReboot ?? false,
    steps,
  };
}

/** What the owner reads on Telegram about a finished run (no addresses, no secrets). */
export function runTexts(run: Finished): {
  event: "serverUpdate" | "serverUpdateFailed";
  texts: NotificationTexts;
} {
  const v = run.version ? `v${run.version}` : "";
  if (run.kind === "reboot")
    return {
      event: "serverUpdate",
      texts: {
        ru: "Casa Prumo: сервер перезагружается по вашей команде. Панель вернётся через пару минут.",
        "pt-BR": "Casa Prumo: o servidor está reiniciando a seu pedido. O painel volta em uns dois minutos.",
      },
    };
  if (run.outcome === "done")
    return {
      event: "serverUpdate",
      texts:
        run.kind === "install"
          ? {
              ru: `Casa Prumo: панель обновлена до ${v}.${run.requiresReboot ? " Серверу нужна перезагрузка: Настройки → Сервер и обновления." : ""}`,
              "pt-BR": `Casa Prumo: painel atualizado para ${v}.${run.requiresReboot ? " O servidor precisa reiniciar: Configurações → Servidor e atualizações." : ""}`,
            }
          : {
              ru: `Casa Prumo: панель возвращена к версии ${v}.`,
              "pt-BR": `Casa Prumo: o painel voltou para a versão ${v}.`,
            },
    };
  const database =
    run.migrated === true
      ? {
          ru: " База уже изменена новой версией: прошлая версия работает на ней и всё внесённое сохранено. Восстановление базы панель сама не делает; если оно нужно, решите вы (RUNBOOK_RESTORE).",
          "pt-BR":
            " O banco já foi alterado pela nova versão: a versão anterior funciona nele e tudo o que foi lançado está salvo. O painel não restaura o banco sozinho; se for preciso, a decisão é sua (RUNBOOK_RESTORE).",
        }
      : run.migrated === null
        ? {
            ru: " Не удалось узнать, успела ли новая версия изменить базу. Панель не восстанавливает базу сама: проверьте Настройки → Сервер и обновления.",
            "pt-BR":
              " Não foi possível saber se a nova versão chegou a alterar o banco. O painel não restaura o banco sozinho: veja Configurações → Servidor e atualizações.",
          }
        : { ru: "", "pt-BR": "" };
  if (run.outcome === "rolled_back")
    return {
      event: "serverUpdateFailed",
      texts: {
        ru: `Casa Prumo: обновление до ${v} не удалось, панель сама вернулась к прошлой версии.${database.ru} Подробности: Настройки → Сервер и обновления.`,
        "pt-BR": `Casa Prumo: a atualização para ${v} falhou e o painel voltou sozinho para a versão anterior.${database["pt-BR"]} Detalhes: Configurações → Servidor e atualizações.`,
      },
    };
  if (run.outcome === "aborted")
    return {
      event: "serverUpdateFailed",
      texts: {
        ru: `Casa Prumo: обновление до ${v} остановлено до изменений (бэкап или проверка образа не прошли). Панель работает как раньше.`,
        "pt-BR": `Casa Prumo: a atualização para ${v} parou antes de qualquer mudança (backup ou verificação da imagem falhou). O painel segue como antes.`,
      },
    };
  return {
    event: "serverUpdateFailed",
    texts: {
      ru: `Casa Prumo: ${run.kind === "install" ? `обновление до ${v}` : "возврат к прошлой версии"} завершился ошибкой, и панель могла не запуститься. Проверьте её сейчас (RUNBOOK_UPDATE).`,
      "pt-BR": `Casa Prumo: ${run.kind === "install" ? `a atualização para ${v}` : "a volta à versão anterior"} terminou com erro e o painel pode não ter iniciado. Verifique agora (RUNBOOK_UPDATE).`,
    },
  };
}

function runSummary(run: Finished): string {
  const v = run.version ? `v${run.version}` : "";
  const from = run.fromVersion ? ` (была v${run.fromVersion})` : "";
  if (run.kind === "reboot")
    return `Перезагрузка сервера запланирована${run.message ? `: ${run.message}` : ""}`;
  const what = run.kind === "install" ? `Установка обновления ${v}${from}` : `Возврат к версии ${v}`;
  const outcome = {
    done: "завершена",
    rolled_back: "не удалась, панель вернулась к прошлой версии",
    aborted: "остановлена до изменений",
    failed: "завершилась ошибкой",
    scheduled: "запланирована",
  }[run.outcome];
  const database =
    run.outcome === "done" || run.outcome === "scheduled"
      ? ""
      : run.migrated === true
        ? "; база уже изменена новой версией, автоматически не восстанавливается"
        : run.migrated === null
          ? "; изменена ли база, неизвестно"
          : "";
  return `${what}: ${outcome}${database}${run.message ? ` (${run.message})` : ""}`;
}

/**
 * Copies the agent's state (`status`, `health`) into `updater_state`, and each
 * newly finished run into `update_runs`, the journal and, when it ended in the
 * last 24 hours, the owner's Telegram. Returns how many runs were new.
 */
export async function syncUpdater(db: DbExecutor, ask: AskAgent, now: Date = new Date()) {
  const [statusReply, healthReply] = [await ask("status"), await ask("health")];
  if (!statusReply.ok) {
    await saveState(db, { syncError: statusReply.error });
    return { reached: false, newRuns: 0 };
  }
  const status = statusSchema.safeParse(statusReply.result);
  const health = healthReply.ok ? healthSchema.safeParse(healthReply.result) : null;
  if (!status.success) {
    await saveState(db, { syncError: "BAD_ANSWER" });
    return { reached: false, newRuns: 0 };
  }
  const current = status.data.run;
  await saveState(db, {
    run: current,
    previousVersion: status.data.previous?.version ?? null,
    health: health?.success ? health.data : null,
    syncedAt: now,
    syncError: health && !health.success ? "BAD_ANSWER" : healthReply.ok ? null : healthReply.error,
  });

  const finished: Finished[] = [];
  for (const entry of status.data.history) {
    if (entry.kind === "reboot") {
      finished.push({
        runId: rebootId(entry.startedAt),
        kind: "reboot",
        version: null,
        fromVersion: null,
        by: entry.by ?? null,
        startedAt: new Date(entry.startedAt),
        endedAt: new Date(entry.startedAt),
        seconds: null,
        outcome: "scheduled",
        message: entry.at === "now" ? "сейчас" : `на ${entry.at}`,
        migrated: false,
        beforeMigrationAt: null,
        requiresReboot: false,
        steps: [],
      });
      continue;
    }
    const run = finishedOf(entry, current && current.id === entry.id ? (current.steps ?? []) : []);
    if (run) finished.push(run);
  }

  let newRuns = 0;
  for (const run of finished) {
    const inserted = await asSystem(db, async (tx) => {
      const [person] = run.by
        ? await tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(sql`lower(${schema.users.email}) = lower(${run.by})`)
            .limit(1)
        : [];
      const [row] = await tx
        .insert(schema.updateRuns)
        .values({
          runId: run.runId,
          kind: run.kind,
          version: run.version,
          fromVersion: run.fromVersion,
          requestedBy: person?.id ?? null,
          startedAt: run.startedAt,
          endedAt: run.endedAt,
          seconds: run.seconds,
          outcome: run.outcome,
          message: run.message?.slice(0, 2000) ?? null,
          migrated: run.migrated,
          beforeMigrationAt: run.beforeMigrationAt,
          requiresReboot: run.requiresReboot,
          steps: run.steps,
        })
        .onConflictDoNothing()
        .returning({ runId: schema.updateRuns.runId });
      return Boolean(row);
    });
    if (!inserted) continue;
    newRuns += 1;
    const failed = run.outcome !== "done" && run.outcome !== "scheduled";
    await recordAuditEvent(db, systemContext("job"), {
      section: "settings",
      action:
        run.kind === "reboot"
          ? "server_reboot"
          : run.kind === "install"
            ? "update_install"
            : "update_rollback",
      entityType: "update_run",
      entityId: run.runId,
      summaryRu: runSummary(run),
      diff: {
        after: {
          kind: run.kind,
          version: run.version,
          from: run.fromVersion,
          outcome: run.outcome,
          migrated: run.migrated,
          beforeMigrationAt: run.beforeMigrationAt?.toISOString() ?? null,
          seconds: run.seconds,
        },
      },
      ...(failed ? { result: "error" as const, errorCode: `UPDATE_${run.outcome.toUpperCase()}` } : {}),
    });
    const ended = run.endedAt ?? run.startedAt;
    if (now.getTime() - ended.getTime() <= ANNOUNCE_WINDOW_MS) {
      const { event, texts } = runTexts(run);
      await queueNotification(db, { event, entityType: "update_run", entityId: run.runId, texts }, now);
    }
  }
  return { reached: true, newRuns };
}

/** The night check (04:30): the newest release, and one Telegram message per new version. */
export async function dailyUpdateCheck(db: DbExecutor, ask: AskAgent, now: Date = new Date()) {
  const reply = await ask("check");
  if (!reply.ok) {
    await saveState(db, { syncError: reply.error });
    return { checked: false, announced: null };
  }
  const check = await storeCheck(db, reply.result, now);
  if (!check?.updateAvailable) return { checked: true, announced: null };
  const version = check.latest.version;
  const announce = await asSystem(db, async (tx) => {
    const [state] = await tx
      .select({ announced: schema.updaterState.announcedVersion })
      .from(schema.updaterState)
      .where(eq(schema.updaterState.id, 1))
      .for("update");
    if (state?.announced === version) return false;
    await tx
      .update(schema.updaterState)
      .set({ announcedVersion: version })
      .where(eq(schema.updaterState.id, 1));
    return true;
  });
  if (!announce) return { checked: true, announced: null };
  const migrations = check.migrationsSinceCurrent?.length ?? check.latest.migrations?.length ?? 0;
  await queueNotification(
    db,
    {
      event: "serverUpdate",
      entityType: "release",
      entityId: version,
      texts: {
        ru: `Casa Prumo: вышла версия v${version}${migrations > 0 ? ` (изменения базы: ${migrations})` : ""}. Установить: Настройки → Сервер и обновления.`,
        "pt-BR": `Casa Prumo: saiu a versão v${version}${migrations > 0 ? ` (mudanças no banco: ${migrations})` : ""}. Para instalar: Configurações → Servidor e atualizações.`,
      },
    },
    now,
  );
  return { checked: true, announced: version };
}
