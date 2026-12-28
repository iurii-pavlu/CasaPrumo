# Restore the panel on a new server

Russian version: `RUNBOOK_RESTORE.ru.md` (same steps). Use this when the server is lost, broken or compromised, or when a mistake has to be undone by going back in time. Goal (BACKEND §9): at most ~5 minutes of data lost, the panel working again within ~2 hours.

What comes back: the database with every change up to the last archived one (or up to a time you choose), and the files (photos, receipts, PDFs). Everything is restored from the encrypted offsite copy (Backblaze B2), so the old server is not needed.

The steps are for the server's stack (`deploy/compose.yml`, B-38a). Preparing a server from scratch (firewall, SSH keys, updates) is in the install guide (`RUNBOOK_INSTALL.md`, B-45); step 2 here is the short version. CI rehearses steps 3–13 on a clean machine on every push (job «Restore rehearsal on a clean server»), with the time each step takes.

## What you need

- A Linux server (Ubuntu 24.04 LTS, 2 CPU, 4 GB RAM, 40 GB disk or more) and its SSH address. From Windows you connect with PowerShell: `ssh user@address`.
- From your password manager:
  - the **age private key** (one line starting with `AGE-SECRET-KEY-1`): without it the backups cannot be opened;
  - the **copy of `deploy/.env`** of the old server. If you do not have it: at least the `BACKUP_S3_*` values, `BACKUP_AGE_RECIPIENT` and `SECRETS_MASTER_KEY`.
- The Backblaze B2 application key (if it is not in the `.env` copy).
- If you are going back in time: the moment just **before** the mistake, in São Paulo time, e.g. `2026-12-20T18:30:00-03:00`.

## Steps

Copy each command whole and paste it into the PowerShell window connected to the server (a right click pastes). Each command says what it did; wait until the prompt comes back. Every command after step 3 runs in the panel's folder (`cd ~/casa-prumo`).

1. **Stop the old server** if it still runs (in the hosting panel), so nobody keeps working on it. Tell the team the panel is down.
2. **Prepare the new server**: connect with `ssh`, then install Docker and git:
   ```bash
   sudo apt-get update && sudo apt-get install -y ca-certificates curl git
   curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker "$USER"
   ```
   Disconnect (`exit`) and connect again, so Docker works without `sudo`.
3. **Get the panel's server files**: `git clone https://github.com/iurii-pavlu/CasaPrumo.git ~/casa-prumo && cd ~/casa-prumo`. If the `.env` copy has a `CP_APP_IMAGE=…:0.2.0@…` line, take that version's files too: `git checkout v0.2.0` (with its number).
4. **Put `deploy/.env` in place.** With the copy: `nano deploy/.env`, paste it, save (Ctrl+O, Enter, Ctrl+X). Without it: `cp deploy/.env.example deploy/.env`, open it with `nano deploy/.env` and fill it in as its first lines say (each password with `openssl rand -hex 24`), with the kept `BACKUP_*` values and the old `SECRETS_MASTER_KEY`. (With a new `SECRETS_MASTER_KEY` nobody can pass the 2FA code: reset it for everyone, see `RUNBOOK_2FA.md`, and enter the Telegram bot token again in Settings. The closed archives of erased clients open only with the old one: with a new key they are lost.)
5. **Start the database, its backup helper and the file storage, and create the empty tables.** With `CP_APP_IMAGE` and `CP_POSTGRES_IMAGE` lines in `deploy/.env` (a release):
   ```bash
   docker compose -f deploy/compose.yml pull
   docker compose -f deploy/compose.yml up -d --no-build --wait postgres backup-agent storage
   docker compose -f deploy/compose.yml run --rm --no-deps migrate
   ```
   Without them (no release yet), the same without `pull` and with `--build` in place of `--no-build`: the images are built on the server (about 10 minutes).
6. **Have the private key ready, but do not put it on the server**: copy the `AGE-SECRET-KEY-1…` line from your password manager. Steps 7 and 9 ask for it, you paste it (right click) and press Enter; it is not shown and is never saved on the server.
7. **Download and decrypt the database backups**: `sh deploy/backup.sh offsite-restore --key -`, then paste the key when asked. It ends with `Done: database …, N file(s) decrypted` and a line per backup («nothing recorded to compare: new database» is normal here). If it says there are several databases, add `--database <number>` with the one it names as the latest.
8. **Restore the database**: `sh deploy/restore.sh`. To go back in time instead: `sh deploy/restore.sh --to-time "2026-12-20T18:30:00-03:00"` (always with the `-03:00` at the end: a time without it is refused, because the server would read it in its own time zone). If you restore a second time on this server, repeat step 7 first: it adds what was backed up since, and without it the new backups would clash with those of the first restore and stop being copied offsite. The database stops, comes back with the backup, replays every change, the schema is brought up to this version, and the command ends with `Done in N s: … person(s), … order(s); activity journal intact`. If it says the journal is broken, stop and ask for help before going on. **Before that line it says `Erased clients (LGPD): N on the list, M erased again`:** clients who asked to be erased after this backup was made are erased again by the command itself (`docs/LGPD.md`). If it says `NOT erased again` or `NOT FINISHED`, do what «If something goes wrong» says about it before step 12; `sh deploy/backup.sh repeat-erasures` runs this part again. If it names orders shown open, close them on the board once the panel runs. A line saying the previous WAL archive is kept in `/backups/pg-before-restore-…` is normal: it belongs to the empty database of step 5, and is deleted in step 14.
9. **Restore the files** (photos, receipts, PDFs): `sh deploy/backup.sh files-restore --key -`, then paste the key when asked. It ends with `N file(s) decrypted`. If it adds `photo(s) moved into their closed archive`, that is as it should be: photos of a client erased at their request (LGPD).
10. **Nothing to remove**: the key was never saved on the server, it stays only in your password manager. (If you did put it in a file, delete it now: `shred -u <file>`.)
11. **Point the domain to the new server**: in your domain's DNS, change the address of the panel's name (`CP_DOMAIN`) to the new server's IP (B-38b guide). The panel gets its HTTPS certificate only once the name points here.
12. **Start the panel and the worker**: `docker compose -f deploy/compose.yml up -d --no-build --wait` (without a release: `up -d --wait`). Open `https://<your domain>`, sign in, and check the last orders, Finance and today's jobs. Compare with what you remember of the last hour: what was done in the last minutes before the problem may be missing. Tell the team the panel is back; anything they did on paper meanwhile is entered by hand.
13. **Make a fresh backup and test it**: `sh deploy/backup.sh`, then `sh deploy/backup.sh restore-test` (it must say `OK`). From now on the new server backs up and copies offsite by itself.
14. **Delete what the restore left in `/backups`**, once you have checked the panel and within a month at the latest: the decrypted copy of step 7 and everything set aside. Nothing deletes these by itself, and they hold clients who asked to be erased (`docs/LGPD.md`). See what is there with `docker compose -f deploy/compose.yml exec postgres ls /backups`, then:
    ```bash
    docker compose -f deploy/compose.yml exec postgres sh -c 'rm -rf /backups/offsite-restore /backups/pg-before-restore-* /backups/database-before-restore-*'
    ```

## If something goes wrong

- `There is no base backup in /backups/offsite-restore`: step 7 did not run or found nothing; check the `BACKUP_S3_*` values in `deploy/.env`.
- `does not open the offsite backups`: the key is not the right one; take the other key from the password manager.
- `This database already holds … person(s)`: the restore would replace data. On a new server this means somebody signed in after step 5; add `--replace` only if you are sure. With `--replace` the database being replaced is not deleted: it is moved to `/backups/database-before-restore-…` (the command prints the name), and the restore is refused before anything changes if the backup volume has no room for it. Delete that folder only once the restored panel is checked: `docker compose -f deploy/compose.yml exec postgres rm -rf /backups/database-before-restore-…`.
- `--to-time` and `The database does not start after the restore … recovery ended before configured recovery target was reached`: the time is after the last archived change. Run step 8 again with `--replace` and an earlier time, or without `--to-time`.
- The database does not start for another reason: `docker compose -f deploy/compose.yml logs postgres` shows why. The backups in `/backups/offsite-restore` are untouched, so step 8 can be repeated once the database starts; if it does not start at all, ask for help.
- `Erased clients (LGPD) were NOT erased again` or `Files of N erased client(s) could not be removed`: the offsite bucket or the file storage did not answer. Check `BACKUP_S3_*` in `deploy/.env` and that `storage` runs, then `sh deploy/backup.sh repeat-erasures`; it can be repeated safely. Do not open the panel to the team before it succeeds.
- `Erased clients (LGPD): NOT FINISHED`, with a line per problem. Whoever is certain was erased again already. By line:
  - `The list of erased clients is missing` or `is older than this backup`: check `BACKUP_S3_BUCKET` first, and whether the folder `erasures` was deleted at Backblaze (a deleted file can be brought back for 7 days: «Show hidden files»). If it is really gone, nobody but you knows who asked to be erased after this backup: look through your messages, erase them again in the panel, then go on. The worker writes a new list within an hour of its start, and only then does this line go away.
  - `The erasure of client … was on the list … and is not there now`: that client is erased here; the line means others may be missing from the list too. Do as in the line above.
  - `The entry of client … cannot be read` or `Unexpected object`: bring back the earlier version of that file at Backblaze. If there is none and that client is live in the panel, erase them there; then delete the file.
  - `could not be erased again`: run `sh deploy/backup.sh repeat-erasures` once more; if it stays, ask for help.
- <a id="on-the-list-but-live"></a>**On the list but live** (`is on the list of erased clients but live in this database`, or the same message in Telegram): nothing of theirs was changed. The line gives the client's id and orders; open an order to see who it is. If they did ask to be erased, erase them in the panel («Удалить по запросу»). If they did not (somebody tried it on a PC copy), delete the file `erasures/<client id>.json` in the bucket. If you gave the panel a new address with this restore, put the old one in `CP_DOMAIN`, run `sh deploy/backup.sh repeat-erasures`, and change it back.
- `The backup agent does not answer`: the helper of step 5 is not running; `docker compose -f deploy/compose.yml up -d --wait backup-agent`, then repeat the step.

## Practising on the PC

The same restore works on the PC with `npm run` (Docker Desktop, the repository's `.env`): `npm run db:up` and `npm run db:migrate` for step 5, `npm run backup -- offsite-restore --key <file>` for 7, `npm run backup -- restore [--to-time …] [--replace]` for 8, `npm run backup -- files-restore --key <file>` for 9, `npm run build` and `npm run start` with `npm run worker` for 12, `npm run backup` and `npm run backup -- restore-test` for 13. **Before step 12 and 13, empty the five `BACKUP_*` values in `.env` again:** steps 7 to 9 need them, but with them the worker and `npm run backup` would send the practice database's backups to the real bucket, next to the server's. The practice copy holds real clients: when you are done, delete `/backups/offsite-restore` and the practice database (`docker compose down -v` removes both, and everything else the panel keeps on this PC, demo data included). Both ways use the same restore scripts of the database image (`cp-restore-fetch`, `cp-restore-settle`).

## Rehearsal

CI runs the rehearsal on every push: an "old server" (the `deploy/` stack) makes a backup, writes after it, copies everything offsite and is destroyed; a clean machine then follows steps 3–13 with a new `deploy/.env` (the harder case), and the job checks that every person, order, payment and journal entry is back, that the journal chain is intact, the files are back and the panel answers over HTTPS; then a restore over that data is refused without `--replace`, and a point-in-time restore with `--replace` keeps the replaced database and leaves out what was written after the chosen moment. The job summary shows the time of each step. A second job does the same with the PC commands. Repeat it once on the real server after B-38 (phase B gate, docs/plans/phase-b.md).
