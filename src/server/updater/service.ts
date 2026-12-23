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
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { recordAuditEvent, systemContext, type AuditRecorder } from "@/server/audit";
import type { DbExecutor } from "@/server/audit/types";
import { queueNotification, type NotificationTexts } from "@/server/notifications/outbox";
import { afterQuietHours, QUIET_HOURS } from "@/server/notifications/rules";
import { loadQuietHours, type QuietHours } from "@/server/notifications/settings";
import {
  checkSchema,
  healthSchema,
  readStatus,
  type AgentCheck,
  type AgentCommand,
  type AgentHealth,
  type AgentRebootEntry,
  type AgentRun,
  type AskAgent,
} from "./agent";

export type UpdaterCommand = "check" | "install" | "rollback" | "reboot";

export class UpdaterError extends Error {
  /** STALE: the version the owner confirmed to go back to is no longer the one the agent keeps. */
  readonly code: "BUSY" | "INVALID" | "STALE";
  constructor(code: "BUSY" | "INVALID" | "STALE", message: string) {
    super(message);
    this.code = code;
  }
}

/** A request the worker has not sent within this is not sent at all: an install must not start late. */
export const REQUEST_TTL_MS = 5 * 60_000;
/** Runs that ended longer ago than this are recorded quietly (a first sync on an older server); a failure is always told. */
const ANNOUNCE_WINDOW_MS = 24 * 3_600_000;
/** Times in messages, as the business reads them. */
const TIME_ZONE = "America/Sao_Paulo";

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** The arguments a command may carry, checked; throws INVALID otherwise. */
export function commandArgs(command: UpdaterCommand, input: Record<string, unknown>): Record<string, string> {
  if (command === "install") {
    if (typeof input.version !== "string" || !VERSION.test(input.version))
      throw new UpdaterError("INVALID", "The version is X.Y.Z");
    return { version: input.version };
  }
  if (command === "rollback") {
    // The version the owner saw and confirmed: the worker sends the rollback only while it is still the one kept.
    if (typeof input.version !== "string" || !VERSION.test(input.version))
      throw new UpdaterError("INVALID", "The version to go back to is X.Y.Z");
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
  if (command === "rollback") {
    const [state] = await tx
      .select({ previous: schema.updaterState.previousVersion })
      .from(schema.updaterState)
      .where(eq(schema.updaterState.id, 1))
      .limit(1);
    if (state?.previous !== args.version)
      throw new UpdaterError("STALE", "The version to go back to has changed since the page was opened");
  }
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
          ? `Запрошен возврат к версии v${args.version} (пароль и 2FA подтверждены)`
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

/** Writes `updater_state` (one row) in the caller's system-scope transaction. */
async function saveStateIn(tx: DbExecutor, values: Partial<typeof schema.updaterState.$inferInsert>) {
  await tx
    .insert(schema.updaterState)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: schema.updaterState.id, set: values });
}

async function saveState(
  db: DbExecutor,
  values: Partial<typeof schema.updaterState.$inferInsert>,
): Promise<void> {
  await asSystem(db, (tx) => saveStateIn(tx, values));
}

/**
 * Sends the waiting requests to the agent, oldest first, and writes the answer
 * into each, with its journal entry, in one transaction. A request older than
 * 5 minutes, or one sent before the worker stopped without an answer, is
 * answered EXPIRED or LOST and never sent (again). A request the agent got but
 * did not answer is NO_ANSWER: it may be running, so the state is read at once.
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
      const dropped = await tx
        .update(schema.updaterRequests)
        .set({
          answeredAt: now(),
          ok: false,
          errorCode: sql`case when ${schema.updaterRequests.sentAt} is null then 'EXPIRED' else 'LOST' end`,
        })
        .where(and(isNull(schema.updaterRequests.answeredAt), lt(schema.updaterRequests.requestedAt, stale)))
        .returning({
          id: schema.updaterRequests.id,
          command: schema.updaterRequests.command,
          errorCode: schema.updaterRequests.errorCode,
        });
      for (const row of dropped) {
        const label = commandLabel[row.command as UpdaterCommand] ?? row.command;
        await recordAuditEvent(tx, systemContext("job"), {
          section: "settings",
          action: `updater_${row.command}_dropped`,
          entityType: "updater_request",
          entityId: row.id,
          summaryRu:
            row.errorCode === "EXPIRED"
              ? `Команда «${label}» не отправлена серверу за 5 минут и отменена, она не выполнялась`
              : `Команда «${label}» была отправлена, но ответ не получен: принята ли она, смотрите историю обновлений`,
          result: "error",
          errorCode: row.errorCode ?? "EXPIRED",
        });
      }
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
      await asSystem(db, (tx) => answerIn(tx, picked.id, now(), false, "INVALID", null));
      continue;
    }
    // A rollback goes only to the version the owner confirmed: the agent's own target is read first.
    if (command === "rollback") {
      const status = await ask("status");
      const read = status.ok ? readStatus(status.result) : null;
      // Not known when the server could not be asked: say so, never "nothing to go back to".
      const notAsked = !read;
      const kept = read?.previous?.version ?? null;
      if (notAsked || kept !== args.version) {
        const code = notAsked ? "STATUS_UNAVAILABLE" : "PREVIOUS_CHANGED";
        const why = status.ok ? "BAD_ANSWER" : status.error;
        await asSystem(db, async (tx) => {
          await answerIn(tx, picked.id, now(), false, code, {
            message: notAsked
              ? `The server could not be asked which version it keeps (${why}); the rollback was not sent`
              : kept
                ? `The agent now keeps ${kept}`
                : "The agent keeps no earlier version",
          });
          await recordAuditEvent(tx, systemContext("job"), {
            section: "settings",
            action: "updater_rollback_refused",
            entityType: "updater_request",
            entityId: picked.id,
            summaryRu: notAsked
              ? `Возврат к v${args.version} не отправлен: не удалось спросить сервер, какая версия для возврата (${why})`
              : `Возврат к v${args.version} не отправлен: на сервере сейчас для возврата ${kept ? `v${kept}` : "нет версии"}`,
            result: "error",
            errorCode: notAsked ? why : code,
          });
        });
        continue;
      }
    }
    const reply = await ask(
      command as AgentCommand,
      command === "check"
        ? {}
        : command === "rollback"
          ? { by: picked.email }
          : { ...args, by: picked.email },
    );
    // Sent, but no usable answer: the command may be running, so it is "unknown", never "refused".
    const unknown = !reply.ok && (reply.error === "NO_ANSWER" || reply.error === "BAD_ANSWER");
    await asSystem(db, async (tx) => {
      await answerIn(
        tx,
        picked.id,
        now(),
        reply.ok,
        reply.ok ? null : reply.error,
        reply.ok ? reply.result : { message: reply.message },
      );
      if (command === "check" && reply.ok) await storeCheckIn(tx, reply.result, now());
      await recordAuditEvent(tx, systemContext("job"), {
        section: "settings",
        action: reply.ok
          ? `updater_${command}_accepted`
          : unknown
            ? `updater_${command}_unanswered`
            : `updater_${command}_refused`,
        entityType: "updater_request",
        entityId: picked.id,
        summaryRu: reply.ok
          ? command === "check"
            ? "Проверка обновлений выполнена"
            : `Сервер принял команду: ${commandLabel[command]}`
          : unknown
            ? `Сервер получил команду «${commandLabel[command]}», но понятного ответа не пришло: принята ли она, смотрите историю обновлений`
            : `Сервер не принял команду «${commandLabel[command]}»: ${reply.error}`,
        ...(reply.ok ? {} : { result: "error" as const, errorCode: reply.error }),
      });
    });
    // The screen follows from the synced state: a restart shows its time and «Отменить» at once.
    if ((reply.ok || unknown) && command !== "check") await syncUpdater(db, ask, now());
  }
}

async function answerIn(
  tx: DbExecutor,
  id: string,
  at: Date,
  ok: boolean,
  errorCode: string | null,
  result: unknown,
): Promise<void> {
  await tx
    .update(schema.updaterRequests)
    .set({ answeredAt: at, ok, errorCode, result: result ?? null })
    .where(eq(schema.updaterRequests.id, id));
}

async function storeCheckIn(tx: DbExecutor, raw: unknown, at: Date): Promise<AgentCheck | null> {
  const parsed = checkSchema.safeParse(raw);
  if (!parsed.success) return null;
  await saveStateIn(tx, { lastCheck: parsed.data, lastCheckAt: at });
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
  outcome: "done" | "rolled_back" | "aborted" | "failed" | "scheduled" | "cancelled";
  message: string | null;
  /** The database changed (true), did not (false), or the agent could not tell (null). */
  migrated: boolean | null;
  beforeMigrationAt: Date | null;
  requiresReboot: boolean;
  /** A reboot: when it happens (null: now, or cancelled). */
  rebootAt?: Date | null;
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
    // An abort changed nothing; an older agent left it empty.
    migrated: run.outcome === "aborted" ? false : (run.migrated ?? null),
    beforeMigrationAt: run.beforeMigrationAt ? new Date(run.beforeMigrationAt) : null,
    requiresReboot: run.requiresReboot ?? false,
    steps,
  };
}

function rebootOf(entry: AgentRebootEntry): Finished {
  const later = entry.outcome === "scheduled" && entry.at !== "now" && entry.rebootAt;
  return {
    runId: rebootId(entry.startedAt),
    kind: "reboot",
    version: null,
    fromVersion: null,
    by: entry.by ?? null,
    startedAt: new Date(entry.startedAt),
    endedAt: new Date(entry.startedAt),
    seconds: null,
    outcome: entry.outcome,
    message: entry.outcome === "cancelled" ? "отменена" : later ? `на ${entry.at}` : "сейчас",
    migrated: false,
    beforeMigrationAt: null,
    requiresReboot: false,
    rebootAt: later ? new Date(entry.rebootAt!) : null,
    steps: [],
  };
}

/** "22/12 às 04:15" / "22.12 в 04:15", in the business's time zone. */
function whenText(at: Date, locale: "ru" | "pt-BR"): string {
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "pt-BR", { timeZone: TIME_ZONE, ...options }).format(
      at,
    );
  const day = part({ day: "2-digit", month: "2-digit" });
  const time = part({ hour: "2-digit", minute: "2-digit", hour12: false });
  return locale === "ru" ? `${day} в ${time}` : `${day} às ${time}`;
}

/** What is said about the database after an install that did not finish (§18: say it clearly). */
function databaseTexts(run: Finished): NotificationTexts {
  if (run.kind !== "install" || run.migrated === false) return { ru: "", "pt-BR": "" };
  if (run.migrated === true)
    return run.outcome === "failed"
      ? {
          ru: " База уже изменена новой версией. Панель не восстанавливает базу сама; если понадобится, восстановление запускаете вы (RUNBOOK_RESTORE).",
          "pt-BR":
            " O banco já foi alterado pela nova versão. O painel não restaura o banco sozinho; se for preciso, a restauração é decisão sua (RUNBOOK_RESTORE).",
        }
      : {
          ru: " База уже изменена новой версией: прошлая версия работает на ней и всё внесённое сохранено. Восстановление базы панель сама не делает; если оно нужно, решите вы (RUNBOOK_RESTORE).",
          "pt-BR":
            " O banco já foi alterado pela nova versão: a versão anterior funciona nele e tudo o que foi lançado está salvo. O painel não restaura o banco sozinho; se for preciso, a decisão é sua (RUNBOOK_RESTORE).",
        };
  return {
    ru: " Не удалось узнать, успела ли новая версия изменить базу. Панель не восстанавливает базу сама: проверьте Настройки → Сервер и обновления.",
    "pt-BR":
      " Não foi possível saber se a nova versão chegou a alterar o banco. O painel não restaura o banco sozinho: veja Configurações → Servidor e atualizações.",
  };
}

/**
 * When to look at the server if the report after a restart at `at` has not come. The report that
 * all services run is not urgent, so a restart in quiet hours sends it when they end; only a
 * problem is told at once (BACKEND §16.3, §18.3).
 */
function reportWait(at: Date, quiet: QuietHours): NotificationTexts {
  const due = afterQuietHours(at, quiet);
  if (due.getTime() === at.getTime())
    return {
      ru: "Если через 15 минут после перезагрузки не придёт отчёт, проверьте сервер.",
      "pt-BR": "Se 15 minutos depois do reinício não chegar um relatório, verifique o servidor.",
    };
  const by = new Date(due.getTime() + 15 * 60_000);
  return {
    ru: `Это тихие часы: о проблеме сообщу сразу, а отчёт, что всё работает, придёт ${whenText(due, "ru")}. Если до ${whenText(by, "ru")} отчёта нет, проверьте сервер.`,
    "pt-BR": `É horário de silêncio: um problema é avisado na hora, e o relatório de que tudo funciona chega ${whenText(due, "pt-BR")}. Se até ${whenText(by, "pt-BR")} não chegar, verifique o servidor.`,
  };
}

/**
 * What the owner reads on Telegram about a finished run (no addresses, no secrets). `quiet`:
 * the quiet hours, for what a restart message says about its report.
 */
export function runTexts(
  run: Finished,
  quiet: QuietHours = { ...QUIET_HOURS },
): {
  event: "serverUpdate" | "serverUpdateFailed";
  texts: NotificationTexts;
} {
  const v = run.version ? `v${run.version}` : "";
  if (run.kind === "reboot") {
    if (run.outcome === "cancelled")
      return {
        event: "serverUpdate",
        texts: {
          ru: "Casa Prumo: запланированная перезагрузка сервера отменена.",
          "pt-BR": "Casa Prumo: o reinício programado do servidor foi cancelado.",
        },
      };
    if (run.rebootAt) {
      const wait = reportWait(run.rebootAt, quiet);
      return {
        event: "serverUpdate",
        texts: {
          ru: `Casa Prumo: перезагрузка сервера запланирована на ${whenText(run.rebootAt, "ru")}. Панель будет недоступна пару минут. Отменить: Настройки → Сервер и обновления. ${wait.ru}`,
          "pt-BR": `Casa Prumo: reinício do servidor programado para ${whenText(run.rebootAt, "pt-BR")}. O painel fica fora do ar por uns dois minutos. Para cancelar: Configurações → Servidor e atualizações. ${wait["pt-BR"]}`,
        },
      };
    }
    const wait = reportWait(run.startedAt, quiet);
    return {
      event: "serverUpdate",
      texts: {
        ru: `Casa Prumo: сервер перезагружается по вашей команде. Панель вернётся через пару минут. ${wait.ru}`,
        "pt-BR": `Casa Prumo: o servidor está reiniciando a seu pedido. O painel volta em uns dois minutos. ${wait["pt-BR"]}`,
      },
    };
  }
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
  const database = databaseTexts(run);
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
        ru: `Casa Prumo: обновление до ${v} остановлено до изменений (бэкап или проверка не прошли). Панель и база работают как раньше.`,
        "pt-BR": `Casa Prumo: a atualização para ${v} parou antes de qualquer mudança (backup ou verificação falhou). O painel e o banco seguem como antes.`,
      },
    };
  return {
    event: "serverUpdateFailed",
    texts: {
      ru: `Casa Prumo: ${run.kind === "install" ? `обновление до ${v}` : "возврат к прошлой версии"} завершился ошибкой, и панель могла не запуститься. Проверьте её сейчас (RUNBOOK_UPDATE).${database.ru}`,
      "pt-BR": `Casa Prumo: ${run.kind === "install" ? `a atualização para ${v}` : "a volta à versão anterior"} terminou com erro e o painel pode não ter iniciado. Verifique agora (RUNBOOK_UPDATE).${database["pt-BR"]}`,
    },
  };
}

function runSummary(run: Finished): string {
  const v = run.version ? `v${run.version}` : "";
  const from = run.fromVersion ? ` (была v${run.fromVersion})` : "";
  if (run.kind === "reboot")
    return run.outcome === "cancelled"
      ? "Запланированная перезагрузка сервера отменена"
      : run.rebootAt
        ? `Перезагрузка сервера запланирована на ${whenText(run.rebootAt, "ru")}`
        : "Перезагрузка сервера: сейчас";
  const what = run.kind === "install" ? `Установка обновления ${v}${from}` : `Возврат к версии ${v}`;
  const outcome = {
    done: "завершена",
    rolled_back: "не удалась, панель вернулась к прошлой версии",
    aborted: "остановлена до изменений",
    failed: "завершилась ошибкой",
    scheduled: "запланирована",
    cancelled: "отменена",
  }[run.outcome];
  const database =
    run.kind !== "install" || (run.outcome !== "rolled_back" && run.outcome !== "failed")
      ? ""
      : run.migrated === true
        ? "; база уже изменена новой версией, автоматически не восстанавливается"
        : run.migrated === null
          ? "; изменена ли база, неизвестно"
          : "; база не изменена";
  return `${what}: ${outcome}${database}${run.message ? ` (${run.message})` : ""}`;
}

/**
 * Copies the agent's state (`status`, `health`) into `updater_state`, and each
 * newly finished run into `update_runs`, the journal and the owner's Telegram,
 * all three in one transaction, so a worker stopped in between cannot lose the
 * journal entry or the message. A run that ended more than 24 hours ago is told
 * only when it failed. Returns how many runs were new.
 */
export async function syncUpdater(db: DbExecutor, ask: AskAgent, now: Date = new Date()) {
  const [statusReply, healthReply] = [await ask("status"), await ask("health")];
  if (!statusReply.ok) {
    await saveState(db, { syncError: statusReply.error });
    await reportRestart(db, "unreachable", now);
    return { reached: false, newRuns: 0 };
  }
  const status = readStatus(statusReply.result);
  const health = healthReply.ok ? healthSchema.safeParse(healthReply.result) : null;
  if (!status) {
    await saveState(db, { syncError: "BAD_ANSWER" });
    return { reached: false, newRuns: 0 };
  }
  if (status.skipped > 0)
    console.warn(`[updater] ${status.skipped} history entr${status.skipped === 1 ? "y" : "ies"} left out`);
  const current = status.run;
  await saveState(db, {
    run: current,
    previousVersion: status.previous?.version ?? null,
    health: health?.success ? health.data : null,
    syncedAt: now,
    syncError: health && !health.success ? "BAD_ANSWER" : healthReply.ok ? null : healthReply.error,
  });

  const finished: Finished[] = [];
  for (const entry of status.history) {
    if (entry.kind === "reboot") {
      finished.push(rebootOf(entry));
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
      if (!row) return false;
      const failed = run.outcome !== "done" && run.outcome !== "scheduled" && run.outcome !== "cancelled";
      await recordAuditEvent(tx, systemContext("job"), {
        section: "settings",
        action:
          run.kind === "reboot"
            ? run.outcome === "cancelled"
              ? "server_reboot_cancelled"
              : "server_reboot"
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
            rebootAt: run.rebootAt?.toISOString() ?? null,
            seconds: run.seconds,
          },
        },
        ...(failed ? { result: "error" as const, errorCode: `UPDATE_${run.outcome.toUpperCase()}` } : {}),
      });
      const ended = run.endedAt ?? run.startedAt;
      if (failed || now.getTime() - ended.getTime() <= ANNOUNCE_WINDOW_MS) {
        const { event, texts } = runTexts(run, await loadQuietHours(tx, now));
        await queueNotification(tx, { event, entityType: "update_run", entityId: run.runId, texts }, now, {
          inTransaction: true,
        });
      }
      return true;
    });
    if (inserted) newRuns += 1;
  }
  await reportRestart(db, health?.success ? health.data : health ? "bad_answer" : "unreachable", now);
  return { reached: true, newRuns };
}

/** After a restart the stack gets this long to come up before a problem is told. */
const RESTART_GRACE_MS = 10 * 60_000;
/** A restart asked for longer ago than this is not followed any more. */
const RESTART_FOLLOW_MS = 26 * 3_600_000;

/** The stack's services the restart report checks, as the agent's own health watch does (B-43a). */
const MUST_BE_HEALTHY = ["postgres", "backup-agent", "storage", "app"] as const;
const MUST_RUN = ["worker", "caddy"] as const;

/** What the worker read from the agent's `health`: the answer, no answer, or an answer in an unknown shape. */
export type HealthReading = AgentHealth | "unreachable" | "bad_answer";

/**
 * What is wrong with the stack, or null when every named service is there and runs (and is
 * healthy where it must be). A service that is missing is a problem; anything not named, such
 * as the `migrate` service that runs once at each start and stays finished, is not looked at.
 */
export function stackProblem(health: HealthReading): NotificationTexts | null {
  if (health === "unreachable")
    return { ru: "агент обновлений не отвечает", "pt-BR": "o agente de atualizações não responde" };
  if (health === "bad_answer")
    return {
      ru: "агент обновлений ответил в незнакомом формате",
      "pt-BR": "o agente de atualizações respondeu num formato desconhecido",
    };
  if (health.containersError)
    return { ru: "список сервисов недоступен", "pt-BR": "a lista de serviços não está disponível" };
  const byName = new Map(health.containers.map((c) => [c.service, c]));
  const bad: string[] = [];
  for (const name of [...MUST_BE_HEALTHY, ...MUST_RUN]) {
    const c = byName.get(name);
    if (!c) bad.push(`${name} (—)`);
    else if (c.state !== "running") bad.push(`${name} (${c.state ?? "?"})`);
    else if ((MUST_BE_HEALTHY as readonly string[]).includes(name) && c.health !== "healthy")
      bad.push(`${name} (${c.health ?? "no healthcheck"})`);
  }
  if (bad.length === 0) return null;
  return { ru: bad.join(", "), "pt-BR": bad.join(", ") };
}

/**
 * The health report after a restart from the panel (§18.3): once the server has
 * started again after the restart the owner asked for (its uptime, from the
 * server's own minute in `server_metrics`, begins after the request), the owner
 * is told on Telegram that all services run, or, if they still do not 10 minutes
 * after the start, which ones do not (urgent). Told once per restart, with its
 * journal entry, in one transaction.
 */
export async function reportRestart(db: DbExecutor, health: HealthReading, now: Date = new Date()) {
  return asSystem(db, async (tx) => {
    const reboots = await tx
      .select({
        runId: schema.updateRuns.runId,
        outcome: schema.updateRuns.outcome,
        startedAt: schema.updateRuns.startedAt,
      })
      .from(schema.updateRuns)
      .where(
        and(
          eq(schema.updateRuns.kind, "reboot"),
          sql`${schema.updateRuns.startedAt} > ${new Date(now.getTime() - RESTART_FOLLOW_MS)}`,
        ),
      )
      .orderBy(desc(schema.updateRuns.startedAt))
      .limit(1)
      // The minute job and the request loop can sync at once: the restart's row is locked, so the
      // second waits and then finds the first one's message, and the owner is told once.
      .for("update");
    const asked = reboots[0];
    // The newest restart entry decides: a cancellation after it means no restart is expected.
    if (!asked || asked.outcome !== "scheduled") return null;
    const [told] = await tx
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.entityType, "server_restart"),
          eq(schema.notificationOutbox.entityId, asked.runId),
        ),
      )
      .limit(1);
    if (told) return null;
    const [minute] = await tx
      .select({ ts: schema.serverMetrics.ts, uptime: schema.serverMetrics.uptimeSeconds })
      .from(schema.serverMetrics)
      .where(eq(schema.serverMetrics.resolution, "minute"))
      .orderBy(desc(schema.serverMetrics.ts))
      .limit(1);
    if (!minute || minute.uptime === null || now.getTime() - minute.ts.getTime() > 5 * 60_000) return null;
    const bootedAt = new Date(minute.ts.getTime() - minute.uptime * 1000);
    if (bootedAt.getTime() <= asked.startedAt.getTime()) return null; // not restarted yet
    const problem = stackProblem(health);
    if (problem && now.getTime() - bootedAt.getTime() < RESTART_GRACE_MS) return null; // still starting
    const running = typeof health === "object" ? health.version : null;
    const version = running ? ` (панель v${running})` : "";
    const versionPt = running ? ` (painel v${running})` : "";
    // The message may wait for the end of quiet hours: it names the moment it reports on.
    const at = { ru: whenText(bootedAt, "ru"), "pt-BR": whenText(bootedAt, "pt-BR") };
    await recordAuditEvent(tx, systemContext("job"), {
      section: "settings",
      action: problem ? "server_restart_unhealthy" : "server_restart_healthy",
      entityType: "update_run",
      entityId: asked.runId,
      summaryRu: problem
        ? `Сервер перезагрузился ${at.ru}, но не всё работает: ${problem.ru}`
        : `Сервер перезагрузился ${at.ru}, все сервисы работают${version}`,
      diff: { after: { bootedAt: bootedAt.toISOString(), problem: problem?.ru ?? null } },
      ...(problem ? { result: "error" as const, errorCode: "RESTART_UNHEALTHY" } : {}),
    });
    await queueNotification(
      tx,
      {
        event: problem ? "serverUpdateFailed" : "serverUpdate",
        entityType: "server_restart",
        entityId: asked.runId,
        texts: problem
          ? {
              ru: `Casa Prumo: сервер перезагрузился ${at.ru}, но не всё работает: ${problem.ru}. Проверьте Настройки → Сервер и обновления (RUNBOOK_UPDATE).`,
              "pt-BR": `Casa Prumo: o servidor reiniciou ${at["pt-BR"]}, mas nem tudo funciona: ${problem["pt-BR"]}. Veja Configurações → Servidor e atualizações (RUNBOOK_UPDATE).`,
            }
          : {
              ru: `Casa Prumo: сервер перезагрузился ${at.ru}, все сервисы работают${version}.`,
              "pt-BR": `Casa Prumo: o servidor reiniciou ${at["pt-BR"]} e todos os serviços funcionam${versionPt}.`,
            },
      },
      now,
      { inTransaction: true },
    );
    return problem ? "unhealthy" : "healthy";
  });
}

/**
 * The night check (04:30): the newest release, and one Telegram message per new
 * version, naming the one that can be installed next. The check, the announced
 * version and the message are written together.
 */
export async function dailyUpdateCheck(db: DbExecutor, ask: AskAgent, now: Date = new Date()) {
  const reply = await ask("check");
  if (!reply.ok) {
    await saveState(db, { syncError: reply.error });
    return { checked: false, announced: null };
  }
  return asSystem(db, async (tx) => {
    const check = await storeCheckIn(tx, reply.result, now);
    if (!check?.updateAvailable) return { checked: true, announced: null };
    const latest = check.latest.version;
    const next = check.next ?? latest;
    const [state] = await tx
      .select({ announced: schema.updaterState.announcedVersion })
      .from(schema.updaterState)
      .where(eq(schema.updaterState.id, 1))
      .for("update");
    if (state?.announced === latest) return { checked: true, announced: null };
    await tx
      .update(schema.updaterState)
      .set({ announcedVersion: latest })
      .where(eq(schema.updaterState.id, 1));
    const migrations = check.migrationsSinceCurrent?.length ?? check.latest.migrations?.length ?? 0;
    const first = next !== latest;
    await queueNotification(
      tx,
      {
        event: "serverUpdate",
        entityType: "release",
        entityId: latest,
        texts: {
          ru: first
            ? `Casa Prumo: вышла версия v${latest}. Сначала нужно установить v${next}, она меняет базу. Установить: Настройки → Сервер и обновления.`
            : `Casa Prumo: вышла версия v${latest}${migrations > 0 ? ` (изменения базы: ${migrations})` : ""}. Установить: Настройки → Сервер и обновления.`,
          "pt-BR": first
            ? `Casa Prumo: saiu a versão v${latest}. Antes é preciso instalar a v${next}, que muda o banco. Para instalar: Configurações → Servidor e atualizações.`
            : `Casa Prumo: saiu a versão v${latest}${migrations > 0 ? ` (mudanças no banco: ${migrations})` : ""}. Para instalar: Configurações → Servidor e atualizações.`,
        },
      },
      now,
      { inTransaction: true },
    );
    return { checked: true, announced: latest };
  });
}
