#!/bin/bash
# Hourly Writing backup, workday hours. Dumps only the
# writingpieces collection (pieces, status, draft/version/scrap
# markdown) from the Commonplace mongo container.
#
# Schedule (johnnyserv crontab, America/Chicago):
#   0 6-18 * * 1-5  ~/backups/writing/bin/backup.sh >> ~/backups/writing/cron.log 2>&1
# Retention: 14 days of hourly snapshots, newest always kept.
# The daily whole-Commonplace backup (30 days) still runs at
# 03:30; this is the finer-grained safety net for active writing.
#
# Restore one snapshot (deliberate, replaces the collection):
#   docker exec -i commonplace-mongo-1 mongorestore --archive --gzip \
#     --nsInclude='commonplace-prod.writingpieces' --drop \
#     < ~/backups/writing/snapshots/<stamp>/writingpieces.archive.gz
# writingpieces.json.gz in each snapshot is the same data as
# JSON lines, for reading a single piece back by hand.
set -euo pipefail
export TZ=America/Chicago
ROOT="${WRITING_BACKUP_ROOT:-$HOME/backups/writing}"
SNAPS="$ROOT/snapshots"
STAMP="$(date +%F-%H%M)"
DEST="$SNAPS/$STAMP"
TMP="$SNAPS/.tmp-$STAMP-$$"
LOG="$ROOT/backup.log"
MONGO_CONTAINER="${MONGO_CONTAINER:-commonplace-mongo-1}"
DB="${WRITING_BACKUP_DB:-commonplace-prod}"
KEEP_DAYS="${WRITING_BACKUP_KEEP_DAYS:-14}"
mkdir -p "$SNAPS"
chmod 700 "$ROOT" "$SNAPS"
exec 9>"$ROOT/.lock"
flock -n 9 || { echo "$(date -Is) SKIP already running" >>"$LOG"; exit 0; }
log() { echo "$(date -Is) $*" | tee -a "$LOG"; }
trap 'rm -rf "$TMP"' EXIT
if [ -e "$DEST" ]; then log "SKIP $STAMP already exists"; exit 0; fi
mkdir -p "$TMP"
chmod 700 "$TMP"
log "START $STAMP"

# Archive dump of just the writing collection, validated by a
# dry-run restore parse (restores nothing).
docker exec "$MONGO_CONTAINER" mongodump --quiet --db "$DB" \
  --collection writingpieces --archive --gzip \
  > "$TMP/writingpieces.archive.gz"
docker exec -i "$MONGO_CONTAINER" mongorestore --archive --gzip --dryRun \
  < "$TMP/writingpieces.archive.gz" > "$TMP/mongorestore-dryrun.txt" 2>&1

# Human-readable copy: JSON lines, gzipped.
docker exec "$MONGO_CONTAINER" mongoexport --quiet --db "$DB" \
  --collection writingpieces | gzip > "$TMP/writingpieces.json.gz"
gzip -t "$TMP/writingpieces.json.gz"

PIECES="$(docker exec "$MONGO_CONTAINER" mongosh --quiet --eval \
  "db.getSiblingDB('$DB').writingpieces.countDocuments({})" | tail -1)"
{
  echo "stamp: $STAMP"
  echo "host: $(hostname)"
  echo "db: $DB"
  echo "collection: writingpieces"
  echo "pieces: $PIECES"
  du -h "$TMP"/*
} > "$TMP/manifest.txt"
(cd "$TMP" && sha256sum writingpieces.archive.gz writingpieces.json.gz > SHA256SUMS)
chmod -R go-rwx "$TMP"
mv "$TMP" "$DEST"
ln -sfn "snapshots/$STAMP" "$ROOT/latest"
trap - EXIT
log "DONE $STAMP pieces=$PIECES archive=$(stat -c%s "$DEST/writingpieces.archive.gz") bytes json=$(stat -c%s "$DEST/writingpieces.json.gz") bytes"

# Retention: prune snapshots older than KEEP_DAYS, keep newest.
cutoff="$(date -d "$KEEP_DAYS days ago" +%F)"
newest="$(ls "$SNAPS" | grep '^20' | sort | tail -1 || true)"
for d in "$SNAPS"/20*-*-*-*; do
  [ -d "$d" ] || continue
  name="$(basename "$d")"
  if [[ "${name:0:10}" < "$cutoff" && "$name" != "$newest" ]]; then
    rm -rf "$d"
    log "PRUNED $name"
  fi
done
log "retained: $(ls "$SNAPS" | grep -c '^20') snapshots, total disk $(du -sh "$ROOT" | cut -f1)"
