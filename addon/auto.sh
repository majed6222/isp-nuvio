#!/data/data/com.termux/files/usr/bin/bash
# auto.sh - runs by itself every 30 minutes (set up once with auto-setup.sh).
# It checks which internet provider (network) the phone is on. When the network changed,
# or 12 hours passed, it runs the full update: finds the BDIX servers that answer here,
# reads them, and uploads the result to GitHub. Nothing to type.

LOG="$HOME/dhaka-auto.log"
STATE="$HOME/.dhaka-auto-net"
exec 9>"$HOME/.dhaka-auto.lock"
flock -n 9 || exit 0                       # an update is already running

NET=$(curl -s -m 15 https://ipinfo.io/org 2>/dev/null | tr -d '\r\n')
[ -z "$NET" ] && exit 0                     # no internet right now: try again later
LAST_NET=$(sed -n 1p "$STATE" 2>/dev/null)
LAST_RUN=$(sed -n 2p "$STATE" 2>/dev/null)
NOW=$(date +%s)
[ -z "$LAST_RUN" ] && LAST_RUN=0

# new code from Claude on GitHub also starts an update (so fixes arrive without typing anything)
(cd "$HOME/repo" && git pull -q --no-rebase --no-edit) >/dev/null 2>&1
CODE=$(md5sum "$HOME/repo/addon/dhaka-addon.js" 2>/dev/null | cut -c1-32)
LAST_CODE=$(sed -n 3p "$STATE" 2>/dev/null)

if [ "$NET" = "$LAST_NET" ] && [ "$CODE" = "$LAST_CODE" ] && [ $((NOW - LAST_RUN)) -lt 43200 ]; then exit 0; fi

{
  echo
  echo "===== $(date '+%Y-%m-%d %H:%M')  network: $NET  (before: ${LAST_NET:-none})"
  termux-wake-lock 2>/dev/null
  cd "$HOME/repo" && git pull -q --no-rebase --no-edit
  cp "$HOME/repo/addon/dhaka-addon.js" "$HOME/dhaka-addon.js"
  cd "$HOME" && node dhaka-addon.js update repo/docs
  RC=$?
  termux-wake-unlock 2>/dev/null
  echo "===== finished (code $RC) $(date '+%H:%M')"
  if [ $RC -eq 0 ]; then printf '%s\n%s\n%s\n' "$NET" "$NOW" "$CODE" > "$STATE"; fi
} >> "$LOG" 2>&1

# keep the log small
tail -n 3000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
