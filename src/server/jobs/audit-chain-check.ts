import { runAuditChainCheck, systemContext, type DbExecutor } from "@/server/audit";
import { queueNotification } from "@/server/notifications/outbox";
import type { JobDefinition } from "./types";

/** What the job does when the chain is broken; BACKEND §5 sends it to the owner as urgent. */
export type ChainBreakAlert = (
  brokenAt: { seq: number; id: string; reason: string },
  db: DbExecutor,
) => Promise<void> | void;

/**
 * The worker's log at error level, and an urgent Telegram message to every active owner through
 * the notification queue (B-32a, event `auditChainBroken`, which cannot be switched off or delayed
 * by quiet hours). The message names the entry where the chain breaks, never its content.
 */
export const logChainBreak: ChainBreakAlert = async (brokenAt, db) => {
  console.error(JSON.stringify({ level: "error", msg: "audit journal hash chain is broken", ...brokenAt }));
  try {
    await queueNotification(db, {
      event: "auditChainBroken",
      entityType: "audit_events",
      entityId: String(brokenAt.seq),
      texts: {
        ru: `Casa Prumo: СРОЧНО. Проверка журнала действий нашла нарушенную цепочку на записи №${brokenAt.seq}. Записи могли изменить в обход панели. Ничего не удаляйте и проверьте журнал и бэкапы.`,
        "pt-BR": `Casa Prumo: URGENTE. A verificação do registro de atividades encontrou a cadeia quebrada no registro nº ${brokenAt.seq}. Os registros podem ter sido alterados fora do painel. Não apague nada e confira o registro e os backups.`,
      },
    });
  } catch (error) {
    console.error("[notify] chain-break alert not queued:", (error as Error).name);
  }
};

/** Builds the nightly chain check with the given alert (tests pass their own). */
export function auditChainCheckJob(onBreak: ChainBreakAlert = logChainBreak): JobDefinition {
  return {
    name: "audit_chain_check",
    description: "Checks the activity journal's hash chain every night and journals the result",
    // BACKEND §5: 00:20 daily, America/Sao_Paulo.
    schedule: "20 0 * * *",
    // Reads the whole journal; give it more time than the default as the journal grows.
    timeoutSeconds: 1800,
    async run({ db }) {
      const check = await runAuditChainCheck(db, systemContext("job"));
      // A broken chain is a finding, not a failed run: retrying would only add more entries.
      if (!check.ok) await onBreak(check.brokenAt, db);
    },
  };
}

/** BACKEND §5 `audit_chain_check`, B-03's `runAuditChainCheck` on the worker's schedule. */
export const auditChainCheck = auditChainCheckJob();
