#!/bin/bash
# ============================================
# QaliSuite — restore a backup into a NEW database
#
#   bash deploy/restore.sh <backup-file> <new-database-name> [app-dir]
#
# Never restores over the live database: it creates <new-database-name>, and
# refuses if it exists. Check the restored data, then point DATABASE_URL /
# DIRECT_DATABASE_URL at it (or rename databases during a maintenance window).
#
# Steps: checksum (when the .sha256 is beside the file) → decrypt (.enc, with
# BACKUP_PASSPHRASE from .env) → pg_restore → re-create the triggers whose
# WHEN clauses compare ltree paths. pg_restore runs with an empty search_path,
# where the ltree "=" operator cannot be found, so those few triggers fail on
# a plain restore; they are replayed here with the schema on the path.
# ============================================

set -euo pipefail

FILE="${1:?backup file}"
TARGET="${2:?name for the new database}"
APP_DIR="${3:-/opt/qalisuite}"
ENV_FILE="$APP_DIR/.env"

envget() { sed -n "s/^$1=//p" "$ENV_FILE" | head -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE" >&2; exit 1; }
[[ "$TARGET" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Database name: lowercase letters, digits and _ only" >&2; exit 1; }

DB_URL="$(envget DIRECT_DATABASE_URL)"
[ -n "$DB_URL" ] || { echo "No DIRECT_DATABASE_URL in $ENV_FILE" >&2; exit 1; }
TARGET_URL="$(echo "$DB_URL" | sed -E "s#/[^/?]+(\?|$)#/$TARGET\1#")"

if [ -f "$FILE.sha256" ]; then
  (cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256") || { echo "Checksum does not match" >&2; exit 1; }
fi

WORK="$(mktemp -d)"
trap 'shred -u "$WORK"/* 2>/dev/null; rm -rf "$WORK"' EXIT
DUMP="$FILE"
if [[ "$FILE" == *.enc ]]; then
  export BACKUP_PASSPHRASE="$(envget BACKUP_PASSPHRASE)"
  [ -n "$BACKUP_PASSPHRASE" ] || { echo "BACKUP_PASSPHRASE is needed to decrypt" >&2; exit 1; }
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$FILE" -out "$WORK/restore.dump"
  DUMP="$WORK/restore.dump"
fi
pg_restore --list "$DUMP" >/dev/null

if psql "$DB_URL" -qAt -c "SELECT 1 FROM pg_database WHERE datname = '$TARGET'" | grep -q 1; then
  echo "Database $TARGET already exists — choose a new name." >&2; exit 1
fi
psql "$DB_URL" -q -c "CREATE DATABASE \"$TARGET\""

echo "==> Restoring into $TARGET"
pg_restore --no-owner --dbname="$TARGET_URL" "$DUMP" 2> "$WORK/restore.err" || true

echo "==> Re-creating triggers that need the schema on the search path"
pg_restore --list "$DUMP" | grep -E " TRIGGER " > "$WORK/triggers.list" || true
if [ -s "$WORK/triggers.list" ]; then
  pg_restore --use-list="$WORK/triggers.list" --file=- "$DUMP" \
    | sed "s/SELECT pg_catalog.set_config('search_path', '', false);/SET search_path = public;/" \
    | psql "$TARGET_URL" -q 2>&1 | grep -v "already exists" || true
fi

LEFT="$(grep -c '^pg_restore: error' "$WORK/restore.err" || true)"
echo "==> Done. Restore errors: $LEFT (trigger errors among them are repaired above)."
grep '^pg_restore: error' "$WORK/restore.err" | grep -v 'ltree = public.ltree' && echo "    ^ check these" || true
psql "$TARGET_URL" -qAt -c "SELECT 'companies: ' || count(*) FROM companies UNION ALL SELECT 'users: ' || count(*) FROM users UNION ALL SELECT 'journal entries: ' || count(*) FROM journal_entries"
