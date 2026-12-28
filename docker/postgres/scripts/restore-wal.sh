#!/bin/sh
# cp-restore-wal: the restore_command of a restore (cp-restore-fetch writes it into the settings).
#   <store> <timeline to follow> <highest timeline in use anywhere> <file wanted> <path to put it>
# It fetches the file with WAL-G. One thing it adds: at the end PostgreSQL looks for a free timeline
# number by asking for the .history files after the one it followed, and it can see this folder only.
# The numbers in use in the offsite bucket or in this server's own archive are answered with a
# placeholder, so the restored database takes a number nobody has used, and its files never meet
# others of the same name. PostgreSQL only checks that such a file is there; it does not read it.
set -eu
[ "$#" -eq 5 ] || { echo "usage: cp-restore-wal <store> <timeline> <highest> <file> <path>" >&2; exit 2; }
store="$1"; follow="$2"; highest="$3"; file="$4"; path="$5"
if printf '%s' "$file" | grep -Eq '^[0-9A-F]{8}\.history$'; then
  number=$((0x${file%.history}))
  if [ "$number" -gt "$follow" ] && [ "$number" -le "$highest" ]; then
    echo "# timeline $number is in use" > "$path"
    exit 0
  fi
fi
WALG_FILE_PREFIX="$store" exec wal-g wal-fetch "$file" "$path"
