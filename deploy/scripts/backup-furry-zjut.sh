#!/usr/bin/env bash
# Encrypted PostgreSQL dump using age (supports MLKEM768-X25519 post-quantum recipient).
# The optional upload hook receives archive and checksum paths.
set -euo pipefail
umask 077

export PATH="/usr/local/bin:/www/server/pgsql/bin:$PATH"

BACKUP_DIR="${BACKUP_DIR:-/opt/furry-zjut/backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
REQUIRE_OFFSITE="${REQUIRE_OFFSITE:-0}"

if [[ "$REQUIRE_OFFSITE" != 0 && "$REQUIRE_OFFSITE" != 1 ]]; then
  echo "REQUIRE_OFFSITE must be 0 or 1" >&2; exit 1
fi
if [[ "$REQUIRE_OFFSITE" == 1 && -z "${BACKUP_UPLOAD_HOOK:-}" ]]; then
  echo "An upload hook is required for offsite backups" >&2; exit 1
fi

command -v age >/dev/null
command -v pg_dump >/dev/null
command -v sha256sum >/dev/null

AGE_ARGS=()
if [[ -n "${BACKUP_AGE_RECIPIENT_FILE:-}" && -f "${BACKUP_AGE_RECIPIENT_FILE}" ]]; then
  AGE_ARGS=(-R "$BACKUP_AGE_RECIPIENT_FILE")
elif [[ -n "${BACKUP_AGE_RECIPIENT:-}" ]]; then
  AGE_ARGS=(-r "$BACKUP_AGE_RECIPIENT")
else
  echo "Set BACKUP_AGE_RECIPIENT_FILE or BACKUP_AGE_RECIPIENT to an age public recipient" >&2
  exit 1
fi

PG_TARGET=""
if [[ -n "${DATABASE_URL:-}" ]]; then
  PG_TARGET="${DATABASE_URL/+psycopg/}"
elif [[ -n "${PGDATABASE:-}" ]]; then
  PG_TARGET="$PGDATABASE"
else
  echo "Set DATABASE_URL or PGDATABASE" >&2
  exit 1
fi

mkdir -p -- "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd -P)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP="$(mktemp "$BACKUP_DIR/furry-zjut-${STAMP}-XXXXXXXX.age.tmp")"
trap 'rm -f -- "$TMP"' EXIT
ARCHIVE="${TMP%.tmp}"

pg_dump --format=custom --no-owner --no-privileges "$PG_TARGET" | age "${AGE_ARGS[@]}" > "$TMP"
[[ -s "$TMP" ]] || { echo "Empty encrypted backup" >&2; exit 1; }
mv -- "$TMP" "$ARCHIVE"
(cd "$BACKUP_DIR" && sha256sum "$(basename "$ARCHIVE")" > "$(basename "$ARCHIVE").sha256")

if [[ "$BACKUP_RETENTION_DAYS" =~ ^[0-9]+$ && "$BACKUP_RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'furry-zjut-*.age' -o -name 'furry-zjut-*.age.sha256' \) \
    -mtime +"$BACKUP_RETENTION_DAYS" -delete
fi

if [[ -n "${BACKUP_UPLOAD_HOOK:-}" ]]; then
  "$BACKUP_UPLOAD_HOOK" "$ARCHIVE" "$ARCHIVE.sha256"
  echo "Encrypted backup uploaded: $ARCHIVE"
else
  echo "Encrypted backup created: $ARCHIVE ($(stat -c%s "$ARCHIVE") bytes)"
fi
