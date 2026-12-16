# ADR 0012: Two-factor sign-in with Google Authenticator (B-09a)

Status: accepted, 15/12/2026. Builds on ADR 0008 (sign-in) and ADR 0010 (server permissions).

## Context

The owner decided on 13/12/2026 that every person signs in with a password and a 6-digit code from Google Authenticator (TOTP, RFC 6238), owner, staff and contractors alike (BACKEND §7). ADR 0008 left for B-09: no session before the code and `login` journalled only after it; checks through `getCurrentSession`; the race between a sign-in and a password reset; a per-account limit on failed tries.

B-09 is split in two PRs. B-09a (this ADR): the code at every sign-in, enrolment at the first one, backup codes, limits, the owner's reset with the journal, the console reset for the owner's own lost phone. B-09b (after the Settings screens of B-06c): devices list, remote sign-out, changing the password in Settings with sign-out everywhere, the reset button in Settings, the "new device" notification.

## Decision

**Our own TOTP, not the Better Auth plugin.** `src/server/auth/totp.ts` implements RFC 6238 (SHA-1, 6 digits, 30 s, one step of drift each way) with `node:crypto`, tested against the RFC vectors. No new dependency: `otplib` (approved) is not needed for 40 lines, and the plugin would add endpoints and its own session flow next to ours (ADR 0008 keeps Better Auth behind our service).

**A half-open session.** The password step still creates the Better Auth session and its signed cookie, but `auth_sessions.two_factor_at` stays empty. `getCurrentSession` refuses such a session, so every page and API (ADR 0010) treats the person as signed out. The second step (`submitSecondFactor`, `src/server/auth/two-factor.ts`) sets `two_factor_at` in the same journalled transaction as the `login` entry and `users.last_login_at`. A half-open session lives 10 minutes and 5 wrong codes; then it is deleted and the password is needed again. The password step journals nothing on success.

**Enrolment.** A person with no confirmed authenticator gets a new 160-bit secret on the code screen, shown as a QR code, as the 32-character key and as an `otpauth://` link ("open in Google Authenticator" on the phone). The QR code is drawn in the browser from that link by `uqr` (0.1.3, MIT, no dependencies; approved by the owner 15/12/2026); the secret goes to no other service. The unconfirmed secret is bound to the half-open session that was shown it, so a secret seen in another browser cannot be confirmed here. The first right code confirms it, sets `users.totp_enabled` and returns 10 backup codes once (`two_factor_enabled` in the journal).

**Secrets and codes at rest.** The TOTP secret is encrypted with `SECRETS_MASTER_KEY` (AES-256-GCM, purpose `auth_two_factor.secret:<user id>`, `src/server/secrets`). Backup codes (10 × 10 characters, about 50 bits each) are stored as HMAC-SHA256 with a key derived from the master key; each works once. Neither is logged or journalled. `SECRETS_MASTER_KEY` is now required for the real sign-in; `npm run db:up` generates it once.

**Replays and races.** `auth_two_factor.last_step` only moves forward, so a code works once, also from two tabs at the same moment. The sign-in reads the password's `updated_at` before and after the password check, in the transaction that keeps the session; if a reset committed in between, the new session is deleted (`login_failed`, `PASSWORD_CHANGED`).

**Limits.** Besides 5 sign-ins a minute per client address (B-08): 10 wrong passwords for one typed e-mail (counted by a hash of the address, also for addresses without an account, so the answer reveals nothing) or 10 wrong codes for one person in 15 minutes stop further tries for the rest of the window (a delay, not a lock; the first refusal is journalled as `ACCOUNT_RATE_LIMITED`). Someone who knows a person's e-mail can keep that person waiting this way; the journal shows it.

**Resets.** `resetTwoFactor(db, context, userId, by)` clears the secret and backup codes, signs the person out everywhere and journals `two_factor_reset`; the next sign-in enrols again. The owner's button comes with B-12 (Settings → Users, on the real users table). For the owner's own lost phone and lost codes: `npm run auth:reset-2fa -- <e-mail>` on the server (`docs/RUNBOOK_2FA.md`).

**Devices and password change (B-09b-1).** A device is a browser, known by a random 32-byte cookie (`cp.device`, 400 days, stored only as SHA-256 in `auth_devices`), not by its user agent or address, which change and are shared. The cookie is set when the code step completes, so a password alone never registers a device. A sign-in from a browser without a known cookie journals `new_device` and notifies the active owners by Telegram, unless it is the person's first device (just after enrolment there is nothing to compare with). Each person sees their completed sessions and ends one or all others; the password change in Settings checks the current password, keeps the current session and ends every other one, half-open ones included, in the transaction that stores the hash and voids reset links. We chose not to ask for a TOTP code again on password change: the person has just passed it to open the session, and the current password is asked.

## Consequences

- Losing `SECRETS_MASTER_KEY` means nobody can pass the code: every person is reset from the console and enrols again. Changing it has the same effect. The runbooks tell the owner to keep a copy in a password manager.
- Migration 0014 adds `auth_two_factor`, `auth_backup_codes` and two columns on `auth_sessions`. Sessions open before the migration have no `two_factor_at`, so they count as half-open and end: everyone signs in again once and sets up the app.
- Enrolment trusts the password: someone who knows the password of a person who has not set up the app yet (a new person, or after a reset) could set up their own phone. Passwords are set by the owner or by the reset link to the person's own e-mail; the `two_factor_enabled` entry shows when and from where. Invitations (B-12) should be accepted promptly.
- Not in B-09a: devices list, remote sign-out, password change in Settings, the reset button, "new device" notification (B-09b).
- A shared browser (two people signing in on the same computer) is one device for each of them once both have used it; a cleared browser or a private window counts as new and is reported again. The alert reports only; it blocks nothing, because the code was already right.
- Not in B-09b-1: the owner's reset button and the owner's view of other people's devices in Settings → Users (moved to B-12, on the real users table).
