import { runAuditChainCheck, systemContext } from "@/server/audit";
import type { JobDefinition } from "./types";

/** What the job does when the chain is broken; BACKEND §5 sends it to the owner as urgent. */
export type ChainBreakAlert = (brokenAt: { seq: number; id: string; reason: string }) => Promise<void> | void;

/**
 * Until the Telegram adapter and notification rules exist (B-30, B-32) the alert goes to the
 * worker's log at error level.
 * TODO(B-32): send it to the owner as an urgent Telegram notification.
 */
export const logChainBreak: ChainBreakAlert = (brokenAt) => {
  console.error(JSON.stringify({ level: "error", msg: "audit journal hash chain is broken", ...brokenAt }));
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
      if (!check.ok) await onBreak(check.brokenAt);
    },
  };
}

/** BACKEND §5 `audit_chain_check`, B-03's `runAuditChainCheck` on the worker's schedule. */
export const auditChainCheck = auditChainCheckJob();
