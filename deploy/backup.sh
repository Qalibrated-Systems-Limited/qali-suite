#!/bin/bash
# ============================================
# QaliSuite — database backup
#
#   bash deploy/backup.sh [app-dir]                  # a scheduled backup (nightly)
#   bash deploy/backup.sh [app-dir] --if-requested   # only if "Back up now" was pressed
#
# Installed by deploy/setup-cron.sh. Every run:
#   1. dumps the whole database (pg_dump custom format — compressed),
#   2. VERIFIES the dump by reading its table of contents back (pg_restore -l),
#   3. records a SHA-256 checksum,
#   4. ENCRYPTS it (AES-256, PBKDF2) when BACKUP_PASSPHRASE is set in .env,
#   5. copies it OFF THE SERVER when BACKUP_RCLONE_REMOTE is set (rclone),
#   6. keeps 14 daily, 8 weekly (Sunday) and 12 monthly (1st) copies,
#   7. writes the result to backup_runs, which Settings → Backups shows,
#   8. purges audit events older than each company's retention.
#
# Reads DIRECT_DATABASE_URL (the owner role: pg_dump must see every row, and
# RLS would hide them from the application role) from .env without sourcing it.
#
# Restore into a NEW database (never over the live one):
#   bash deploy/restore.sh /var/backups/qalisuite/qalisuite-YYYYmmdd-HHMMSS.dump.enc qalisuite_restore
# Test a restore every few months — a backup that has never been restored is
# a hope, not a backup.
# ============================================

set -euo pipefail

APP_DIR="${1:-/opt/qalisuite}"
MODE="${2:-}"
ENV_FILE="$APP_DIR/.env"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/qalisuite}"
LOCK="/tmp/qalisuite-backup.lock"

envget() { sed -n "s/^$1=//p" "$ENV_FILE" | head -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE" >&2; exit 1; }
DB_URL="$(envget DIRECT_DATABASE_URL)"
[ -n "$DB_URL" ] || DB_URL="$(envget DATABASE_URL)"
[ -n "$DB_URL" ] || { echo "No DIRECT_DATABASE_URL in $ENV_FILE" >&2; exit 1; }
export BACKUP_PASSPHRASE="$(envget BACKUP_PASSPHRASE)"
REMOTE="$(envget BACKUP_RCLONE_REMOTE)"

q() { psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt -c "$1"; }

# One backup at a time.
exec 9>"$LOCK"
flock -n 9 || { echo "Another backup is running"; exit 0; }

if [ "$MODE" = "--if-requested" ]; then
  RUN_ID="$(q "UPDATE backup_runs SET status='running', started_at=now()
                WHERE id = (SELECT id FROM backup_runs WHERE status='requested' ORDER BY id LIMIT 1)
                RETURNING id")"
  [ -n "$RUN_ID" ] || exit 0
else
  RUN_ID="$(q "INSERT INTO backup_runs (status, kind, started_at) VALUES ('running','scheduled',now()) RETURNING id")"
fi

fail() {
  local msg="${1//\'/\'\'}"
  q "UPDATE backup_runs SET status='failed', finished_at=now(), error='${msg:0:900}' WHERE id=$RUN_ID" || true
  q "SELECT audit_note('backup', 'backup_runs', '$RUN_ID', 'Backup failed: ${msg:0:200}')" >/dev/null 2>&1 || true
  echo "Backup failed: $1" >&2
  exit 1
}
trap 'fail "unexpected error on line $LINENO"' ERR

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
FILE="$BACKUP_DIR/qalisuite-$STAMP.dump"

pg_dump "$DB_URL" --format=custom --compress=9 --no-owner --file="$FILE" 2>"$FILE.err" \
  || fail "pg_dump: $(tail -c 400 "$FILE.err")"
rm -f "$FILE.err"

# A dump that cannot be listed cannot be restored.
pg_restore --list "$FILE" >/dev/null 2>&1 || fail "the dump did not verify (pg_restore --list)"

ENCRYPTED=false
if [ -n "$BACKUP_PASSPHRASE" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE \
    -in "$FILE" -out "$FILE.enc" || fail "encryption failed"
  shred -u "$FILE" 2>/dev/null || rm -f "$FILE"
  FILE="$FILE.enc"
  ENCRYPTED=true
fi
chmod 600 "$FILE"

SHA="$(sha256sum "$FILE" | cut -d' ' -f1)"
SIZE="$(stat -c %s "$FILE")"
echo "$SHA  $(basename "$FILE")" > "$FILE.sha256"

OFFSITE=false
if [ -n "$REMOTE" ] && command -v rclone >/dev/null 2>&1; then
  if rclone copy "$FILE" "$REMOTE" && rclone copy "$FILE.sha256" "$REMOTE"; then
    OFFSITE=true
  else
    echo "Off-site copy failed; the local backup is kept" >&2
  fi
fi

q "UPDATE backup_runs SET status='succeeded', finished_at=now(), file_name='$(basename "$FILE")',
     size_bytes=$SIZE, sha256='$SHA', encrypted=$ENCRYPTED, offsite=$OFFSITE, verified=true
   WHERE id=$RUN_ID"
q "SELECT audit_note('backup', 'backup_runs', '$RUN_ID', 'Backup $(basename "$FILE") completed ($SIZE bytes)')" >/dev/null 2>&1 || true

# Retention: 14 daily, 8 weekly (Sundays), 12 monthly (the 1st). Remote copies
# follow the remote's own lifecycle rules.
now=$(date -u +%s)
for f in "$BACKUP_DIR"/qalisuite-*.dump*; do
  case "$f" in *.sha256) continue ;; esac
  [ -e "$f" ] || continue
  d="$(basename "$f" | sed -E 's/^qalisuite-([0-9]{8})-.*/\1/')"
  t=$(date -u -d "$d" +%s 2>/dev/null) || continue
  age=$(( (now - t) / 86400 ))
  dow=$(date -u -d "$d" +%u); dom=$(date -u -d "$d" +%d)
  keep=false
  [ $age -le 14 ] && keep=true
  [ $age -le 56 ] && [ "$dow" = "7" ] && keep=true
  [ $age -le 366 ] && [ "$dom" = "01" ] && keep=true
  if [ "$keep" = false ]; then rm -f "$f" "$f.sha256"; fi
done

# Audit retention, nightly only. The one place allowed to delete from the
# audit log, and it says so for its own transaction.
if [ "$MODE" != "--if-requested" ]; then
  psql "$DB_URL" -v ON_ERROR_STOP=1 -qAt >/dev/null <<'SQL' || echo "Audit purge failed" >&2
BEGIN;
SELECT set_config('app.audit_purge', 'on', true);
DELETE FROM audit_events e
 USING (SELECT c.id AS company_id, COALESCE(s.audit_retention_days, 2555) AS days
          FROM companies c LEFT JOIN company_settings s ON s.company_id = c.id) r
 WHERE e.company_id = r.company_id
   AND e.occurred_at < now() - make_interval(days => r.days);
COMMIT;
SQL
fi

trap - ERR
echo "Backup OK: $FILE ($SIZE bytes, sha256 $SHA, encrypted=$ENCRYPTED, offsite=$OFFSITE)"
