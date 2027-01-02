#!/data/data/com.termux/files/usr/bin/bash
# auto.sh - runs by itself every 30 minutes (set up once with auto-setup.sh).
# take new code BEFORE doing anything, then restart on it (bash reads a script while running it: a pull in the
# middle used to mix old and new lines, so a fix came only one run later)
# GitHub's history is made short once a week (old pages removed, .github/workflows/short-history.yml): then a
# pull cannot join the two histories, so the phone starts again from GitHub's copy (nothing of its own is lost:
# every run's files were already uploaded)
# battery (owner 2026-12-19: Termux 37% of the battery): a check first asks GitHub only for the newest commit id
# (one tiny request); the repository is pulled only when something new is there
# GITX_T = seconds for each try (a shell function cannot be started by `timeout`, so the time limit is inside:
# until 2026-12-30 `timeout 120 gitx ...` failed at once and the checks never pulled or re-sent anything)
gitx() {
  local T="${GITX_T:-180}"
  timeout "$T" git "$@" 2>/dev/null && return 0
  for IP in $(curl -s -m 10 -H 'accept: application/dns-json' 'https://1.1.1.1/dns-query?name=github.com&type=A' | grep -o '"data":"[0-9.]*"' | cut -d'"' -f4) 140.82.112.3 140.82.113.3 20.205.243.166; do
    timeout "$T" git -c http.curloptResolve=github.com:443:$IP "$@" && return 0
  done
  return 1
}
# a run that is still going uses ~/repo itself (its own pull/commit/push): a check then leaves git alone
RUNPID=$(cat "$HOME/.dhaka-auto.lockdir/pid" 2>/dev/null)
if [ -n "$RUNPID" ] && kill -0 "$RUNPID" 2>/dev/null; then AUTO_FRESH=1; fi
if [ -z "$AUTO_FRESH" ]; then
  # 2026-12-21: plain git could not reach GitHub on this ISP, so nothing was pulled for a day: use gitx (DNS fallback),
  # and when even the id cannot be read, pull anyway (the old way)
  REMOTE=$(cd "$HOME/repo" && GITX_T=60 gitx ls-remote origin refs/heads/main 2>/dev/null | cut -c1-40)
  if [ -z "$REMOTE" ] || [ "$REMOTE" != "$(cd "$HOME/repo" && git rev-parse HEAD 2>/dev/null)" ]; then
    # a pull that cannot merge (local changes, a conflict in a status file) used to leave the phone on old code for
    # days (2026-12-23/24): then GitHub's copy is taken; the phone's own files are made again by the next run
    # the phone's own files (data/, status/) are kept and put back on top, so an upload that failed is not lost
    (cd "$HOME/repo" && { GITX_T=120 gitx pull -q --no-rebase --no-edit || { git merge --abort; git rebase --abort; \
      GITX_T=120 gitx fetch -q origin main && { rm -rf "$HOME/.dhaka-keep"; mkdir -p "$HOME/.dhaka-keep"; \
        cp -r data status "$HOME/.dhaka-keep/" 2>/dev/null; git reset -q --hard FETCH_HEAD; \
        cp "$HOME/.dhaka-keep/data/crawl.json.gz" "$HOME/.dhaka-keep/data/networks.json" data/ 2>/dev/null; \
        mkdir -p data/delta; cp "$HOME/.dhaka-keep/data/delta/"*.json data/delta/ 2>/dev/null; \
        cp "$HOME/.dhaka-keep/status/last-run.txt" "$HOME/.dhaka-keep/status/run-"*.txt "$HOME/.dhaka-keep/status/site-samples"*.txt status/ 2>/dev/null; \
        git add data/crawl.json.gz data/networks.json data/delta status 2>/dev/null; git commit -q -m "phone crawl" 2>/dev/null; true; } \
      && echo "$(date '+%m-%d %H:%M') pull failed: took GitHub's copy, kept the phone's data" >> "$HOME/dhaka-auto.log"; }; }) >/dev/null 2>&1
  fi
  AUTO_FRESH=1 exec bash "$HOME/repo/addon/auto.sh" "$@"
fi
# It checks which internet provider (network) the phone is on. Once a day (owner 2027-01-02: Termux took 79% of
# the battery) it runs the 5-minute daily job: only the folders where new titles land and the running series, on the
# servers that answer here (list made by the cloud: data/daily-plan.json); the new part goes to GitHub as a small file.
# The full read of every server runs only when addon/rerun.txt changes. Nothing to type.

LOG="$HOME/dhaka-auto.log"
# "auto.sh now" = the owner tapped "Run now" (new-network notification or home-screen shortcut): the daily job runs on
# this network at once, even if one ran today and even under 40% battery (still never on mobile data)
NOWRUN=0; [ "$1" = now ] && NOWRUN=1
# git that still works when the network cannot look up the name github.com (DNS): GitHub's address is asked
# over HTTPS from 1.1.1.1 (no DNS needed) or a known GitHub address is used; the connection stays secure
# every check leaves its time here (to see whether Android still starts it):  cat ~/.dhaka-auto-check
echo "last check: $(date '+%Y-%m-%d %H:%M')" > "$HOME/.dhaka-auto-check"
STATE="$HOME/.dhaka-auto-net"
# only one update at a time (a folder as the lock; a lock older than 6 hours is stale)
LOCKD="$HOME/.dhaka-auto.lockdir"
if ! mkdir "$LOCKD" 2>/dev/null; then
  # the lock holds the run's process number: if that process is gone (phone restarted, Termux killed), the lock is
  # stale and is taken over at once; a lock older than 6 hours is taken over too
  OLDPID=$(cat "$LOCKD/pid" 2>/dev/null)
  if { [ -n "$OLDPID" ] && ! kill -0 "$OLDPID" 2>/dev/null; } || [ -n "$(find "$LOCKD" -maxdepth 0 -mmin +360 2>/dev/null)" ]; then
    rm -rf "$LOCKD" && mkdir "$LOCKD" 2>/dev/null && TAKEN=1 && echo "$(date '+%Y-%m-%d %H:%M') old lock (pid ${OLDPID:-?}) was left by a stopped run: taken over" >> "$LOG"
  fi
  [ "$TAKEN" = 1 ] || { echo "An update is already running. Progress: tail -f ~/dhaka-auto.log"; exit 0; }
fi
echo $$ > "$LOCKD/pid"
trap 'rm -rf "$LOCKD"; termux-wake-unlock 2>/dev/null' EXIT   # never leave the phone held awake

# network name (its ISP). ipinfo.io limits free use (429): then ask other free services, same "AS<number> Name" form
okNet() { [ -n "$1" ] && ! echo "$1" | grep -qiE '^[{<]|rate limit|error|too many|undefined'; }
NET=$(curl -s -m 15 https://ipinfo.io/org 2>/dev/null | tr -d '\r\n')
okNet "$NET" || NET=$(curl -s -m 15 https://ipapi.co/org/ 2>/dev/null | tr -d '\r\n')
okNet "$NET" || NET=$(curl -s -m 15 'http://ip-api.com/line/?fields=as' 2>/dev/null | tr -d '\r\n')
okNet "$NET" || NET=$(curl -s -m 15 https://api.ipapi.is/ 2>/dev/null | grep -o '"asn": *[0-9]*\|"org": *"[^"]*"' | head -2 | sed -E 's/.*: *"?([^"]*)"?/\1/' | tr '\n' ' ' | sed -E 's/^([0-9]+) (.*)$/AS\1 \2/;s/ $//')
okNet "$NET" || NET=$(curl -s -m 15 'https://ipwho.is/?fields=connection' 2>/dev/null | grep -o '"asn": *[0-9]*\|"org": *"[^"]*"' | head -2 | sed -E 's/.*: *"?([^"]*)"?/\1/' | tr '\n' ' ' | sed -E 's/^([0-9]+) (.*)$/AS\1 \2/;s/ $//')
okNet "$NET" || NET=''
echo "network: ${NET:-none}" >> "$HOME/.dhaka-auto-check"
# a short history of every check (time + network), newest last, 200 lines: shows gaps when Android stops the job
echo "$(date '+%m-%d %H:%M') ${NET:-no internet}" >> "$HOME/.dhaka-auto-history"
tail -n 200 "$HOME/.dhaka-auto-history" > "$HOME/.dhaka-auto-history.tmp" 2>/dev/null && mv "$HOME/.dhaka-auto-history.tmp" "$HOME/.dhaka-auto-history"
[ -z "$NET" ] && { echo "No internet right now; will try again later."; echo "$(date '+%m-%d %H:%M') no internet" > "$HOME/.dhaka-last-check"; exit 0; }
# the phone no longer keeps the 100,000+ page files: only the code folders are checked out (one time)
if [ ! -f "$HOME/.dhaka-light-repo" ]; then
  (cd "$HOME/repo" && git config remote.origin.promisor true && git config remote.origin.partialclonefilter blob:none \
    && git sparse-checkout set addon api providers data status research && touch "$HOME/.dhaka-light-repo") >/dev/null 2>&1
fi
# one-tap shortcut for the Termux:Widget home-screen widget (does nothing unless that app is installed)
# in ~/.shortcuts/tasks/ it runs in the background (no terminal window, so no "Display over other apps" needed;
# the first version in ~/.shortcuts/ asked for that permission on 2027-01-02)
rm -f "$HOME/.shortcuts/Dhaka-Movie-update"
if [ ! -f "$HOME/.shortcuts/tasks/Dhaka-Movie-update" ]; then
  mkdir -p "$HOME/.shortcuts/tasks" && printf '#!/data/data/com.termux/files/usr/bin/bash\nbash "$HOME/repo/addon/auto.sh" now\n' > "$HOME/.shortcuts/tasks/Dhaka-Movie-update" && chmod +x "$HOME/.shortcuts/tasks/Dhaka-Movie-update"
fi
# check every 30 minutes (battery, 2026-12-19; each network is read at most once in 48 h anyway)
if [ ! -f "$HOME/.dhaka-auto-30min" ]; then
  termux-job-scheduler --job-id 6222 --script "$HOME/repo/addon/auto.sh" --period-ms 1800000 --network any --persisted true >/dev/null 2>&1 && touch "$HOME/.dhaka-auto-30min"
fi
# mobile data (Grameenphone, Robi/Airtel, Banglalink, Teletalk): BDIX servers do not open there and it costs data
if echo "$NET" | grep -qiE "grameenphone|robi|axiata|airtel|banglalink|teletalk|orascom"; then
  echo "On mobile data ($NET): no update. It runs again on Wi-Fi."; echo "$(date '+%m-%d %H:%M') mobile data ($NET)" > "$HOME/.dhaka-last-check"; exit 0
fi
# an upload that failed at the end of a run (2026-12-25: City Digital run, code 3) is sent at the next check on Wi-Fi
# (after the lock and the mobile-data check: no second git in the same folder, no 40 MB over mobile data)
if [ -n "$(cd "$HOME/repo" && git rev-list origin/main..HEAD 2>/dev/null | head -1)" ]; then
  CRAWLWAIT=$(cd "$HOME/repo" && git diff --name-only origin/main..HEAD 2>/dev/null | grep -c 'crawl.json.gz')
  (cd "$HOME/repo" && GITX_T=300 gitx push -q) >/dev/null 2>&1 && { echo "$(date '+%m-%d %H:%M') sent a commit that had not reached GitHub" >> "$LOG"
    [ "${CRAWLWAIT:-0}" -gt 0 ] && termux-notification --id 6222 --title "Dhaka Movie updated" --content "The last run's titles reached GitHub now (its upload had failed)." >/dev/null 2>&1; }
fi
LAST_NET=$(sed -n 1p "$STATE" 2>/dev/null)
LAST_RUN=$(sed -n 2p "$STATE" 2>/dev/null)
NOW=$(date +%s)
[ -z "$LAST_RUN" ] && LAST_RUN=0

# new code from Claude arrives by itself and is used from the next run; it starts a run of its own only when
# addon/rerun.txt changes (a fix that should be used right away), so small changes do not cost an extra scan
CODE=$(cat "$HOME/repo/addon/rerun.txt" 2>/dev/null | head -c 40)
LAST_CODE=$(sed -n 3p "$STATE" 2>/dev/null)
# switching from the old way (code checksum) to rerun.txt does not count as a change
if [ ${#LAST_CODE} -eq 32 ]; then LAST_CODE="$CODE"; [ -f "$STATE" ] && sed -i "3s/.*/$CODE/" "$STATE"; fi

# a LOWER rerun number (Claude taking a forced run back) never starts a run (2026-12-19: going 23 -> 22 started one)
if [ -n "$CODE" ] && [ -n "$LAST_CODE" ] && [ "$CODE" -lt "$LAST_CODE" ] 2>/dev/null; then LAST_CODE="$CODE"; [ -f "$STATE" ] && sed -i "3s/.*/$CODE/" "$STATE"; fi

# battery (owner 2027-01-02: "once a day, 5 minutes"): one run a day on any network; new code with rerun.txt runs
# the full read at once
NETRUNS="$HOME/.dhaka-net-runs"
ANY_LAST=$(cut -f1 "$NETRUNS" 2>/dev/null | sort -n | tail -1)
[ -z "$ANY_LAST" ] && ANY_LAST=$LAST_RUN
FULL=0; [ "$CODE" != "$LAST_CODE" ] && FULL=1
if [ $FULL = 0 ] && [ $NOWRUN = 0 ] && [ -n "$ANY_LAST" ] && [ $((NOW - ANY_LAST)) -lt 86400 ]; then
  # a network never read (or not read for 7 days): ask once a day with a button instead of waiting for tomorrow
  NET_LAST=$(grep -F "	$NET" "$NETRUNS" 2>/dev/null | tail -1 | cut -f1)
  ASKF="$HOME/.dhaka-net-asked"; ASKED=$(grep -F "	$NET" "$ASKF" 2>/dev/null | tail -1 | cut -f1)
  if { [ -z "$NET_LAST" ] || [ $((NOW - NET_LAST)) -gt 604800 ]; } && { [ -z "$ASKED" ] || [ $((NOW - ASKED)) -gt 86400 ]; }; then
    termux-notification --id 6223 --title "নতুন নেটওয়ার্ক: $(echo "$NET" | sed 's/^AS[0-9]* //')" \
      --content "এখানকার সার্ভার থেকে নতুন মুভি/পর্ব আনতে চাপুন (৫ মিনিট)" \
      --button1 "এখন চালাও" --button1-action "termux-notification-remove 6223; bash $HOME/repo/addon/auto.sh now" >/dev/null 2>&1
    { grep -vF "	$NET" "$ASKF" 2>/dev/null; printf '%s\t%s\n' "$NOW" "$NET"; } | tail -n 50 > "$ASKF.tmp"; mv "$ASKF.tmp" "$ASKF"
    echo "$(date '+%m-%d %H:%M') new network $NET: asked with a button" >> "$LOG"
  fi
  # new site samples asked (addon/sample-sites.txt changed): a one-minute job instead of a whole run
  SS=$(md5sum "$HOME/repo/addon/sample-sites.txt" 2>/dev/null | cut -d' ' -f1)
  if [ -n "$SS" ] && [ "$SS" != "$(cat "$HOME/.dhaka-samples2" 2>/dev/null)" ]; then
    echo "$(date '+%m-%d %H:%M') samples only ($NET)" >> "$LOG"
    cp "$HOME/repo/addon/dhaka-addon.js" "$HOME/dhaka-addon.js"
    (cd "$HOME" && DHAKA_NET="$NET" nice -n 19 timeout 300 node dhaka-addon.js samples repo) >> "$LOG" 2>&1
    (cd "$HOME/repo" && git add status/site-samples2.txt && git commit -q -m "site samples" && gitx pull -q --no-rebase --no-edit && gitx push -q) >/dev/null 2>&1
  fi
  echo "Nothing to do: the daily job ran less than 24 hours ago."; echo "$(date '+%m-%d %H:%M') nothing to do (daily job ran <24 h ago; $NET)" > "$HOME/.dhaka-last-check"; exit 0
fi

# owner 2026-12-19: "the phone is very slow". Do not start while the phone is busy (load above 70% of its cores):
# try again at the next check (15 min); after 6 busy checks in a row it starts anyway, gently.
CORES=$(nproc 2>/dev/null || echo 4)
LOAD=$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo 0)
BUSYF="$HOME/.dhaka-busy"
if [ $NOWRUN = 0 ] && awk -v l="$LOAD" -v c="$CORES" 'BEGIN{exit !(l > c*0.7)}'; then
  B=$(( $(cat "$BUSYF" 2>/dev/null || echo 0) + 1 )); echo $B > "$BUSYF"
  [ $B -lt 6 ] && { echo "$(date '+%m-%d %H:%M') phone busy (load $LOAD, $CORES cores): run postponed" >> "$LOG"; exit 0; }
fi
rm -f "$BUSYF"

# owner 2027-01-02: Termux used 79% of the battery in 4 days. A run starts only with 40%+ battery or while charging.
BAT=$(timeout 15 termux-battery-status 2>/dev/null)
PCT=$(echo "$BAT" | grep -o '"percentage": *[0-9]*' | grep -o '[0-9]*$')
PLUG=$(echo "$BAT" | grep -o '"plugged": *"[A-Z_]*"' | grep -o '"[A-Z_]*"$' | tr -d '"')
if [ $NOWRUN = 0 ] && [ -n "$PCT" ] && [ "$PCT" -lt 40 ] && [ "${PLUG:-UNPLUGGED}" = "UNPLUGGED" ]; then
  echo "$(date '+%m-%d %H:%M') battery $PCT% and not charging: run postponed" > "$HOME/.dhaka-last-check"; exit 0
fi

termux-notification-remove 6223 >/dev/null 2>&1
[ $NOWRUN = 1 ] && termux-notification --id 6222 --title "Dhaka Movie: আপডেট চলছে" --content "৫ মিনিট লাগবে। শেষ হলে জানাবে।" >/dev/null 2>&1
RUN="$HOME/.dhaka-auto-run.txt"
START=$(date +%s)
{
  echo
  echo "===== $(date '+%Y-%m-%d %H:%M')  network: $NET  (before: ${LAST_NET:-none})  $([ $FULL = 1 ] && echo 'full read (rerun.txt changed)' || echo 'daily job, 5 minutes')"
  termux-wake-lock 2>/dev/null
  # right after a network change the internet (DNS) may need a minute: wait for GitHub up to 3 minutes
  for i in 1 2 3; do (cd "$HOME/repo" && gitx pull -q --no-rebase --no-edit) && break; echo "GitHub not reachable yet, waiting 30 s..."; sleep 30; done
  cp "$HOME/repo/addon/dhaka-addon.js" "$HOME/dhaka-addon.js"
  # phone part only (reading the servers), at low priority so the phone stays usable;
  # posters and pages are made on GitHub's servers afterwards
  # one-time full read of Jatrapala when addon/jatrapala-full.txt changes
  JPF=$(cat "$HOME/repo/addon/jatrapala-full.txt" 2>/dev/null); JP_FULL_RUN=0
  [ -n "$JPF" ] && [ "$JPF" != "$(cat "$HOME/.dhaka-jp-full" 2>/dev/null)" ] && JP_FULL_RUN=1
  # more room for Node: 170,000+ titles ran out of the default heap on the phone (2026-12-16)
  # Node's memory limit: 60% of the phone's RAM, between 1.5 and 3 GB (too high and Android itself may close Termux)
  RAM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null); RAM_MB=${RAM_MB:-4000}
  # 40% of RAM (was 60%), 1.5-2.5 GB: runs used at most ~1.2 GB, and a smaller limit leaves room for the phone's apps
  HEAP_MB=$((RAM_MB * 40 / 100)); [ $HEAP_MB -gt 2560 ] && HEAP_MB=2560; [ $HEAP_MB -lt 1536 ] && HEAP_MB=1536
  echo "Memory: phone RAM $RAM_MB MB, Node default limit $(node -e 'console.log(Math.round(require("v8").getHeapStatistics().heap_size_limit/1048576))') MB, now $HEAP_MB MB" | tee -a "$HOME/.dhaka-mem.txt"
  if [ $FULL = 0 ]; then
    cd "$HOME" && DHAKA_NET="$NET" DAILY_MIN=${DAILY_MIN:-5} PARALLEL=3 nice -n 19 $(command -v ionice >/dev/null 2>&1 && echo ionice -c 3) timeout 420 node dhaka-addon.js daily repo
  else
  cd "$HOME" && NODE_OPTIONS=--max-old-space-size=$HEAP_MB JP_FULL_RUN=$JP_FULL_RUN DHAKA_NET="$NET" PARALLEL=3 SCAN_PAR=32 RUN_MIN=${RUN_MIN:-20} FIRST_PER_RUN=${FIRST_PER_RUN:-2} FH_ASK=${FH_ASK:-150} SITE_NEW=${SITE_NEW:-600} nice -n 19 $(command -v ionice >/dev/null 2>&1 && echo ionice -c 3) node dhaka-addon.js crawl repo
  fi
  RC=$?
  termux-wake-unlock 2>/dev/null
  echo "===== finished (code $RC) $(date '+%H:%M')"
  [ $RC -eq 0 ] && [ "$JP_FULL_RUN" = 1 ] && echo "$JPF" > "$HOME/.dhaka-jp-full"
  # code 3 = everything was read, only the upload failed: it is sent at the next check, so the servers are not read again
  if [ $RC -eq 0 ] || [ $RC -eq 3 ]; then printf '%s\n%s\n%s\n' "$NET" "$NOW" "$CODE" > "$STATE"; { grep -vF "	$NET" "$NETRUNS" 2>/dev/null; printf '%s\t%s\n' "$NOW" "$NET"; } | tail -n 50 > "$NETRUNS.tmp"; mv "$NETRUNS.tmp" "$NETRUNS"; fi
} 2>&1 | tee "$RUN" >> "$LOG"      # the log fills while it works

# a phone notification with what happened
NEWT=$(grep -o 'New since last time: [0-9]*' "$RUN" | grep -o '[0-9]*$' | tail -1)
NEWE=$(grep -o '([0-9]* new episodes)' "$RUN" | grep -o '[0-9]*' | tail -1)
FOLD=$(grep -o 'Open folder listings with videos: [0-9]*' "$RUN" | grep -o '[0-9]*$' | tail -1)
EMBY=$(grep -o 'Emby / Jellyfin servers with a public user: [0-9]*' "$RUN" | grep -o '[0-9]*$' | tail -1)
SITE=$(grep -o 'Movie websites to read: [0-9]*' "$RUN" | grep -o '[0-9]*$' | tail -1)
SERV=$(( ${FOLD:-0} + ${EMBY:-0} + ${SITE:-0} ))
ISP=$(echo "$NET" | sed 's/^AS[0-9]* //')
if grep -q 'finished (code 0)' "$RUN"; then
  termux-notification --id 6222 --title "Dhaka Movie updated" \
    --content "Network: $ISP. New titles: ${NEWT:-0}.$([ $FULL = 0 ] && echo " New episodes: ${NEWE:-0}." || echo " BDIX servers read here: $SERV.")" >/dev/null 2>&1
else
  termux-notification --id 6222 --title "Dhaka Movie update stopped" \
    --content "Network: $ISP. It will try again in 15 minutes." >/dev/null 2>&1
fi

# a short report on GitHub (status/last-run.txt) so Claude can check real results without screenshots.
# Only counts, server names and problems; access codes (api_key=...) are removed.
mkdir -p "$HOME/repo/status"
{
  echo "Run: $(date '+%Y-%m-%d %H:%M')   Network: $ISP   Took: $(( ($(date +%s) - START) / 60 )) minutes (started $(date -d @$START '+%H:%M' 2>/dev/null))"
  grep -E "not reachable|Answering here|Open folder|Emby / Jellyfin|Movie websites|Found [0-9]+ more|File servers found|Reading |: [0-9]+ titles|pages, [0-9]+ video|Live TV:|Taltola FTP movies:|Titles in list|Looking again|Found [0-9]+ more\.|Links for the Nuvio|Finished|Memory|search asked|did not load|episodes found|no episode list|CircleFTP|left for next|new episodes|checked for new|File lists read|Packed|Uploaded|Daily|Series with new|Saved data/delta|finished \(code|Error|error|failed|ECONN|ETIMEDOUT" "$RUN" | grep -v "still working" | tail -n 150
} | sed -E 's/(api_key|token|Token)=[^ &"]+/\1=HIDDEN/g' > "$HOME/repo/status/last-run.txt"
cp "$HOME/repo/status/last-run.txt" "$HOME/repo/status/run-$(date '+%a').txt"
[ -f "$HOME/dhaka-api-samples.txt" ] && tail -n 300 "$HOME/dhaka-api-samples.txt" > "$HOME/repo/status/api-samples.txt"
# phone storage: every upload keeps the old 27 MB data file in the phone's git folder. Once a week the old copies
# are thrown away (they are on GitHub anyway), and the report says how much the phone uses.
GCMARK="$HOME/.dhaka-gc"
if [ ! -f "$GCMARK" ] || [ -n "$(find "$GCMARK" -mtime +6 2>/dev/null)" ]; then
  (cd "$HOME/repo" && git reflog expire --expire=now --all && nice -n 19 git -c pack.threads=1 -c pack.windowMemory=64m gc -q --prune=now) >/dev/null 2>&1 && touch "$GCMARK"
fi
echo "Phone storage: repo $(du -sh "$HOME/repo" 2>/dev/null | cut -f1), its git folder $(du -sh "$HOME/repo/.git" 2>/dev/null | cut -f1), all files $(du -sh "$HOME" 2>/dev/null | cut -f1), free $(df -h "$HOME" 2>/dev/null | awk 'NR==2{print $4}')" >> "$HOME/repo/status/last-run.txt"
echo "Phone script: history-safe" >> "$HOME/repo/status/last-run.txt"
(cd "$HOME/repo" && git add status data/networks.json && { [ -d data/delta ] && git add -A data/delta; true; } && git commit -q -m "auto run report"
 if ! { gitx pull -q --no-rebase --no-edit && gitx push -q; }; then
   # GitHub's history was made short meanwhile: start again from it and put this report on top
   if gitx fetch -q origin main && ! git merge-base HEAD FETCH_HEAD >/dev/null 2>&1; then
     rm -rf "$HOME/.dhaka-status-keep" "$HOME/.dhaka-delta-keep"; cp -r status "$HOME/.dhaka-status-keep" && { cp -r data/delta "$HOME/.dhaka-delta-keep" 2>/dev/null; true; } && git reset -q --hard FETCH_HEAD \
       && cp -r "$HOME/.dhaka-status-keep/." status/ && { [ -d "$HOME/.dhaka-delta-keep" ] && mkdir -p data/delta && cp "$HOME/.dhaka-delta-keep/"*.json data/delta/ 2>/dev/null; true; } \
       && git add status && { [ -d data/delta ] && git add -A data/delta; true; } && git commit -q -m "auto run report" && gitx push -q
   fi
 fi) >/dev/null 2>&1

# keep the log small
tail -n 3000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
