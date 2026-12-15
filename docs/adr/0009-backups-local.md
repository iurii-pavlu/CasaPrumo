# ADR 0009 — Local base backups and WAL archiving with WAL-G

Status: accepted · 15/12/2026 · task B-36a

## Context

BACKEND.md §9 asks for at most ~5 minutes of lost data: a nightly base backup at 03:00 plus continuous WAL archiving, results in `backup_runs`, the journal and Telegram. B-36a is the local part; the encrypted offsite copy (Backblaze B2, age), retention and `backup_verify` are B-36b, restore and `restore_test` are B-37, the server set-up is B-38a. There is no B2 account yet (owner decision 15/12: stubs until real accounts exist).

## Decisions

1. **WAL-G, built into our own PostgreSQL image.** `docker/postgres/Dockerfile` adds WAL-G v3.0.11 to the official `postgres:17-alpine`. WAL-G publishes no musl or ARM-for-Alpine binaries, so it is built from source; the source is fetched through the Go module proxy and must match the `h1:` sum of the Go checksum database, or the build stops. Only the `fs` and `s3` storages are compiled in. The image tag in `docker-compose.yml` names the WAL-G version and must change with the Dockerfile, so every PC rebuilds; `npm run db:up` builds it the first time. Picked over pgBackRest because one static binary fits the same image on the PC and the VPS and speaks S3 and local disk alike.
2. **Archive settings.** `archive_mode=on`, `archive_command='wal-g wal-push %p'`, `archive_timeout=300`: a segment is closed and archived at least every 5 minutes even when little changes. A failing `archive_command` makes PostgreSQL keep the segment and retry, so nothing is lost while the archive is down, but `pg_wal` grows; that is why the watch below exists.
3. **Local target.** `WALG_FILE_PREFIX=/backups/pg` on the Docker volume `backup-data`, owned by the `postgres` user with mode 700. It protects against a broken database or a wrong delete, not against losing the disk; `docker compose down --volumes` deletes it too. Nothing leaves the machine in B-36a: the `BACKUP_S3_*` and `BACKUP_AGE_RECIPIENT` variables are only checked (all five or none, https endpoint) and reported as "waiting for encryption", because an unencrypted copy must never go to a third party.
4. **Driver.** The worker on the PC reaches WAL-G with `docker compose exec -T --user postgres postgres wal-g …` (`execFile`, no shell). On the VPS the worker will run beside the database and gets its own driver in B-38a. Stopping the worker (timeout, Ctrl+C) kills the `docker exec` client but not a `backup-push` already running inside the container; the next run finds the finished backup by its attached data.
5. **Idempotent nightly job.** Each base backup carries `{day, runId, source}` as WAL-G user data. A scheduled retry first looks for a backup with today's São Paulo `day` and `source: schedule` and records it instead of making a second one. A manual `npm run backup` always makes a new one.
6. **Checksum.** `backup_runs.checksum` is a SHA-256 over the sorted `sha256sum` lines of the backup's files (paths relative to `basebackups_005`), computed in the container right after the backup. `backup_verify` (B-36b) recomputes it.
7. **Watching.** `backup_wal_check` every 5 minutes reads `pg_stat_archiver` and the `.ready` files of `pg_wal/archive_status`; it fails when archiving is off or a segment waits more than 10 minutes (two archive periods). It writes a `wal` row, a journal entry and a Telegram message only when the state changes (failed, then works again), and does not retry (the next check is 5 minutes later). Listing `archive_status` needs superuser or `pg_monitor`; without it, only the archiver's own counters are used. `backup_overdue_check` at 04:00 alerts when no `full` backup succeeded since São Paulo midnight, which also covers a worker or PC that was off at 03:00.
8. **Alerts.** Telegram to every active owner with a linked chat, in their language, through the B-30 client (saved token, `TELEGRAM_BOT_TOKEN`, or the logging stand-in). An alert never throws and is also logged at error level; the queue with quiet hours is B-32 (`notification_dispatch`), and backup alerts will move there.

## Consequences

- First `db:up` after this change downloads Go and WAL-G's source and builds (a few minutes). The data volume is kept; the container is recreated.
- No retention yet: the volume keeps every base backup and WAL segment until B-36b adds 7 daily / 4 weekly / 12 monthly (a base backup of the demo database is about 6 MB; an idle database writes almost no WAL).
- A base backup left `running` for more than 3 hours (worker or PC stopped) is marked failed by the next run.
- `backup_runs` and the journal show every backup, failure and WAL state change; the Reports card reads them in B-39.
- Open for later tasks: offsite copy, encryption, retention 7/4/12 and `backup_verify` (B-36b); restore runbook and `restore_test` (B-37); the server driver and running the worker with `pg_monitor` (B-38a).
