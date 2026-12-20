# ADR 0014 — Backups on the server without the Docker socket

Status: accepted · 20/12/2026 · task B-38a-2

## Context

The worker's backup jobs (nightly base backup, offsite copy, retention, `backup_verify`, the monthly `restore_test`) run WAL-G and age next to PostgreSQL. On the owner's PC the worker reaches them with `docker compose exec` (ADR 0009 item 4). On the server the worker runs in a container of `deploy/compose.yml` (B-38a-1) and must not get the Docker socket: whoever holds it is root on the host, and the worker talks to the internet (Telegram, the bank, the offsite bucket). ADR 0009 left the server's way to B-38a.

What the jobs need from that side is small and already isolated in the driver: run an argument list as the `postgres` user where WAL-G, age, the database folder and the backup volume are, with standard input, output and error as streams and the exit code at the end. Every command the driver sends is fixed text with checked values (ADR 0009, 0013).

## Decision

1. **A backup agent in a container of the database image.** `docker/postgres/agent` is a small Go program (standard library only, built and tested in the image's build) installed as `cp-backup-agent` in the same image as PostgreSQL. `deploy/compose.yml` runs it as the service `backup-agent`: user `postgres`, **no network at all** (`network_mode: none`), the database folder mounted **read-only**, the backup volume, and PostgreSQL's local socket (a shared volume, so WAL-G connects without a password, as inside the database container). The restore test's scratch copy starts in the agent's container, never in the live database's.
2. **One command per connection on a Unix socket.** The socket sits in the volume `backup-agent`, which only the agent and the worker mount; the app, Caddy and the storage cannot reach it. Frames of type and length carry the command (`argv`, given to `execve` as is: the agent runs no shell of its own), standard input, its end, a stop, the output and error, and the end (exit code, signal or why it could not start). The worker sets `BACKUP_AGENT_SOCKET` (fixed in the compose file, not in `.env`), and `localBackupDriver()` then sends the driver's commands there (`AgentShell`) instead of `docker compose exec`; without it, the PC way is unchanged.
3. **No allow-list of commands.** The driver needs `sh -c` for its fixed scripts, so a list of program names would not narrow anything. It adds nothing the worker cannot already do: the worker logs in as the database owner (`DATABASE_URL`), and a superuser can run programs as `postgres` in the database container (`COPY … TO PROGRAM`). The agent is safer than that container: no network, the data folder read-only.
4. **Stopping is real.** When the worker's job times out or the worker stops, the connection goes and the agent sends SIGTERM to the command's whole process group (the scripts clean up in their trap: the restore test stops its copy and deletes it, a key in `/dev/shm` is removed), then SIGKILL after 10 seconds. With `docker compose exec` on the PC a killed client leaves the command running (ADR 0009 item 4); on the server it no longer does. A base backup stopped half-way leaves files without a completion marker, which WAL-G does not list; they stay until a later clean-up.
5. **Replacing the database is not the agent's job.** `restoreDatabase` stops PostgreSQL and rewrites its folder; the agent cannot (read-only, another container) and the worker must not. On the server the driver refuses it; the restore runbook does it with the host's Docker, by the owner (B-38a-2 part 2).

## Consequences

- The database image changes (agent added), so its tag changes to `17-walg-3.0.11-age-1.3.2-agent-1` in both compose files; every PC rebuilds it once at the next `npm run db:up` (the WAL-G and age layers come from the cache).
- No new `.env` variable and no new dependency (Go's standard library, in the image's build only).
- CI's `production-stack` job runs the backups through the agent: base backup and its offsite copy, list, verify, WAL status, retention dry run, files copy and restore through age, the restore test on the live store and on the decrypted offsite copy; and checks the worker has no Docker, the agent no network and a read-only database folder.
