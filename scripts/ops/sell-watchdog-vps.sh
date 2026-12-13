#!/usr/bin/env bash
# VPS entrypoint for scripts/sell-watchdog.sh.
#
# Exchanges the machine identity in /etc/gray/infisical.env for a short-lived
# Infisical token (kept in this process only, never written to disk or printed)
# and runs the watchdog with the /cloudflare secrets injected, so an automatic
# repair can run `wrangler deploy`. If the Infisical login fails the checks and
# the email alerts still run (email goes via /opt/grayyachts-alerts/gmail_alert.py,
# independent of Infisical), but a repair would fail at the deploy step and the
# alert says so.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WATCHDOG="${WATCHDOG_SCRIPT:-$HERE/sell-watchdog.sh}"
: "${INFISICAL_ENV_FILE:=/etc/gray/infisical.env}"
: "${INFISICAL_PROJECT_ID:=a2bd6440-6030-48c5-901b-601ffa5b879d}"
: "${INFISICAL_ENV:=prod}"

if [[ -r "$INFISICAL_ENV_FILE" ]]; then
  set -a; . "$INFISICAL_ENV_FILE"; set +a
fi
TOKEN=""
if [[ -n "${INFISICAL_CLIENT_ID:-}" && -n "${INFISICAL_CLIENT_SECRET:-}" ]]; then
  TOKEN="$(infisical login --method=universal-auth --client-id="$INFISICAL_CLIENT_ID" \
    --client-secret="$INFISICAL_CLIENT_SECRET" --silent --plain 2>/dev/null)" || TOKEN=""
fi
unset INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET
if [[ -z "$TOKEN" ]]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S')  sell-watchdog-vps: infisical login failed; running checks without deploy credentials" >&2
  exec /bin/bash "$WATCHDOG" "$@"
fi
# Token goes in the environment, not argv, so it never shows up in `ps`.
export INFISICAL_TOKEN="$TOKEN"
exec infisical run --projectId "$INFISICAL_PROJECT_ID" --env "$INFISICAL_ENV" --path /cloudflare \
  --silent -- /bin/bash "$WATCHDOG" "$@"
