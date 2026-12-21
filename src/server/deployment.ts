/**
 * The test deployment (owner, Dec 21): the real sign-in and the database (`CP_DATA_SOURCE=db`)
 * on Vercel over a test Neon database, until the panel moves to the company's own server.
 * Vercel sets `VERCEL=1` itself; the server never has it (docs/RUNBOOK_INSTALL.md).
 *
 * There is no background worker there (Telegram, reminders, review requests, Pix reconciliation,
 * the margin and journal jobs), no file storage (photos, quote PDFs, receipts answer
 * FILE_STORAGE_OFF), no mailbox, no backups and no updater agent. Screens that would show those
 * say so (Settings), instead of looking live. Read at request time, never at build time.
 */
type Env = Readonly<Record<string, string | undefined>>;

export function isTestDeployment(env: Env = process.env): boolean {
  return env.VERCEL === "1" && env.CP_DATA_SOURCE?.trim().toLowerCase() === "db";
}
