#!/usr/bin/env bash
# Restores a backup into an EMPTY database. Needs RESTORE_URL and BACKUP_PASSPHRASE. Usage: restore.sh <file>
set -euo pipefail
: "${RESTORE_URL:?Set RESTORE_URL to the empty target database}" "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}" "${1:?Give the backup file}"
export BACKUP_PASSPHRASE
RESTORE_URL="${RESTORE_URL//&uselibpqcompat=true/}"
tables=$(psql "$RESTORE_URL" -XAtc "select count(*) from information_schema.tables where table_schema = 'public'")
if [ "$tables" != 0 ]; then echo "The target has $tables tables. This script never overwrites data: create a new database first." >&2; exit 1; fi
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$1" -out "$tmp"
# Row security policies name this role, and roles are not part of a dump.
psql "$RESTORE_URL" -XqAtc "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'fwai_tenant') then create role fwai_tenant nologin nobypassrls; end if; execute format('grant fwai_tenant to %I', current_user); end \$\$"
list=$(mktemp); trap 'rm -f "$tmp" "$list"' EXIT
pg_restore --list "$tmp" | grep -v ' SCHEMA - public\| COMMENT - SCHEMA public' > "$list"
pg_restore --dbname="$RESTORE_URL" --no-owner --exit-on-error --single-transaction --use-list="$list" "$tmp"
echo "Restored. Start the services with the SAME ENCRYPTION_KEY, or stored WhatsApp sessions cannot be opened."
