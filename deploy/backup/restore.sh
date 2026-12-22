#!/usr/bin/env bash
# Opens an encrypted backup and restores it into an EMPTY database.
#
#   restore.sh <backup.dump.cms> <private key file>
#   TARGET_DATABASE_URL  the empty database to restore into
set -euo pipefail
umask 077
[ $# -eq 2 ] || { echo "Usage: TARGET_DATABASE_URL=... restore.sh <backup.dump.cms> <private key file>" >&2; exit 1; }
: "${TARGET_DATABASE_URL:?}"
bin="${PG_BIN:+$PG_BIN/}"
openssl="${OPENSSL_BIN:-openssl}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

count="$("${bin}psql" "$TARGET_DATABASE_URL" -XAtq -c "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'")"
[ "$count" = "0" ] || { echo "The target database is not empty. Restore into a new one." >&2; exit 1; }

"$openssl" cms -decrypt -binary -inform DER -in "$1" -inkey "$2" -out "$work/pronto.dump"
"${bin}pg_restore" --no-owner --no-privileges --no-comments --exit-on-error --single-transaction --dbname="$TARGET_DATABASE_URL" "$work/pronto.dump"
echo "Restored."
