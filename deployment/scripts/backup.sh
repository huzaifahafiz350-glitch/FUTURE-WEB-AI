#!/usr/bin/env bash
# Encrypted database backup. Needs DIRECT_URL and BACKUP_PASSPHRASE. Usage: backup.sh [folder]
set -euo pipefail
: "${DIRECT_URL:?Set DIRECT_URL}" "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}"
export BACKUP_PASSPHRASE
# This part of the address is for Node only. The PostgreSQL tools refuse it.
DIRECT_URL="${DIRECT_URL//&uselibpqcompat=true/}"
dir="${1:-backups}"; keep="${BACKUP_KEEP_DAYS:-14}"
umask 077; mkdir -p "$dir"
file="$dir/fwai-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
trap 'rm -f "$file.part"' EXIT
# Only our schema. Supabase manages its own schemas (auth, storage) and backs them up itself.
pg_dump "$DIRECT_URL" --format=custom --schema=public --no-owner | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -out "$file.part"
# Prove that the file opens before it counts as a backup.
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$file.part" | pg_restore --list > /dev/null
mv "$file.part" "$file"
find "$dir" -maxdepth 1 -name 'fwai-*.dump.enc' -mtime "+$keep" -delete
echo "$file"
