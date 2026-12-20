#!/usr/bin/env bash
# TZ 0.1: tells the team in Telegram within 5 minutes when the API or the bot stops working.
# Run on the server every minute from cron:
#   * * * * * /opt/yangi-hayot/deploy/monitor.sh >> /var/log/yangihayot-monitor.log 2>&1
# Settings: deploy/monitor.env with ALERT_CHAT_ID=<chat id>; the bot token is read from deploy/bot.env.
# Sends one message when something breaks or changes, and one when it recovers.
# It runs on the same server, so a dead server is silent: add an outside uptime check of /health too.
set -uo pipefail
cd "$(dirname "$0")"

value() { sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -1 | tr -d "\"'\r"; }
token=$(value bot.env BOT_TOKEN)
chat=$(value monitor.env ALERT_CHAT_ID)
if [ -z "$token" ] || [ -z "$chat" ]; then
  echo 'monitor: BOT_TOKEN (bot.env) and ALERT_CHAT_ID (monitor.env) are required' >&2
  exit 1
fi

# The token goes to curl on stdin, so it never shows up in the process list.
telegram() {
  local method=$1
  shift
  printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$token" "$method" | curl -fsS -m 10 -K - "$@"
}

problems=''
add() { problems="${problems:+$problems; }$1"; }

curl -fsS -m 10 http://127.0.0.1:4380/health >/dev/null 2>&1 || add 'API /health javob bermayapti'

running=$(docker compose --profile bot ps --status running --services 2>/dev/null)
for service in postgres server bot web; do
  printf '%s\n' "$running" | grep -qx "$service" || add "$service konteyneri ishlamayapti"
done

# A running but stuck bot leaves updates waiting in Telegram.
pending=$(telegram getWebhookInfo 2>/dev/null | sed -n 's/.*"pending_update_count":\([0-9]*\).*/\1/p')
if [ -n "$pending" ] && [ "$pending" -gt 20 ]; then add "bot xabarlarni o'qimayapti (navbatda 20 tadan ko'p)"; fi

previous=$(cat .monitor-state 2>/dev/null || true)
[ "$problems" = "$previous" ] && exit 0

if [ -n "$problems" ]; then
  text="🔴 Yangi Hayot: $problems"
else
  text='🟢 Yangi Hayot: hammasi qayta ishlayapti'
fi
echo "$(date '+%F %T') $text"
# The state is saved only after the message is delivered, so a failed send is retried next minute.
telegram sendMessage --data-urlencode "chat_id=$chat" --data-urlencode "text=$text" >/dev/null &&
  printf '%s' "$problems" >.monitor-state
