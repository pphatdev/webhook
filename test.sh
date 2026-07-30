#!/usr/bin/env bash
# Manual test harness for the webhook Worker.
# Usage:
#   ./test.sh                    # safe tests only (ping, bad sig, skipped branch/release)
#   ./test.sh --trigger          # ALSO fires push-to-master and release-published (real Pages builds)
#   URL=https://... ./test.sh    # override target URL
# Env:
#   NO_COLOR=1  disable colored output (also auto-disabled when stdout is not a TTY)

set -euo pipefail

ENV_FILE="${ENV_FILE:-.dev.vars}"
TRIGGER=0

for arg in "$@"; do
    case "$arg" in
        -t|--trigger) TRIGGER=1 ;;
        -h|--help)
            sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
    esac
done

# Colors: only when stdout is a TTY and NO_COLOR is unset (https://no-color.org)
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
    C_RESET=$'\033[0m'
    C_DIM=$'\033[2m'
    C_BOLD=$'\033[1m'
    C_RED=$'\033[31m'
    C_GREEN=$'\033[32m'
    C_YELLOW=$'\033[33m'
    C_BLUE=$'\033[34m'
    C_CYAN=$'\033[36m'
else
    C_RESET= C_DIM= C_BOLD= C_RED= C_GREEN= C_YELLOW= C_BLUE= C_CYAN=
fi

# Load KEY=VALUE lines from ENV_FILE without overriding values already set
# in the caller's environment. Strips surrounding quotes.
SECRET_SOURCE="$ENV_FILE"
[[ -n "${GITHUB_WEBHOOK_SECRET:-}" ]] && SECRET_SOURCE="env"

if [[ -f "$ENV_FILE" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
        [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
        [[ ! "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] && continue
        key="${BASH_REMATCH[1]}"
        val="${BASH_REMATCH[2]}"
        val="${val%\"}"; val="${val#\"}"
        val="${val%\'}"; val="${val#\'}"
        [[ -z "${!key:-}" ]] && export "$key=$val"
    done < "$ENV_FILE"
fi

URL="${PAGES_DEPLOY_HOOK_URL:-}"
SECRET="${GITHUB_WEBHOOK_SECRET:-}"

if [[ -z "$SECRET" ]]; then
    printf '%bGITHUB_WEBHOOK_SECRET not set.%b Add it to %s or export it.\n' \
        "$C_RED" "$C_RESET" "$ENV_FILE" >&2
    exit 1
fi

printf '%btarget%b %s\n' "$C_DIM" "$C_RESET" "$URL"
printf '%bsecret%b %s%s…%s%s %b(%s)%b\n' \
    "$C_DIM" "$C_RESET" "$C_DIM" "${SECRET:0:8}" "${SECRET: -4}" "$C_RESET" \
    "$C_DIM" "$SECRET_SOURCE" "$C_RESET"
echo

PASS=0
FAIL=0

send() {
    local label="$1" expect_code="$2" event="$3" body="$4" override_sig="${5:-}"
    local sig
    if [[ -n "$override_sig" ]]; then
        sig="$override_sig"
    else
        sig="sha256=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')"
    fi
    local delivery="manual-$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')"

    printf '%b▸%b %s %b(expect %s)%b\n' "$C_CYAN" "$C_RESET" "$label" "$C_DIM" "$expect_code" "$C_RESET"

    local tmp="/tmp/webhook-body.$$"
    local code
    code=$(curl -sS -o "$tmp" -w '%{http_code}' -X POST "$URL" \
        -H "content-type: application/json" \
        -H "x-github-event: $event" \
        -H "x-github-delivery: $delivery" \
        -H "x-hub-signature-256: $sig" \
        --data "$body")
    local body_out
    body_out=$(cat "$tmp")
    rm -f "$tmp"

    local marker code_color
    if [[ "$code" == "$expect_code" ]]; then
        marker="${C_GREEN}✓${C_RESET}"
        code_color="$C_GREEN"
        PASS=$((PASS + 1))
    else
        marker="${C_RED}✗${C_RESET}"
        code_color="$C_RED"
        FAIL=$((FAIL + 1))
    fi
    printf '  %b HTTP %b%s%b  %b%s%b\n\n' "$marker" "$code_color" "$code" "$C_RESET" "$C_DIM" "$body_out" "$C_RESET"
}

printf '%b── safe tests ──%b\n\n' "$C_BOLD$C_BLUE" "$C_RESET"
send "ping"                    200 ping    '{"zen":"manual test"}'
send "bad signature"           401 ping    '{"zen":"bad sig"}' 'sha256=deadbeef'
send "push to develop"         200 push    '{"ref":"refs/heads/develop"}'
send "release draft"           200 release '{"action":"published","release":{"draft":true}}'
send "unhandled event"         200 issues  '{"action":"opened"}'

if [[ "$TRIGGER" -eq 1 ]]; then
    printf '%b── destructive tests (will trigger real Pages builds) ──%b\n\n' "$C_BOLD$C_YELLOW" "$C_RESET"
    send "push to master"          200 push    '{"ref":"refs/heads/master"}'
    send "release published"       200 release '{"action":"published","release":{"draft":false,"prerelease":false}}'
else
    printf '%bskipped destructive tests.%b Re-run with %b--trigger%b to fire push-to-master and release-published.\n\n' \
        "$C_YELLOW" "$C_RESET" "$C_BOLD" "$C_RESET"
fi

TOTAL=$((PASS + FAIL))
if [[ "$FAIL" -eq 0 ]]; then
    printf '%b✓ %d/%d passed%b\n' "$C_GREEN$C_BOLD" "$PASS" "$TOTAL" "$C_RESET"
    exit 0
else
    printf '%b✗ %d/%d failed%b\n' "$C_RED$C_BOLD" "$FAIL" "$TOTAL" "$C_RESET"
    exit 1
fi
