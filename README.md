# Casa Prumo — management dashboard

Web app (PWA) to run Casa Prumo, an installation company in Blumenau and Balneário Camboriú (SC, Brazil).
Current stage: **Phase B**, the real backend behind the Phase A screens. See `docs/06_roadmap.md` and `docs/plans/phase-b.md`, and `CLAUDE.md` for conventions.

## Requirements

- Node.js 24 LTS (`.nvmrc`; Node 22 also works) and npm
- Windows 11, macOS or Linux; all scripts are cross-platform (no bash needed)

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies |
| `npm run dev` | Dev server on http://localhost:3000 |
| `npm run preview:lan` | Build and serve on the home Wi-Fi; prints the address to open on a phone |
| `npm run dev:lan` | Dev server on the home Wi-Fi (live reload) |
| `npm run db:up` | Start PostgreSQL and file storage in Docker (creates `.env` on the first run) |
| `npm run db:down` | Stop them; the data is kept |
| `npm run db:migrate` | Bring the local database up to the current schema (safe to run again) |
| `npm run auth:set-password -- <e-mail>` | Set a person's sign-in password (asks twice, hidden; after `db:migrate`) |
| `npm run owner:create -- <e-mail> "<name>" [--locale pt-BR]` | The first owner of a new database, once (asks the password twice, hidden; refused once an owner exists). On the server: `sh deploy/panel.sh owner-create …`, also `set-password` and `reset-2fa` |
| `npm run worker` | Background worker: runs scheduled jobs until Ctrl+C (after `db:migrate`) |
| `npm run backup` | Full database backup now, plus the offsite copy when set up (`-- list`, `-- status`, `-- verify`, `-- retention [--dry-run]`, `-- offsite`, `-- offsite-restore --key <file>`, `-- files`, `-- files-restore --key <file>`, `-- restore-test [--from <folder>]`, `-- restore [--to-time <time>]`, see `docs/RUNBOOK_RESTORE.md`); needs `db:up`. On the server: `sh deploy/backup.sh <command>` and `sh deploy/restore.sh` |
| `npm run pix:pay -- <order number>` | The client pays the order's Pix QR on the test bank (local end-to-end run; `--amount`, `--no-webhook`, `--no-txid`, see «Pix on the test bank») |
| `npm run db:generate` | After a change in `src/db/schema`: write the next migration into `drizzle/` |
| `npm run test:integration` | Tests against the local database (after `db:up` and `db:migrate`); they leave no data behind |
| `npm run check` | Typecheck, lint, format check and unit tests (run before every PR) |
| `npm run test:e2e` | Build, start and run Playwright smoke tests at 390 px and 1440 px |
| `npm run test:e2e:auth` | The real sign-in end to end (after `db:migrate` and `db:seed`) |
| `npm run format` | Format code with Prettier |
| `npm run i18n:check` | Fail on translation keys missing in RU or PT-BR, or unused |

The first `npm run test:e2e` on a new machine needs the browser: `npx playwright install chromium`.

## Local database and file storage (Phase B)

Phase B needs PostgreSQL and S3 file storage. Both run in Docker on this PC; the app itself still runs with `npm run dev`.

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) for Windows (WSL 2 backend, the installer's default) and start it. Wait until it shows "Engine running".
2. `npm run db:up`. The first run creates `.env` from `.env.example` with random local passwords, downloads the images (a few hundred MB, once) and waits until both services answer.
3. `npm run db:migrate` creates or updates the tables, and the app's own database login (`APP_DB_USER`), which may add to the activity journal but never change it. Run it after every `git pull` that brings a new file in `drizzle/`; when the database is current it changes nothing.
4. Optional: `npm run db:seed` loads the Phase A demo data (invented clients, orders, quotes and the week's jobs) into the empty database. It refuses a database that already has data, so it never doubles or overwrites anything.
5. Sign-in: with the database in `.env` (`APP_DATABASE_URL`, `BETTER_AUTH_SECRET`, both filled by `db:up`) the login screen checks real passwords. Give yourself one with `npm run auth:set-password -- iurii@casaprumo.example` (after `db:seed`, or for your own account). There is no mailbox yet: set `MAIL_MOCK_DIR=mail-outbox` in `.env` and the «Забыли пароль?» e-mail appears in that folder. To see the clickable demo instead, set `CP_AUTH_MODE=demo`.
6. To see the database in the panel instead of the demo data, set `CP_DATA_SOURCE=db` in `.env` and restart `npm run dev` (or `npm run build` and `npm run start`). For now this covers Orders, Clients, Quotes and Jobs (B-06a) and Finance, Goals, Team and Partners (B-06b); the other sections follow in B-06c. Without it, or with `CP_DATA_SOURCE=demo`, the panel shows the demo data and needs no database.
7. `npm run db:down` stops them. The data stays in Docker volumes and is there on the next `npm run db:up`.

Migrations are forward-only: a merged file in `drizzle/` is never edited, a fix is a new migration. Schema code lives in `src/db/schema/`; `npm run db:generate` turns a change there into the next migration, and CI fails if the two disagree.

What runs (ports on `127.0.0.1` only, not reachable from the Wi-Fi):

| Service | Address | Settings in `.env` |
| --- | --- | --- |
| PostgreSQL 17 | `localhost:5432`, database `casaprumo` | `DATABASE_URL` (owner, migrations only), `APP_DATABASE_URL` and `APP_DB_*` (the app), `POSTGRES_*` |
| File storage (SeaweedFS, S3 API) | `http://localhost:8333`, bucket `casa-prumo-files` | `S3_*` |

Why SeaweedFS and not MinIO: `docs/adr/0004-object-storage.md`.

If something goes wrong:

- "Docker is not running": start Docker Desktop and try again.
- "port is already allocated": another program uses 5432 or 8333. Set `POSTGRES_PORT` or `S3_PORT` in `.env`, empty `DATABASE_URL`, `APP_DATABASE_URL` or `S3_ENDPOINT` so they are rebuilt, and run `npm run db:up` again.
- Logs: `docker compose logs postgres` or `docker compose logs storage`.
- Changing `POSTGRES_PASSWORD` later does not change the password of an existing database. To start from an empty database and storage, run `docker compose down --volumes`; this **deletes all local data**.

## Background jobs (Phase B)

Scheduled and queued work (follow-ups, Pix reconciliation, backups, BACKEND.md §5) runs in a separate worker process next to the app, on [pg-boss](https://github.com/timgit/pg-boss) in the same PostgreSQL.

1. `npm run db:up` and `npm run db:migrate`. Migrate also creates the job tables, in their own schema `pgboss`, apart from the app tables.
2. `npm run worker` in a second terminal (the app keeps running in the first). It prints the jobs and their schedules and runs them until Ctrl+C, which lets a running job finish first.
3. `npm run worker -- sample_noop` also queues one run of the sample job at once, instead of waiting for the next full hour.

Every attempt is a row in the `job_runs` table: job name, attempt number, start and end, `ok` or `failed` with the error. Schedules are in America/Sao_Paulo time whatever the PC's clock says. A failed job is retried 3 times, after about 1–2, 2–4 and 4–8 minutes; after the last failure the worker logs an alert (Telegram comes with B-31). A run longer than 15 minutes is stopped and counts as failed.

Adding a job: write it in `src/server/jobs/` (see `sample-noop.ts`, a `JobDefinition`), add it to `registry.ts`, keep it idempotent (a retry may repeat work). Node runs the worker's TypeScript directly, no build step (`scripts/worker.mts`).

If the worker says the job tables are missing or out of date, run `npm run db:migrate` (also after updating dependencies).

## Pix on the test bank (Phase B)

Until the company has a Banco Inter PJ account, Pix runs on a stand-in bank (all `INTER_*` connection values empty in `.env`; the installer's phone shows «Pix: тест»). Nothing it makes can really be paid. To run the whole money path on your PC:

1. In `.env`: `CP_DATA_SOURCE=db`, `INTER_MOCK_DIR=inter-mock` (the folder where the stand-in bank keeps its state, so the app, the worker and the next command see the same bank) and `INTER_WEBHOOK_SECRET` = 32 or more letters and digits (e.g. `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`). Restart `npm run dev` and `npm run worker` after changing them.
2. On the installer's phone (`/m`) finish a job: the app makes the order's Pix QR.
3. `npm run pix:pay -- 142` (the order number): the client pays the whole QR, and the bank's notice goes to the app, which books it. `--amount 200` pays part of it (press «Завершить» again for a QR for the rest); `--no-webhook` loses the notice, and the worker's reconcile job (every 15 minutes, or now with `npm run worker -- inter_pix_reconcile`) finds and books the Pix; `--no-txid --amount 80` is a Pix sent straight to the key, which lands in Finance → «Pix без заказа».
4. Check the order (paid), Finance → Операции (income), Выплаты (the installer's pay) and Reports → Журнал.

The command refuses to run with the real bank configured, on a production run, or when `APP_BASE_URL` is not `localhost` (so it can never pay on the server). Keep `INTER_MOCK_DIR` empty on the server. To start the test bank empty, stop the app and the worker and delete the `inter-mock` folder.

## Backups (Phase B)

The database backs itself up on this PC (B-36a, BACKEND.md §9): every change goes to a backup copy within 5 minutes (the WAL archive), and the worker makes a full backup every night at 03:00. Both live in the Docker volume `backup-data`, apart from the database itself. When the `BACKUP_*` variables are filled in (B-36b, see below), the worker also encrypts every new backup file and copies it to a bucket at a second provider within 5 minutes.

1. `npm run db:up`. The first time after this change it builds the database image with WAL-G (a few minutes, needs internet, once); your data stays.
2. `npm run backup` makes a full backup now and prints its name, size and checksum. `npm run backup -- list` lists the backups, `npm run backup -- status` says whether the WAL archive works (exit code 1 if not).
3. With `npm run worker` running, the backup runs at 03:00, the WAL archive is checked every 5 minutes, at 03:20 new photos and PDFs are copied offsite, encrypted (once the copy is set up), at 03:40 the newest backup is checked (recent, files unchanged, plausible size, complete offsite copy; `npm run backup -- verify` does it now), at 03:52, after a passed check, backups beyond 7 daily, 4 weekly and 12 monthly are deleted here and offsite (`npm run backup -- retention --dry-run` shows what would go), and at 04:00 the worker checks that today's backup exists. On the first Sunday of the month at 04:00 it also restores the newest backup into a scratch database next to the live one and compares them (`npm run backup -- restore-test` does it now; `-- restore-test --from offsite-restore` tests the copy that `offsite-restore` decrypted). A failure or a missing backup goes to the owner's Telegram (once it is linked, B-30/B-31) and to the activity journal; every run is a row in `backup_runs`.

If `docker compose down --volumes` is run, the backups are deleted together with the database.

### Offsite copy (B-36b)

Until the bucket exists the copy is off: `npm run backup -- status` says «Offsite copy: OFF» and names the variables. To turn it on (Backblaze B2 or any S3-compatible bucket, `docs/adr/0013-backups-offsite.md`):

1. Make the encryption key pair on your own PC: `docker compose exec postgres age-keygen` prints a private key (`AGE-SECRET-KEY-1…`) and its public key (`age1…`). Save the whole output as a file in your password manager and keep a second copy offline. Never put the private key on the server or in `.env`.
2. Create a private bucket and an application key limited to it, with read and write rights (retention deletes old backups in it). On B2 give the bucket a custom lifecycle rule that deletes a hidden file 7 days after it was hidden: a delete there only hides a file, so a wrong delete can be undone for a week and the space is freed after. Then fill in `.env`: `BACKUP_S3_ENDPOINT` (https), `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_AGE_RECIPIENT` (the `age1…` public key); `BACKUP_S3_REGION` only if the provider needs one that is not in the address.
3. `npm run backup -- offsite` copies everything now and prints how many files went; the worker does the same every 5 minutes. A failure goes to the owner's Telegram once, and once more when it works again.
4. To check a restore: `npm run backup -- offsite-restore --key <path to the private key file>` downloads and decrypts the copy into the volume folder `/backups/offsite-restore` (not over the live backups) and compares each backup's checksum with the one recorded when it was made.
5. Photos, PDFs and the other files of the storage go to the same bucket, encrypted with the same key, every night at 03:20 (`files/<bucket>/…`); `npm run backup -- files` copies them now. Nothing is ever deleted there, also when a file is deleted on the server. To get them back: `npm run backup -- files-restore --key <path to the private key file>` writes the missing files into the storage (`S3_BUCKET`) and never overwrites one that is there; add `--to-bucket <name>` to restore into another, empty bucket of the same storage as a trial.

## On the server

Installing the panel on a VPS and connecting the domain, step by step for Windows: `docs/RUNBOOK_INSTALL.md` (Russian: `docs/RUNBOOK_INSTALL.ru.md`). Then: updates `docs/RUNBOOK_UPDATE.md`, restore on a new server `docs/RUNBOOK_RESTORE.md`, lost phone or password `docs/RUNBOOK_2FA.md` (each with a `.ru.md`).

## Test on a phone

1. Phone and PC on the same Wi-Fi.
2. `npm run preview:lan` and open the printed `http://192.168.x.x:3000` on the phone.
3. Windows asks once to allow Node.js on private networks: allow it.
4. Optional: browser menu → "Add to home screen" for an app icon.

Details: `docs/adr/0001-phone-testing.md`.

## Layout

```
src/app/          routes (Next.js App Router)
src/app/(shell)/   owner dashboard routes inside the shell
src/components/shell/  top bar, dock, city tabs, footer, chat panel
src/config/       section list (dock order, colours, icons)
src/components/blocks/  shared business blocks (KPI tile, KR bar, event card, table, states); see /dev/blocks
src/components/ui/  shadcn/ui primitives (added by hand from upstream; see components.json)
src/styles/       design-token helpers (contrast check)
src/i18n/         next-intl config, locale cookie, messages/<locale>/<namespace>.json
src/demo/         Phase A demo seed + selectors (single source of numbers)
src/lib/          shared helpers (money, dates)
src/db/           database schema (Drizzle), client and demo seed
src/server/repositories/  what screens read: demo set or database (`CP_DATA_SOURCE`), B-06
src/server/exports/  the one export service: every download is journalled
drizzle/          SQL migrations, applied in order by `npm run db:migrate`
tests/e2e/        Playwright smoke tests
tests/integration/  tests against a real PostgreSQL
scripts/          cross-platform Node scripts (LAN preview, i18n check, db:up/db:down, db:migrate)
docker-compose.yml  local PostgreSQL and S3 file storage
docs/             product brief, backend spec, mockups, planning deliverables
```

Design tokens live in `src/app/globals.css` (`--cp-*`); open `/dev/tokens` and `/dev/blocks` in dev to see them (production builds hide `/dev/*` unless `CP_DEV_PAGES=1`, which only the Playwright server sets).

`AGENTS.md` is written by `next dev` with Next.js notes for coding agents; keep it committed.
