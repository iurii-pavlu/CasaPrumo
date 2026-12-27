/**
 * Invitation links (B-12, docs/BACKEND.md §7). The owner invites a person in
 * Settings → Users; the person opens the link, sets their own password and
 * becomes active, then signs in and sets up Google Authenticator at the first
 * sign-in (B-09). The owner never sees or types the password.
 *
 * A link is 32 random bytes in the address fragment (`/invite#token=…`), so it
 * never reaches a server log or a Referer. Only its SHA-256 is stored, in
 * `auth_verifications` with the `cp-invite:` prefix and the person's id; it
 * works once, for 7 days, and a new link voids the earlier one. Until the
 * company mailbox exists the e-mail goes to the mail mock and the owner copies
 * the link from the screen, which shows it once.
 *
 * Journal: `invite_accepted` (section auth), in the transaction that stores
 * the password. The link itself is never journalled or logged.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { authSessions, authVerifications, users } from "@/db/schema";
import { setRowScope, systemScope } from "@/server/access/rows";
import { withAudit, type DbExecutor } from "../audit";
import { sendMail } from "../mail";
import { INVITE_TOKEN_SECONDS } from "./config";
import { hashPassword } from "./password";
import {
  errorLabel,
  INVITE_PREFIX,
  limited,
  passwordProblem,
  requestContext,
  storePassword,
  type AuthDeps,
} from "./service";

const inviteIdentifier = (token: string) => INVITE_PREFIX + createHash("sha256").update(token).digest("hex");

/** The address of a new link; `baseUrl` is APP_BASE_URL (an origin, no trailing slash). */
export function invitationUrl(baseUrl: string, token: string): string {
  return `${baseUrl}/invite#token=${token}`;
}

/**
 * Makes a new invitation link for the person inside the caller's
 * transaction: any earlier link of theirs stops working. Returns the token
 * once; it is not stored.
 */
export async function issueInvitation(tx: DbExecutor, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await voidInvitations(tx, userId);
  await tx.insert(authVerifications).values({
    identifier: inviteIdentifier(token),
    value: userId,
    expiresAt: sql`now() + make_interval(secs => ${INVITE_TOKEN_SECONDS})`,
  });
  return token;
}

/** Ends the person's open invitation links (a new link, deactivation). */
export async function voidInvitations(tx: DbExecutor, userId: string): Promise<void> {
  await tx
    .delete(authVerifications)
    .where(and(eq(authVerifications.value, userId), like(authVerifications.identifier, `${INVITE_PREFIX}%`)));
}

/** Open invitation links by person id: when each expires. */
export async function invitationExpiries(db: DbExecutor): Promise<Map<string, Date>> {
  const rows = await db
    .select({ userId: authVerifications.value, expiresAt: authVerifications.expiresAt })
    .from(authVerifications)
    .where(
      and(
        like(authVerifications.identifier, `${INVITE_PREFIX}%`),
        sql`${authVerifications.expiresAt} > now()`,
      ),
    );
  return new Map(rows.map((r) => [r.userId, r.expiresAt]));
}

function invitationMail(locale: string, name: string, url: string) {
  return locale === "pt-BR"
    ? {
        subject: "Casa Prumo: convite para o painel",
        text: `Olá, ${name}.\n\nVocê foi convidado para o painel da Casa Prumo. Para criar a sua senha, abra este link (vale por 7 dias, uma vez):\n${url}\n\nNo primeiro acesso o painel pede um código do Google Authenticator: instale o aplicativo no celular antes. Se você não esperava este convite, ignore este e-mail.`,
      }
    : {
        subject: "Casa Prumo: приглашение в панель",
        text: `${name}, здравствуйте.\n\nВас пригласили в панель Casa Prumo. Чтобы задать пароль, откройте ссылку (действует 7 дней, один раз):\n${url}\n\nПри первом входе панель попросит код из Google Authenticator: заранее установите приложение на телефон. Если вы не ждали приглашения, просто удалите это письмо.`,
      };
}

/**
 * Sends the invitation e-mail (the mock until SMTP_* exists). Never throws:
 * the link is saved and the owner has it on the screen.
 */
export async function sendInvitationMail(
  person: { email: string; name: string; locale: string },
  url: string,
): Promise<void> {
  const mail = invitationMail(person.locale, person.name, url);
  try {
    await sendMail({ to: person.email, subject: mail.subject, text: mail.text, kind: "invitation" });
  } catch (error) {
    console.error("[auth] invitation e-mail was not sent:", errorLabel(error));
  }
}

export type AcceptInvitationResult = { status: "ok" | "invalid_token" | "weak_password" | "rate_limited" };

class InvalidInvitation extends Error {}

/**
 * The invited person sets their password from the link: one transaction uses
 * the link up, stores the argon2id hash, makes the person active and
 * journals it. A person the owner deactivated meanwhile, or one already
 * active, is refused (deactivation voids the link anyway). No session is opened:
 * the person signs in next, with the authenticator set up at that sign-in.
 */
export async function acceptInvitation(
  { db }: AuthDeps,
  input: { token: unknown; password: unknown },
  incoming: Headers,
): Promise<AcceptInvitationResult> {
  const context = requestContext(incoming);
  if (!(await limited(db, "invite", context.ip)).allowed) return { status: "rate_limited" };
  if (typeof input.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.token))
    return { status: "invalid_token" };
  const problem = passwordProblem(input.password);
  if (problem) return { status: problem };
  const passwordHash = await hashPassword(input.password as string);
  const identifier = inviteIdentifier(input.token);

  try {
    await withAudit(db, context, async (tx, audit) => {
      // Nobody is signed in yet: the link is the proof, the write is the server's (S5b).
      await setRowScope(tx, systemScope);
      const [link] = await tx
        .select({ userId: authVerifications.value })
        .from(authVerifications)
        .where(
          and(eq(authVerifications.identifier, identifier), sql`${authVerifications.expiresAt} > now()`),
        );
      if (!link) throw new InvalidInvitation();
      // The person's row first, then the link: the same lock order as deactivation and a new link,
      // so an acceptance racing either waits for it instead of deadlocking.
      const [person] = await tx
        .select({ id: users.id, name: users.name, role: users.role, status: users.status })
        .from(users)
        .where(eq(users.id, link.userId))
        .for("update");
      if (!person || person.status !== "invited") throw new InvalidInvitation();
      // Uses the link up; a second acceptance of the same link that waited above finds nothing here.
      const [used] = await tx
        .delete(authVerifications)
        .where(
          and(
            eq(authVerifications.identifier, identifier),
            eq(authVerifications.value, person.id),
            sql`${authVerifications.expiresAt} > now()`,
          ),
        )
        .returning({ userId: authVerifications.value });
      if (!used) throw new InvalidInvitation();
      await storePassword(tx, person.id, passwordHash);
      await tx.update(users).set({ status: "active" }).where(eq(users.id, person.id));
      // Nothing should exist yet; a session from before (a reused address) must not survive.
      await tx.delete(authSessions).where(eq(authSessions.userId, person.id));
      audit.record({
        section: "auth",
        action: "invite_accepted",
        entityType: "user",
        entityId: person.id,
        summaryRu: `Приглашение принято, пароль задан: ${person.name}; при первом входе подключит Google Authenticator`,
      });
    });
  } catch (error) {
    if (error instanceof InvalidInvitation) return { status: "invalid_token" };
    throw error;
  }
  return { status: "ok" };
}
