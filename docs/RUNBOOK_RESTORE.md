# Restore the panel on a new server

Russian version: `RUNBOOK_RESTORE.ru.md` (same steps). Use this when the server is lost, broken or compromised, or when a mistake has to be undone by going back in time. Goal (BACKEND §9): at most ~5 minutes of data lost, the panel working again within ~2 hours.

What comes back: the database with every change up to the last archived one (or up to a time you choose), and the files (photos, receipts, PDFs). Everything is restored from the encrypted offsite copy (Backblaze B2), so the old server is not needed.

> The commands below use the same Docker Compose setup as the PC. The server's own stack (`deploy/`, B-38a-1) does not run the backups yet: B-38a-2 brings backups and restore to it and adapts steps 2, 5 and 11 here, and the install guide (`RUNBOOK_INSTALL.md`, B-45) covers preparing the server. The restore steps themselves (6–10) stay the same. CI rehearses steps 3–11 on a clean machine on every push (job «Restore rehearsal on a clean machine»), with the time each step takes.

## What you need

- A Linux server (Ubuntu 24.04 LTS, 2 CPU, 4 GB RAM, 40 GB disk or more) and its SSH address. From Windows you connect with PowerShell: `ssh user@address`.
- From your password manager:
  - the **age private key** (one line starting with `AGE-SECRET-KEY-1`): without it the backups cannot be opened;
  - the **copy of `.env`** of the old server. If you do not have it: at least the `BACKUP_S3_*` values and `SECRETS_MASTER_KEY`.
- The Backblaze B2 application key (if it is not in the `.env` copy).
- If you are going back in time: the moment just **before** the mistake, in São Paulo time, e.g. `2026-12-20T18:30:00-03:00`.

## Steps

1. **Stop the old server** if it still runs (in the hosting panel), so nobody keeps working on it. Tell the team the panel is down.
2. **Prepare the new server** (until B-45 has its own guide): connect with `ssh`, then install Docker, Node.js 22 and git:
   ```bash
   sudo apt-get update && sudo apt-get install -y ca-certificates curl git
   curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker "$USER"
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt-get install -y nodejs
   ```
   Disconnect (`exit`) and connect again, so Docker works without `sudo`.
3. **Get the code**: `git clone https://github.com/iurii-pavlu/CasaPrumo.git casaprumo && cd casaprumo && npm ci`.
4. **Put `.env` in place.** With the copy: `nano .env`, paste it, save (Ctrl+O, Enter, Ctrl+X). Without it: `npm run db:up` creates a new `.env` with new passwords; then open it with `nano .env` and fill in the `BACKUP_S3_*` values, `BACKUP_AGE_RECIPIENT` and the old `SECRETS_MASTER_KEY`. (With a new `SECRETS_MASTER_KEY` nobody can pass the 2FA code: reset it for everyone with `npm run auth:reset-2fa -- <e-mail>`, see `RUNBOOK_2FA.md`, and enter the Telegram bot token again in Settings.)
5. **Start the database and storage**: `npm run db:up`, then `npm run db:migrate`.
6. **Put the key on the server, only for the restore**: `nano ~/owner.key`, paste the `AGE-SECRET-KEY-1…` line, save, then `chmod 600 ~/owner.key`.
7. **Download and decrypt the database backups**: `npm run backup -- offsite-restore --key ~/owner.key`. It ends with `Done: database …, N file(s) decrypted` and a line per backup («nothing recorded to compare: new database» is normal here). If it says there are several databases, add `--database <number>` with the one it names as the latest.
8. **Restore the database**: `npm run backup -- restore`. To go back in time instead: `npm run backup -- restore --to-time "2026-12-20T18:30:00-03:00"` (always with the `-03:00` at the end: a time without it is refused, because the server would read it in its own time zone). The database stops, comes back with the backup, replays every change, and the command ends with `Done in N s: … person(s), … order(s); activity journal intact`. If it says the journal is broken, stop and ask for help before going on. A line saying the previous WAL archive is kept in `/backups/pg-before-restore-…` is normal: it belongs to the empty database of step 5, and can be deleted later with `docker compose exec postgres rm -rf /backups/pg-before-restore-…`.
9. **Restore the files** (photos, receipts, PDFs): `npm run backup -- files-restore --key ~/owner.key`. It ends with `N file(s) decrypted`.
10. **Remove the key from the server**: `shred -u ~/owner.key`. It stays only in your password manager.
11. **Start the panel and the worker** (until B-38a): `npm run build`, then in two terminals `CP_DATA_SOURCE=db CP_AUTH_MODE=real npm run start` and `npm run worker`. Open the panel, sign in, and check the last orders, Finance and today's jobs. Compare with what you remember of the last hour: what was done in the last minutes before the problem may be missing.
12. **Make a fresh backup and test it**: `npm run backup`, then `npm run backup -- restore-test` (it must say `OK`). From now on the new server backs up and copies offsite by itself.
13. **Point the domain to the new server** (B-38b guide) and tell the team the panel is back. Anything they did on paper meanwhile is entered by hand.

## If something goes wrong

- `There is no base backup in /backups/offsite-restore`: step 7 did not run or found nothing; check the `BACKUP_S3_*` values in `.env`.
- `does not open the offsite backups`: the key is not the right one; take the other key from the password manager.
- `This database already holds … person(s)`: the restore would replace data. On a new server this means step 5 or 11 ran a seed or a sign-in; add `--replace` only if you are sure. With `--replace` the database being replaced is not deleted: it is moved to `/backups/database-before-restore-…` (the command prints the name), and the restore is refused before anything changes if the backup volume has no room for it. Delete that folder only once the restored panel is checked: `docker compose exec postgres rm -rf /backups/database-before-restore-…`.
- `--to-time` and the database does not start (`recovery ended before configured recovery target was reached` in `docker compose logs postgres`): the time is after the last archived change. Run step 8 again with `--replace` and an earlier time, or without `--to-time`.
- The database does not start for another reason: `docker compose logs postgres` shows why; the backups in `/backups/offsite-restore` are untouched, so step 8 can be repeated. When a database that does not start is in the way, the command says `The database does not answer`: repeat it with `--replace` (the broken folder is kept in `/backups/database-before-restore-…`, not deleted).

## Rehearsal

CI runs the rehearsal on every push: an "old server" makes a backup, writes after it, copies everything offsite and is destroyed; a clean machine then follows steps 3–11 with a new `.env` (the harder case), and the job checks that every person, order, payment and journal entry is back, that the journal chain is intact, the files are back and the panel answers. The job summary shows the time of each step. Repeat it once on the real server after B-38 (phase B gate, docs/plans/phase-b.md).
