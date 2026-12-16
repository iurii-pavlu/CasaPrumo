/**
 * Outgoing e-mail (docs/plans/phase-b.md §4.4). There is no company mailbox
 * yet, so every message goes to the mock: kept in memory (tests read it) and,
 * outside production, printed to the server console so a developer can open
 * a reset link. In production the mock prints only that a message was held,
 * never its body and keeps no copy: reset and invitation links are secrets. With
 * MAIL_MOCK_DIR set (a deliberate choice: a PC, or the e2e run), each message
 * is also saved there as a JSON file. The SMTP adapter (SMTP_* variables) replaces the mock
 * when the company mailbox exists; until then the owner copies invitation
 * links from Settings → Users (B-12).
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** What kind of mail, for the log line: never the body. */
  kind: "password_reset" | "invitation";
}

const outbox: MailMessage[] = [];
const OUTBOX_MAX = 50;

export async function sendMail(message: MailMessage): Promise<void> {
  const production = process.env.NODE_ENV === "production";
  // A production server keeps no copy of a held message in memory: reset links are secrets.
  if (!production) {
    outbox.push(message);
    if (outbox.length > OUTBOX_MAX) outbox.shift();
  }
  if (production) {
    console.warn(`[mail mock] ${message.kind} e-mail held: no SMTP server is set up yet (SMTP_*).`);
  } else {
    console.info(`[mail mock] To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`);
  }
  const dir = process.env.MAIL_MOCK_DIR?.trim();
  if (dir) {
    await mkdir(dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${message.kind}-${randomUUID().slice(0, 8)}.json`;
    await writeFile(join(dir, name), JSON.stringify(message, null, 2), { encoding: "utf8", mode: 0o600 });
  }
}

/** Messages the mock has held, newest last (tests and development only). */
export function mockOutbox(): readonly MailMessage[] {
  return outbox;
}

export function clearMockOutbox(): void {
  outbox.length = 0;
}
