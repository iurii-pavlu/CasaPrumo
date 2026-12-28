#!/bin/sh
# cp-restore-fetch: the part of a restore that rewrites the database folder (B-37b, B-38a-2;
# docs/RUNBOOK_RESTORE.md). Runs in a one-off container of this image, as the postgres user, while
# the database is stopped: on the PC from `npm run backup -- restore`, on the server from
# deploy/restore.sh. Arguments, all required (an empty string where unused):
#   <data folder> <store> <base backup> <recovery target time or ""> <own WAL store> <keep: 1 or "">
#   <timeline to follow> <highest timeline in use anywhere>
# The last two (decimal) come from the plan: the history that holds the moment asked for, never just
# "the latest", and what cp-restore-wal needs to give the restored database a number of its own.
# This machine's own WAL archive, which belongs to the database being replaced, is moved aside
# (not deleted) unless it is the source. With keep=1 the database being replaced is moved to
# /backups/database-before-restore-<UTC time> instead of being deleted, refused up front when the
# backup volume has no room for it. Prints @@aside@@ / @@kept@@ lines with the folders used.
set -eu
[ "$#" -eq 8 ] || { echo "usage: cp-restore-fetch <data> <store> <backup> <target> <own store> <keep> <timeline> <highest>" >&2; exit 2; }
data="$1"; store="$2"; backup="$3"; target="$4"; own="$5"; keep="$6"; timeline="$7"; highest="$8"
backups_folder() { printf '%s' "$1" | grep -Eq '^/backups/[a-z0-9][a-z0-9-]{0,39}$'; }
backups_folder "$store" || { echo "not a backup folder: $store" >&2; exit 2; }
backups_folder "$own" || { echo "not a backup folder: $own" >&2; exit 2; }
printf '%s' "$backup" | grep -Eq '^base_[0-9A-F]{24}(_D_[0-9A-F]{24})?$' || { echo "not a base backup name: $backup" >&2; exit 2; }
case "$data" in /var/lib/postgresql/data) ;; *) echo "not the database folder: $data" >&2; exit 2 ;; esac
case "$keep" in 1 | "") ;; *) echo "keep must be 1 or empty" >&2; exit 2 ;; esac
for n in "$timeline" "$highest"; do printf '%s' "$n" | grep -Eq '^[1-9][0-9]{0,8}$' || { echo "not a timeline: $n" >&2; exit 2; }; done
stamp=$(date -u +%Y%m%d%H%M%S)
# A database that holds the business's data is kept, never deleted: checked before anything moves.
if [ "$keep" = 1 ]; then
  need=$(du -sk "$data" | awk '{print $1}'); free=$(df -Pk /backups | awk 'NR==2 {print $4}')
  if [ "$free" -le "$need" ]; then echo "not enough space on the backup volume to keep the database being replaced: $((free / 1024)) MB free, $((need / 1024)) MB needed" >&2; exit 1; fi
fi
# This machine's own WAL archive belongs to the database being replaced (on a new server, the
# empty one made at the start): kept aside, never mixed with the restored database's archive.
if [ "$store" != "$own" ] && [ -n "$(ls -A "$own" 2>/dev/null)" ]; then aside="$own-before-restore-$stamp"; mv "$own" "$aside"; mkdir -p "$own"; echo "@@aside@@ $aside"; fi
if [ "$keep" = 1 ]; then
  old="/backups/database-before-restore-$stamp"; mkdir -m 700 "$old"
  for f in "$data"/* "$data"/.[!.]*; do [ -e "$f" ] || continue; mv "$f" "$old/"; done
  echo "@@kept@@ $old"
else
  find "$data" -mindepth 1 -delete
fi
WALG_FILE_PREFIX="$store" wal-g backup-fetch "$data" "$backup"
touch "$data/recovery.signal"
printf "restore_command = 'cp-restore-wal %s %s %s %%f %%p'\nrecovery_target_timeline = '%s'\n" "$store" "$timeline" "$highest" "$timeline" >> "$data/postgresql.auto.conf"
if [ -n "$target" ]; then printf "recovery_target_time = '%s'\nrecovery_target_action = 'promote'\n" "$target" >> "$data/postgresql.auto.conf"; fi
chmod 700 "$data"
