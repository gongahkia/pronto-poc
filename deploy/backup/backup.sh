#!/usr/bin/env bash
# Makes one encrypted, restore-tested backup of a Pronto database.
#
#   SOURCE_DATABASE_URL  the database to back up (read only)
#   VERIFY_DATABASE_URL  an empty throwaway local database to test the restore in
#   BACKUP_CERTIFICATE   path to the public certificate (backup.crt)
#   OUTPUT_DIR           where the encrypted file goes
#
# Only the certificate is needed here. The private key that opens a backup
# stays with the founders and never goes on this machine or in GitHub.
set -euo pipefail
umask 077
: "${SOURCE_DATABASE_URL:?}" "${VERIFY_DATABASE_URL:?}" "${BACKUP_CERTIFICATE:?}" "${OUTPUT_DIR:?}"
bin="${PG_BIN:+$PG_BIN/}"
openssl="${OPENSSL_BIN:-openssl}"

case "$VERIFY_DATABASE_URL" in
  *@127.0.0.1[:/]*|*@localhost[:/]*) ;;
  *) echo "The verify database must be on this machine." >&2; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sql() { "${bin}psql" "$1" -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
tables="select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"

if [ "$(sql "$VERIFY_DATABASE_URL" "$tables")" != "0" ]; then
  echo "The verify database is not empty." >&2; exit 1
fi

"${bin}pg_dump" --format=custom --no-owner --no-privileges --file="$work/pronto.dump" "$SOURCE_DATABASE_URL"
"${bin}pg_restore" --no-owner --no-privileges --no-comments --exit-on-error --single-transaction --dbname="$VERIFY_DATABASE_URL" "$work/pronto.dump"

for check in "$tables" "select max(filename) from schema_migrations" "select count(*) from clients"; do
  if [ "$(sql "$SOURCE_DATABASE_URL" "$check")" != "$(sql "$VERIFY_DATABASE_URL" "$check")" ]; then
    echo "The restored copy does not match the source ($check)." >&2; exit 1
  fi
done

mkdir -p "$OUTPUT_DIR"
file="$OUTPUT_DIR/pronto-$(date -u +%Y%m%dT%H%M%SZ).dump.cms"
"$openssl" cms -encrypt -binary -stream -aes-256-gcm -outform DER -in "$work/pronto.dump" -out "$file" "$BACKUP_CERTIFICATE"
test -s "$file"
echo "$file"
