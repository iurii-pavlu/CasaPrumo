# Updating the panel on the server

Russian version: `RUNBOOK_UPDATE.ru.md`. For the server set up with `deploy/compose.yml` (B-38a; the install itself is `RUNBOOK_INSTALL.md`, B-45). Later the update becomes one button in Settings → «Сервер и обновления» (B-43); until then it is these steps, about 10 minutes.

From your Windows PC, open PowerShell and connect to the server first: `ssh <user>@<server address>` (the same login as at the install, `RUNBOOK_INSTALL.md`). Every command below runs on the server, in the folder where the panel is installed (the copy of the repository, `~/casa-prumo` if you followed `RUNBOOK_INSTALL.md`; run `cd ~/casa-prumo` after connecting). Each starts with `docker compose -f deploy/compose.yml`; to type less, run `export COMPOSE_FILE=deploy/compose.yml` once per session and drop the `-f deploy/compose.yml`.

## What a version is

Every release has a number (`0.2.0`) and a page on GitHub → Releases. The page lists what changed for the business, whether the database changes («migration»), any new settings for `deploy/.env`, and the two lines that select the version:

```
CP_APP_IMAGE=ghcr.io/iurii-pavlu/casaprumo-app:0.2.0@sha256:<64 characters>
CP_POSTGRES_IMAGE=ghcr.io/iurii-pavlu/casaprumo-postgres:17-walg-3.0.11-age-1.3.2-agent-2@sha256:<64 characters>
```

The server never builds anything: these images were built and checked by GitHub when the release was made, and the server downloads them. The long `@sha256:…` part names exactly the image that was checked, so the server gets that one even if a name is published again later: copy each line whole.

## Before the update

1. **Read the release page.** Note three things: is there a migration, are there new lines for `deploy/.env`, and is anything marked to do by hand. Prefer a quiet hour: the panel is unavailable for about a minute during the update, and installers in the field cannot send photos then.
2. **Note the version running now**, to come back to it if needed:
   ```
   grep -E '^CP_(APP|POSTGRES)_IMAGE=' deploy/.env
   git describe --tags
   ```
3. **Check that everything is healthy now**: `docker compose -f deploy/compose.yml ps` shows every service `running`, `app` and `postgres` `(healthy)`. If something is already broken, fix that first: an update on top of a problem makes both harder to find.
4. **Make a backup now** (a full copy of the database next to the nightly ones):
   ```
   sh deploy/backup.sh
   sh deploy/backup.sh list
   ```
   The first command ends with `Done: base_…` (and, with the offsite copy on, `Offsite copy OK`); the list must show a backup with today's date and the current time. If the first command ends with an error, stop and do not update.

## The update

5. **Take the new version's server files** (compose file, Caddy settings), replacing `0.2.0` with the new number:
   ```
   git fetch --tags
   git checkout v0.2.0
   ```
6. **Select the new images**: in `deploy/.env` change the two lines `CP_APP_IMAGE=` and `CP_POSTGRES_IMAGE=` to the ones on the release page (`nano deploy/.env`, save with Ctrl+O, Enter, exit with Ctrl+X). Add any new lines the release page asks for.
7. **Download the images**: `docker compose -f deploy/compose.yml pull`
8. **Start the new version**:
   ```
   docker compose -f deploy/compose.yml up -d --no-build --wait --wait-timeout 300
   ```
   This first runs the database migrations (`migrate`), and only when they end without error starts the new panel and worker. It ends without an error message when every service is healthy.

## Check

9. `curl -fsS https://<your domain>/api/health` answers `{"status":"ok"}`.
10. `docker compose -f deploy/compose.yml ps -a migrate` shows `Exited (0)`; `docker compose -f deploy/compose.yml logs --tail 50 app worker` shows no `error`.
11. Sign in on the phone and on the PC, open Orders, Finance and a job with photos. Ask an installer to send one photo if a job is under way.
12. Keep the previous images on the server until the next update (do not run `docker image prune -a` now): they are the quick way back.

## If something goes wrong

**Step 8 stops with `migrate` failed.** The new version did not start and the old one is already stopped, so the panel is down. The schema changes of a release run in one transaction, so a failure in them leaves the tables as they were (a failure after them, while setting up the app's login or the job queue, leaves the new schema; the previous version works on it too). Put back the two lines you noted in step 2 in `deploy/.env`, run `git checkout <the old tag>`, then steps 7 and 8 again: the old version comes back. Send `docker compose -f deploy/compose.yml logs migrate` to the developer.

**The new version starts but misbehaves.** Go back exactly as above (old lines in `deploy/.env`, `git checkout` of the old tag, steps 7 and 8). Every release's database changes only add to the schema, so the previous version works on the database the new one left (docs/BACKEND.md §18 «Migrations»); nothing entered is lost. The updater in the panel does the same by itself when the new version is unhealthy. Restore the backup from step 4 (`RUNBOOK_RESTORE.md`, to the moment just before the update with `--to-time`) only if the new version damaged data, and only after writing down what was entered since: a restore loses it. Send `docker compose -f deploy/compose.yml logs --tail 200 app worker` to the developer either way.

**The panel says an update rolled back, and the database had already changed.** Nothing to do at once: the previous version runs, with everything entered. Tell the developer; a fixed version follows, and the panel offers it as soon as it is out. Until then «Вернуть прошлую версию» is not offered (the version before would run two releases behind the database). The panel never restores the database by itself.

**Neither version starts.** The worker cannot send Telegram then: the outside uptime monitor (Settings → Server, B-44b) is what tells you. Follow «Step 8 stops with `migrate` failed» above, and send the logs to the developer.

**`pull` says `denied` or `unauthorized`.** The images on GitHub are private. Make them public once (the code is public too, and the images hold no password: CI checks this on every change): GitHub → your profile → Packages → `casaprumo-app` → Package settings → Change visibility → Public, and the same for `casaprumo-postgres`. Then repeat step 7.

## The updater agent (once per server)

The «Сервер и обновления» button (B-43b) works through a small service on the server, the updater agent (`deploy/updater`, docs/adr/0015-updater-agent.md). Install it once, after the panel itself (`RUNBOOK_INSTALL.md` step 35), from the panel's folder:

```
sudo sh deploy/updater/setup.sh
```

It ends with `The updater is running`. It also adds `UPDATER_SHARED_SECRET=` to `deploy/.env` (do not change or share that line: the panel signs its commands with it). Then restart the panel's worker once, so it reads the new line: `docker compose -f deploy/compose.yml up -d worker`. Check it at any time with `sudo sh deploy/updater/setup.sh status`, or ask it directly:

```
sudo python3 /usr/local/lib/casaprumo-updater/casaprumo-updater.py ask health
```

which answers with the running version, the containers and whether the server asks for a restart. If a release page says «Updater changed», run `sudo sh deploy/updater/setup.sh` again after the update (it keeps the secret). `sudo sh deploy/updater/setup.sh remove` takes it away; the steps above still work without it.

## Making a release (developer)

1. In a pull request: set the new version in `package.json` and `package-lock.json` (`npm version 0.2.0 --no-git-tag-version`), and in `CHANGELOG.md` rename `## [Unreleased]` to `## [0.2.0] - <date>`, with a new empty `## [Unreleased]` above it. Say in the section whether there is a migration and which `deploy/.env` lines are new. Add a line `Reboot: yes` if the server should restart after this version, and «Updater changed» if `deploy/updater` changed.
2. After the merge, tag the merge commit on main and push the tag: `git tag v0.2.0 <commit> && git push origin v0.2.0`.
3. `.github/workflows/release.yml` then checks that the tag, `package.json` and `CHANGELOG.md` agree, that the commit is on main and that CI passed on it, publishes both images to ghcr.io, starts them as the server does and checks `/api/health` and the sign-in page, and creates the release page with the CHANGELOG section and the two lines for `deploy/.env`, each pinned by its image digest, and two lines for the updater agent: the migrations the release adds (`CP_MIGRATIONS=`) and whether to restart (`CP_REQUIRES_REBOOT=`). A failed check before publishing stops it with nothing published; if the start check after publishing fails, the images exist but no release page is made, so nobody is told to use them. Fix it and release a new version: never move or reuse a published tag.
4. The first time only: make both packages public (above).
