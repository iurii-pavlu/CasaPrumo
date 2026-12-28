# Test deployment on Vercel with a Neon database

The panel with the real sign-in over a **test** database, to try it on a phone before the company's
own server exists (owner's decision, Dec 21). Production stays PostgreSQL in Docker on the server
(`docs/RUNBOOK_INSTALL.md`); nothing here is used there.

The data is the invented demo set of `npm run db:seed` (no real people, LGPD). Do not type real
clients, prices or salaries into the test deployment.

## What works and what does not

Works as on the server: sign-in with password and Google Authenticator, roles and row limits, every
screen that reads or writes the database (Goals, Orders, Clients, Quotes, Jobs, Finance, Team,
Partners, Reports and the journal, Settings → Company, Users, AI and notifications, Integrations),
Pix on the **bank mock** (no QR can be paid), exports (CSV, JSON).

Not available on Vercel, and why:

| Feature | Why | What the panel does |
| --- | --- | --- |
| Background jobs: Telegram messages, reminders, review requests, Pix reconciliation, nightly journal file, margin recompute, daily metric values | no worker process (`npm run worker`) | jobs are never run; nothing is sent; Metrics counts its numbers live, only `metric_values` stays empty |
| Photos, quote PDFs, receipts | no file storage (`S3_*`) | answers «file storage is not set up» |
| E-mail (password reset, invitations) | no mailbox (`SMTP_*`) | held, never sent; copy invitation links from Settings → Users |
| Backups, restore test, updates | no Docker, no backup helper, no updater agent | Settings → «Резервные копии» and the updates on «Сервер и обновления» show the example and a notice; the server health there says «нет данных» (the worker records it, B-44) |
| Pix webhook | `INTER_WEBHOOK_SECRET` not set | every webhook is refused |

Settings shows a notice saying this on every tab (`isTestDeployment`: `VERCEL=1` with
`CP_DATA_SOURCE=db`).

## 1. The database

On an **empty** Neon database (PostgreSQL 17 or 18), as its owner (`neondb_owner`):

1. Apply `deploy/vercel-test/test-database.sql` once. It is plain SQL in one transaction: every
   migration of `drizzle/`, the job tables and the demo set. On any error nothing is written.
2. Make the app's own login, with a new random password (48 hex characters; never in git, never in
   chat):

   ```sql
   CREATE ROLE casaprumo_web LOGIN PASSWORD '<APP_DB_PASSWORD>' NOCREATEDB NOCREATEROLE NOREPLICATION;
   GRANT casaprumo_app TO casaprumo_web;
   ```

   Make it with SQL, not in the Neon console: roles made there join `neon_superuser` and may get
   rights the panel refuses (it never starts with a login that could rewrite the activity journal).

Later migrations: `npm run db:migrate` with `DATABASE_URL` of the owner and `APP_DB_USER` empty
applies only the new ones (the file records which are in).

## 2. Vercel environment variables

Project `casa-prumo`, environment **Production** only (pull-request previews stay the demo). Set them,
then redeploy: Vercel reads variables only when it builds.

| Variable | Value | Who makes it |
| --- | --- | --- |
| `CP_DATA_SOURCE` | `db` | fixed |
| `CP_AUTH_MODE` | `real` | fixed |
| `APP_BASE_URL` | `https://casa-prumo.vercel.app` | fixed |
| `APP_DATABASE_URL` | `postgresql://casaprumo_web:<APP_DB_PASSWORD>@<Neon pooled host>/neondb?sslmode=verify-full` | the password of step 1.2 |
| `BETTER_AUTH_SECRET` | 48 random hex characters | the owner |
| `SECRETS_MASTER_KEY` | 64 random hex characters | the owner |

Random values on Windows (PowerShell, in the project folder):

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"   # APP_DB_PASSWORD, BETTER_AUTH_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SECRETS_MASTER_KEY
```

Use the **pooled** host (`…-pooler…`); the app keeps its row limits per transaction, which the pooler
supports. `sslmode=verify-full` checks Neon's certificate (`require` does the same today, with a
warning). Do **not** set on Vercel: `DATABASE_URL` (the owner of the tables is for migrations
only), `S3_*`, `INTER_*`, `INTER_MOCK_DIR`, `MAIL_MOCK_DIR` (Vercel's disk is read-only), `SMTP_*`,
`BACKUP_*`, `UPDATER_*`. Use different secrets from the server's: the test deployment shares none.

Function region: put Vercel's functions next to the Neon database (Project → Settings → Functions),
otherwise every screen waits for the round trip.

## 3. First sign-in

The demo set has the owner `iurii@casaprumo.example` without a password. On the PC, in PowerShell in
the project folder, with the same `APP_DATABASE_URL` as on Vercel:

```powershell
$env:APP_DATABASE_URL = "<APP_DATABASE_URL>"
npm run auth:set-password -- iurii@casaprumo.example
Remove-Item Env:APP_DATABASE_URL
```

Then open https://casa-prumo.vercel.app, sign in, and set up Google Authenticator on the screen that
follows. Other demo people: the same command with their e-mail, or an invitation link from
Settings → Users.

## Regenerating the SQL file

After a new migration or a seed change (CI fails «Test database SQL» when the file is behind
`drizzle/`), see the header of `scripts/test-db-sql.mts`.
