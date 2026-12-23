#!/bin/bash
# Writing backup, change-triggered. Every 10 minutes cron hashes
# the writingpieces collection (pieces, status, draft/version/
# scrap markdown) from the Commonplace mongo container; a
# snapshot is taken only when the hash differs from the last
# backed-up hash. Unchanged checks exit quietly.
#
# Schedule (johnnyserv crontab):
#   */10 * * * *  ~/backups/writing/bin/backup.sh >> ~/backups/writing/cron.log 2>&1
# Retention: 14 days of snapshots, newest always kept.
# The daily whole-Commonplace backup (30 days) still runs at
# 03:30; this is the finer-grained safety net for active writing.
# Force a snapshot regardless of hash: backup.sh --force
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
STAMP="$(date +%F-%H%M%S)"
DEST="$SNAPS/$STAMP"
TMP="$SNAPS/.tmp-$STAMP-$$"
LOG="$ROOT/backup.log"
HASH_FILE="$ROOT/.last-hash"
CHECK_FILE="$ROOT/.last-check"
MONGO_CONTAINER="${MONGO_CONTAINER:-commonplace-mongo-1}"
DB="${WRITING_BACKUP_DB:-commonplace-prod}"
KEEP_DAYS="${WRITING_BACKUP_KEEP_DAYS:-14}"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1
mkdir -p "$SNAPS"
chmod 700 "$ROOT" "$SNAPS"
exec 9>"$ROOT/.lock"
flock -n 9 || { echo "$(date -Is) SKIP already running" >>"$LOG"; exit 0; }
log() { echo "$(date -Is) $*" | tee -a "$LOG"; }
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP"
chmod 700 "$TMP"

# Canonical export (one JSON doc per line, sorted) and its hash.
# Sorting makes the hash independent of mongoexport order.
docker exec "$MONGO_CONTAINER" mongoexport --quiet --db "$DB" \
  --collection writingpieces | LC_ALL=C sort > "$TMP/writingpieces.json"
HASH="$(sha256sum "$TMP/writingpieces.json" | cut -d' ' -f1)"
echo "$(date -Is) $HASH" > "$CHECK_FILE"
LAST_HASH="$(cat "$HASH_FILE" 2>/dev/null || true)"
if [ "$FORCE" -eq 0 ] && [ "$HASH" = "$LAST_HASH" ] && [ -e "$ROOT/latest" ]; then
  exit 0
fi
log "START $STAMP hash=${HASH:0:12} previous=${LAST_HASH:0:12}"

# Archive dump of just the writing collection, validated by a
# dry-run restore parse (restores nothing).
docker exec "$MONGO_CONTAINER" mongodump --quiet --db "$DB" \
  --collection writingpieces --archive --gzip \
  > "$TMP/writingpieces.archive.gz"
docker exec -i "$MONGO_CONTAINER" mongorestore --archive --gzip --dryRun \
  < "$TMP/writingpieces.archive.gz" > "$TMP/mongorestore-dryrun.txt" 2>&1

# Human-readable copy: the hashed JSON lines, gzipped.
gzip -c "$TMP/writingpieces.json" > "$TMP/writingpieces.json.gz"
gzip -t "$TMP/writingpieces.json.gz"
rm "$TMP/writingpieces.json"

PIECES="$(docker exec "$MONGO_CONTAINER" mongosh --quiet --eval \
  "db.getSiblingDB('$DB').writingpieces.countDocuments({})" | tail -1)"
{
  echo "stamp: $STAMP"
  echo "host: $(hostname)"
  echo "db: $DB"
  echo "collection: writingpieces"
  echo "pieces: $PIECES"
  echo "sha256: $HASH"
  du -h "$TMP"/*
} > "$TMP/manifest.txt"
(cd "$TMP" && sha256sum writingpieces.archive.gz writingpieces.json.gz > SHA256SUMS)
chmod -R go-rwx "$TMP"
mv "$TMP" "$DEST"
ln -sfn "snapshots/$STAMP" "$ROOT/latest"
echo "$HASH" > "$HASH_FILE"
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
