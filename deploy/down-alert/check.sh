#!/usr/bin/env bash
# Checks from outside whether Pronto is up, and sends a Telegram message when
# that changes. CHECK_URL is a readiness address: it answers 200 only while the
# site, the database and the customer worker are all working.
# PREVIOUS is the last check's result ("failure" means it was already reported).
# Exits 1 while Pronto is down, so the run itself shows as failed.
set -euo pipefail
: "${CHECK_URL:?Set CHECK_URL}"
attempts=${ATTEMPTS:-10} wait=${WAIT_SECONDS:-30}

notify() {
  if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] || [ -z "${TELEGRAM_CHAT_ID:-}" ]; then
    echo "Telegram isn't set up, so no message was sent."; return 0
  fi
  # Passed on stdin so the token never appears in the process list or the log.
  printf 'url = "%s/bot%s/sendMessage"\n' "${TELEGRAM_API:-https://api.telegram.org}" "$TELEGRAM_BOT_TOKEN" |
    curl --silent --fail --output /dev/null --max-time 20 --config - \
      --form-string "chat_id=$TELEGRAM_CHAT_ID" --form-string "text=$1" ||
    { echo "The Telegram message could not be sent."; return 1; }
}

# A sleeping free server needs a few minutes to start, so one failure isn't "down".
for attempt in $(seq 1 "$attempts"); do
  code=$(curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' "$CHECK_URL" || true)
  if [ "$code" = 200 ]; then
    echo "Pronto is up (attempt $attempt)."
    if [ "${PREVIOUS:-}" = failure ]; then notify "Pronto is back up."; fi
    exit 0
  fi
  echo "Attempt $attempt: got ${code:-nothing}."
  if [ "$attempt" -lt "$attempts" ]; then sleep "$wait"; fi
done
if [ "${PREVIOUS:-}" != failure ]; then
  notify "Pronto is down: the site, database or customer worker has not answered for several minutes. Customers may be waiting. Check the Render dashboard first." || true
fi
exit 1
