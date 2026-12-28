#!/bin/sh
# cp-restore-timelines: which histories ("timelines") a folder of backups holds, for the plan of a
# restore (src/server/backups/timelines.ts; docs/adr/0013-backups-offsite.md, part 4). Every restore
# starts a new timeline; timeline 1 is the database before the first one. One argument:
#   <store>
# For every timeline after the first it prints:
#   @@timeline@@ <8 hex digits>
#   its .history file as PostgreSQL wrote it (parent, position where it left it, reason)
#   @@began@@ <UTC time of the first transaction on it, or nothing when its first files are gone>
# The time is read from the WAL itself: cp-restore-settle writes a transaction right after the
# promotion, before anybody can use the restored database.
set -eu
[ "$#" -eq 1 ] || { echo "usage: cp-restore-timelines <store>" >&2; exit 2; }
store="$1"
printf '%s' "$store" | grep -Eq '^/backups/[a-z0-9][a-z0-9-]{0,39}$' || { echo "not a backup folder: $store" >&2; exit 2; }
[ -d "$store/wal_005" ] || exit 0
export WALG_FILE_PREFIX="$store"
export TZ=UTC
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
trap 'exit 1' HUP INT TERM
for file in "$store"/wal_005/*.history.*; do
  [ -e "$file" ] || continue
  timeline=$(basename "$file" | cut -c1-8)
  printf '%s' "$timeline" | grep -Eq '^[0-9A-F]{8}$' || continue
  case "$file" in *.tmp.*) continue ;; esac
  wal-g wal-fetch "$timeline.history" "$d/$timeline.history" > "$d/log" 2>&1 || { tail -n 5 "$d/log" >&2; exit 1; }
  echo "@@timeline@@ $timeline"
  cat "$d/$timeline.history"
  echo
  # The last line names the position where this timeline begins, e.g. 0/5000110.
  from=$(awk 'NF >= 2 && $1 ~ /^[0-9]+$/ { at = $2 } END { print at }' "$d/$timeline.history")
  printf '%s' "$from" | grep -Eq '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$' || { echo "$timeline.history cannot be read" >&2; exit 1; }
  log=$((0x${from%/*})); segment=$((0x${from#*/} >> 24))
  # Its first WAL file, and the two after it in case the first one ends right there.
  n=0
  while [ "$n" -lt 3 ]; do
    name=$(printf '%s%08X%08X' "$timeline" "$log" "$segment")
    wal-g wal-fetch "$name" "$d/$name" > "$d/log" 2>&1 || break
    segment=$((segment + 1)); if [ "$segment" -gt 255 ]; then segment=0; log=$((log + 1)); fi
    n=$((n + 1))
  done
  began=
  if [ "$n" -gt 0 ]; then
    began=$(pg_waldump --path="$d" --timeline="$((0x$timeline))" --start="$from" --rmgr=Transaction 2> /dev/null |
      sed -n 's/.*desc: COMMIT \([0-9-]* [0-9:.]*\) UTC.*/\1/p' | head -n 1) || true
  fi
  echo "@@began@@ $began"
  rm -f "$d"/0*
done
