# isp-nuvio — project notes for Claude

Owner: majed6222. Works only from an Android phone (Termux, GitHub web, Vercel web) and a TV running Nuvio.
Talk to the owner in Bengali (Bangla script), short and plain. One command per line, no curly quotes.
The owner does not want to type commands per network or be asked repeatedly: do the whole job in one go,
push to GitHub yourself, and keep anything they must do to a single short step.

## What is running today
- `addon/dhaka-addon.js` — the engine (Node, runs in Termux on the owner's phone, because BDIX servers only open
  from the ISP network). `node dhaka-addon.js update repo/docs` = scan servers → crawl → TMDB match → export → git push.
  Other modes: export, posters [missing], details, omdb, probe, relabel, stats, why <name>, fix "<name>" <tmdb> [tv].
- `addon/auto.sh` + `addon/auto-setup.sh` — Android job scheduler (termux-job-scheduler, job 6222) runs auto.sh every
  15 min (Android may delay it) even with Termux closed. It runs the crawl on a network not seen before, on a network
  last read 48+ h ago, or when addon/rerun.txt changes (see Battery below). Network name: ipinfo.io/org with fallbacks. Log: ~/dhaka-auto.log.
- Sources: Dhaka Movie (server1.dhakamovie.com, Apache listing), Taltola FTP (146.196.48.10 files, listed through its
  Emby 146.196.48.9 with the public no-password user "Taltola.Net" — owner agreed; playback uses plain file links, no
  token), and auto BDIX servers from `addon/bdix-list.txt` (1,161 addresses, "url  # name").
  Readers: Apache/nginx autoindex, h5ai (API), Emby/Jellyfin with a public no-password user, own-made movie websites
  (generic spider: collects video links from pages), portal pages (follows server links), file servers behind sites.
- Matching: TMDB search → Cinemeta + IMDb suggestion → TMDB /find (deepMatch); titles still without a poster are
  retried weekly (300 per run). Trailers asked in en/hi/bn/ta/te/ml/kn/ko/ja.
- Live TV ("Dhaka Live TV" row, type tv, ids dmtv.*): 172.17.50.112 api/channels + live/m3u servers found by the scan;
  last channels kept in ~/dhaka-live.json.
- Data published on GitHub Pages `https://majed6222.github.io/isp-nuvio/` (folder `docs/`):
  `manifest.json`, `catalog/…`, `meta/…`, `stream/…` (Stremio addon format, ids `dm.<base64url(url)>` or `dm.h<sha256>`
  for long addresses), `search-index.json` (rows: id,type,name,year,posterTail,cat,rating,genres,tid,added,alt,
  collection,runtime,complete,people,imdb), `links/movie/<tmdb>.json` {streams} and `links/tv/<tmdb>.json`
  {episodes:{"s:e":[streams]}} = every link of every server for a TMDB title.
- `api/addon.js` on Vercel (`https://isp-nuvio-vercel.vercel.app/dm/manifest.json`) — the addon the owner installs:
  proxies Pages, adds search (fuzzy, Bengali), Trending/Top/Random/All rows, subtitles (OpenSubtitles), RPDB, dedupe of
  identical links. Cards of TMDB-matched titles carry the IMDb id (tt…) so Nuvio opens its rich page and asks the
  network-aware plugin for links (Vercel env CARD_IDS=dm turns this off). Env ADDON_STREAMS=plugin would hide addon
  links for plugin-covered titles.
- Known BDIX site types read like Janala: flixhub (/watch/movie/…), cms (view.php?id / load_more_movies.php),
  softin (dashboard.php?session= given to the ISP's customers); titles remembered, ≤1500 new per site per run.
- /api/v2 sites (CircleFTP/CyberFTP/DhakaFlix style) read through their JSON list; answers sampled to
  ~/dhaka-api-samples.txt → status/api-samples.txt (check these to finish that reader). SITE_TAGS cleans names.
- Live TV rows are OFF (owner does live TV in his isp-tv-android app): engine LIVE=1, Vercel LIVE_ROWS=1 to turn on.
  OTT/web-series words (Hoichoi, Addatimes, PaanchPhoron, S01, "Bengali Series"…) are cleaned from names (dropOttTags).
- auto.sh skips mobile data (Grameenphone/Robi/Airtel/Banglalink/Teletalk); owner turns Wi-Fi off at night.
- Website spider also reads JSON data answers / Next.js __NEXT_DATA__ and the api/.json/.php addresses found in the
  site's scripts (sites that draw pages with JavaScript).
- Every auto run pushes `status/last-run.txt` (+ `status/run-<Day>.txt`): counts, server names, problems — read it
  to check real results before asking the owner for screenshots.
- `providers/isp-server.js` + `manifest.json` — Nuvio local scraper "ISP Local Server" (runs on the device): reads
  links/<tmdb>.json, checks which servers and files answer on the current network, shows only those; also searches
  live (by TMDB id) the Emby/Jellyfin servers in docs/servers.json that answer here (token made on the device).
- update runs in two steps: 1) crawl + links → push ("update links"), 2) posters/details → push ("update posters").
  Scan: 96 at a time, 3.5 s timeout. Website reader: ≤600 pages / 8 min per site, stops after 120 pages without videos. TMDB key
  18c5a939865f2d093d1bcda9b234b58b must always stay in it.

## Phone + cloud split (since 2026-12-05: the full update made the phone hang)
- Phone (auto.sh): `PARALLEL=6 nice -n 19 node dhaka-addon.js crawl repo` = scan + crawl + file/episode lists
  (≤250 per run) → `data/crawl.json.gz` (index without TMDB details, audio, bdix, fixes) → push. Phone repo is
  sparse (no docs/) + partial clone.
- Cloud: `.github/workflows/build.yml` on that push: `CLOUD=1 node addon/dhaka-addon.js cloud data/crawl.json.gz docs`
  = posters, details (TMDB fields cached in actions/cache `cloud-cache/`), linkMirrors, export → commit docs.
  CLOUD=1 never touches BDIX servers; titles without file/episode lists keep their existing pages (listedAll).
  Log: status/cloud-run.txt. `update` (all on the phone) still works by hand.
- Phone load kept low: light scan on a network seen before (DHAKA_NET → ~/dhaka-net-<md5>.json: only addresses
  that answered there + 1/6 of the rest in turn; full scan every 7 days or FULL_SCAN=1); same-network rerun every
  48 h (was 24 h); code pushes do not start a run unless addon/rerun.txt changes. Series without TMDB poster use a picture from
  their own server folder (folderPoster).

- Since 2026-12-08 (addon 3.9.0): the Vercel addon answers stream requests for dm.* AND tt* ids itself (resource
  idPrefixes), so its links sit above plugins in Nuvio. It takes every server's links (links/<tmdb>.json, else the
  card's stream page) and keeps only hosts that answered on the VIEWER's network: viewer IP → ipinfo ASN → entry in
  data/networks.json (written by the phone's crawl: DHAKA_NET → hosts that answered there, saved as sha256[0:16]
  fingerprints with "hashed":true). Nothing answering → other links marked ⚠. Unknown network → all links, each
  marked "not checked here". Responses are no-store. ADDON_STREAMS=plain = old behaviour. The plugin (now 1.6.2) adds live BDIX search and device-side checks.

- Safety (2026-12-09): `node tests/run.js` = fake-server tests (crawl → cloud → pages, networks.json fingerprints,
  come2speed block, addon network filter, plugin); the workflow runs them first and checks the new pages (valid JSON,
  ≥1000 titles, unique ids) before committing; the cloud stops (exit 4) when the phone sends <60% of last titles
  (FORCE=1 overrides). A title missing on a server that was read is kept until missing 3 runs in a row (e.missing).
  auto.sh lock holds the pid (stale lock of a dead run is taken over). Plugin 1.5.2 checks files 16 at a time, up to 48.
  EXTRA_POSTERS=0 skips Wikidata/TVmaze/AniList/Wikipedia (tests).

- Local DNS (2026-12-10): Termux resolves with 8.8.8.8, Android apps with the router/ISP DNS. installLocalDns() (crawl
  mode) swaps Node's fetch dispatcher for one whose lookup falls back to the router DNS (ip route / getprop / common
  router IPs) on ENOTFOUND — jatrapala.com (OXOO script: /watch/<slug>.html, rest-api/v130) needed this.
  status/site-samples.txt = samples of jatrapala pages for writing its reader.

## Rules
- Use only servers the owner gave or public BDIX lists; never bypass logins; public no-password users are ok;
  come2speed.com is blocked in code (DENY_HOSTS in dhaka-addon.js: every request, redirect and saved title).
  never commit passwords. come2speed.com exposes private files — never read it.
- Test with mock servers (Node http) before pushing; the real servers cannot be reached from the cloud.
- Commit with the attribution lines from the session; push with `git -c push.negotiate=true push`.

## Next big project
See `APP-BLUEPRINT.md`: the owner's own movie app (Nuvio + Stremio + Cloudstream + Netflix + Janala in one),
and `research/README.md` (Janala + AsiaFun findings).

- Plugin 1.6.0 (2026-12-10): live search from the device on public BDIX sites (ideas from StreamBDIX, GPL — own code,
  nothing copied): CircleFTP /api/posts, DFLIX /search, DhakaFlix h5ai search (172.16.50.14 movies, .12 series),
  ICC FTP index.php psearch (movies), FTPBD + RoarZone Emby guest users. Only sites that answer are asked;
  CONFIG.liveSites=false turns it off. Vercel addon cannot do this (cloud cannot reach BDIX) — the plugin must stay on.
- OXOO reader (2026-12-11, siteKind 'oxoo'): jatrapala.com web pages (REST api answers 403 without the app's key —
  not used). Lists /movies.html + /tv-series.html and their page links, opens /watch/<slug>.html, takes the player's
  video links; episodes from links on the watch page. Paid items show no video and are skipped. jatrapala is read
  first every run (FIRST_SITES; added even when the scan missed it: FIRST_SITE_URLS; its time is not counted in
  SITES_MIN). Lists come from sitemap.xml + POST filter_movies/<page>, filter_tvseries/<page> (sample in api-samples);
  player = OvooVideojs.mount({"source":"…/playlist.m3u8"}) on jatrapala.com:8083 (hlsName = folder name). 10 min per run,
  half for listing. status/site-samples.txt v2 = the useful lines of its list/watch/episode pages.
- Cloud (2026-12-11): a card whose main entry's files were not sent this run but got a NEW mirror (mirrors changed)
  now merges the mirror's links into its existing stream pages (was skipped: Jatrapala links missing on Dhaka Movie
  cards). TMDB no-answer → title asked again next run (not marked tried).
- Battery (2026-12-11, owner saw Termux 12% for one 37-min run; owner does NOT want a charging-only rule: he often
  charges with Wi-Fi off and moves between networks): each network is read at most once per 48 h (~/.dhaka-net-runs,
  "epoch<TAB>network"); a new network runs right away; rerun.txt still forces a run. SITES_MIN 4, LIST_MAX 250,
  Jatrapala 6 min and, after one full pass of its lists, only the newest 5 pages per run (full pass weekly).
- One-time full Jatrapala read: change addon/jatrapala-full.txt (auto.sh compares with ~/.dhaka-jp-full) → JP_FULL_RUN=1:
  all list pages (4 at a time, 15 min), up to 10,000 new titles, 8 readers, 40 min. Done once on 2026-12-11.
- addon/fixes.json (2026-12-12): owner-found wrong matches, merged into loadFixes on phone and cloud; key = title,
  "title*", or folder / Emby item number (e.g. Ctgstream 619783 "Animales" = Animals 2026, tmdb 1236045). The cloud
  re-matches any title whose fix differs from its tid.
- Vercel (2026-12-12, free 10 GB deployment storage full): .vercelignore uploads only api/ + vercel.json, and
  vercel.json ignoreCommand skips every deploy (Vercel's build has no .git, so git diff cannot tell) unless the
  commit message contains "[deploy]" — PUT "[deploy]" IN THE MESSAGE OF EVERY COMMIT THAT CHANGES api/ or vercel.json.
- GitHub token (fine-grained "isp nuvio", used by the phone's git push) expires: owner regenerates it, then runs addon/set-token.sh (via raw URL with curl) which writes it to the remote URL or ~/.git-credentials.
- 2026-12-16: ipinfo.io answered 429 (rate limit) and the JSON error became the network name → auto.sh now checks the
  answer (okNet) and falls back to ipapi.co, ip-api.com, ipapi.is. The phone crawl ran out of Node's default heap
  (171k titles) → NODE_OPTIONS=--max-old-space-size=3072 in auto.sh.
- 2026-12-18 review (another AI): discovered addresses from pages now skip 192.168/127/169.254/0.x, bare local names
  and DENY_HOSTS (no home devices); Wikipedia log lines are candidates only (acceptance = same page title + film/series).
  Open points: Emby links carry the public guest user's api_key (needed because Nuvio plays the URL directly; the cloud
  cannot make a token); OMDb key now only in the OMDB_KEY secret.
- Short history (2026-12-18): repo was 1.2 GB (every cloud build adds docs/ to history). .github/workflows/short-history.yml
  (Mondays 03:41 Dhaka, same concurrency group as build) replaces main with ONE commit of today's tree ([skip ci],
  force-with-lease), only when status/last-run.txt has "Phone script: history-safe" (auto.sh adds it; dispatch force=1
  overrides). Phone recovers by itself: auto.sh top + report push and the crawl's push fetch, see no merge-base, reset
  --hard to GitHub and re-add their own files. A Claude session clone must do the same (git fetch; git reset --hard
  origin/main) after a squash. Reports now include the Memory lines. OMDb: owner added secret OMDB_KEY (2026-12-18);
  addon/omdb-key.txt deleted (the next squash removes it from history). cloud-run.txt says 'OMDb key: from the GitHub secret.'
- Clips (2026-12-18, plugin 1.6.3): "sample/trailer/teaser" files and files under 15 MB (3 MB for an episode) are
  dropped from a title's links when a real file is left — engine streams(), Vercel dedupeStreams(list, type), plugin
  dropClips(). HLS links (Jatrapala .m3u8) say "Stream" where the quality is unknown.
- Rows (2026-12-18, addon 3.10.0): Dhaka Quick Watch (films 60-100 min, 6.5+, newest first), Dhaka Hidden Gems (films
  7.0-8.3, not TMDB-trending, 3+ years old) and Dhaka Binge-worthy (series 7.8+, finished first); gems/binge order
  changes once a day (seeded by the day).
- Episode files (2026-12-18): servers that list a show's episodes one by one (CTG Fun "Hi.Bye.Mama.E01.mkv", 103.96.104.6
  "Show_episode10_x.ts") made one hidden "movie" per file. Cloud now runs foldEpisodeFiles() on the phone's items:
  3+ files with an episode mark and the same show name in one folder (season folders like S01 / "Episode-1-to-45" count
  as the show folder) become ONE series entry (url = show folder, eps listed, year only from "(2015)" in the folder);
  the single files are dropped. Real data: 14 series from 311 files (Sumit Sambhal Lega 108 eps, Reply 1988, ...).
- Flixhub series (2026-12-19): all 86 Flixhub series had ONE episode (series page shows one /stream/episode/episode-1-<id>)
  and the series list stopped at 86; Prison Break missing (owner sees it in another plugin). Now: series with <=1 episode
  are re-opened; episode/season links on the page are followed; numbered files episode-N-<id> are tried upward (HEAD,
  stop after 2 misses); "Watch Now" button text -> name from the slug. status/site-samples.txt v4 = Flixhub list,
  page 2, a series page + "around the episodes" part, search pages: read it to finish the reader (paging, seasons,
  search for the plugin). Mock 127.0.0.3 now in tests/bdix-list.txt (test "Flixhub series").
  Eclipse plugin (codefloe.com/eclipsia, AGPL) = mostly foreign piracy providers: not used.
- Remembered folders (2026-12-19): crawlGeneric reused any folder known as a title without opening it, so section
  folders kept by an old rule stayed stuck (ftp.ctgfun.com/English/ = one "series" matched to The English 2022; its
  films never read). Now a known folder whose name matches CONTAINER_NAME is opened again.
- addon/site-extra.txt (2026-12-19): Flixhub addresses the owner sends (watch/stream, movie/series) are always added
  to the Flixhub list and read (Prison Break, Avengers Doomsday). Add new ones there when the owner sends links.
- Flixhub everything (2026-12-19, owner asked): Flixhub is a FIRST_SITE (read every run from https://flixhub.net/, key
  keyOf('https://flixhub.net/') = its existing titles' key; the www copy is dropped and its key counted as read, so its
  duplicate titles end after 3 runs). 10 min per run; TV series listed before movies. One-time full read: change
  addon/flixhub-full.txt (vs ~/.dhaka-fh-full) -> 40 min, up to 30000 titles. Set 2026-12-19.
  D-Net page https://dtv.dnet.com.bd/movie-ftp/ (17 servers, owner gave): 14 already known; added the page as portal +
  nurflix.live + ftpserverbd.com.
- Flixhub pages (samples v4, 2026-12-19): series page has the whole episode list: blocks data-season-number="N" +
  <a href=".../watch/episode/<slug>"> + alt="Episode K"; file = /stream/episode/<slug> (read now, no page per episode).
  /tv-shows is rails (page=N gives the same page) so series are also found through links on series pages.
  /search?q= is 404. Samples v5 = sitemap/robots/category pages + script api addresses, to list every series.
- Phone storage (2026-12-19): auto.sh once a week runs git reflog expire + gc --prune=now in ~/repo (old crawl.json.gz
  copies), and the report has a "Phone storage:" line (repo, .git, home, free). Owner asked about Telegram as storage:
  not used (not a file store for this; nothing large is kept on the phone except git history).
- Episode lists (2026-12-19): movie.ctgfun.com had 2,109 series folders with only 8 episode lists read (LIST_MAX 250 shared
  with movie subtitle checks). Now series never listed go first, the list phase stops at 15 min, and a one-time catch-up
  (addon/lists-full.txt vs ~/.dhaka-lists-full) reads up to 4000 lists in 20 min with 6 readers. Set 2026-12-19.
  dl/data/media.ctgfun.com: no titles yet (not answering or no listing).
- addon/sample-sites.txt (2026-12-19): sites the owner sends that read badly; when the file changes the phone saves each
  page + 4 inner pages (slimmed) to status/site-samples2.txt. First: fmftp.net (1 page, 0 videos), 103.225.94.27/mediaserver
  (230 pages, 3 videos), cineplexbd.net (cms detected, 0 titles). Write their readers from those samples.
- Samples2 v1 findings (2026-12-19): fmftp.net = React app (<div id="root">), /data/ and /data/disk-1/ answer 403 (no
  listing; files open directly) -> need its JS bundle api. 103.225.94.27/mediaserver = WordPress "StreamTube" theme,
  post type video, REST /index.php/wp-json/wp/v2/video/<id> (no file url in it), embed page .../video/<code>/embed/.
  cineplexbd.net = category.php?category=X lists, watch.php?id=N uses Fluid Player. v2 samples keep the parts around
  players / video files / api calls and the site's own scripts.
- cineplexbd video server (owner, 2026-12-19): player plays nginx-vod HLS
  http://vod.cineplexbd.net:8081/movies/English%20Movies/2026/<Title (2026) 1080P>/<file>.mp4/index.m3u8 (folder tree
  like an FTP: movies/<section>/<year>/<title folder>/<file>.mp4). If /movies/ lists folders, read it like a file server
  and play file + "/index.m3u8"; otherwise build from cineplexbd watch pages. Samples of the vod root are queued.
- 103.225.94.27 media server files (owner, 2026-12-19): http://103.225.94.27/Infobase/hdd-5/Bangla.5/<file>.mp4 — the
  StreamTube WordPress site plays plain files from /Infobase/hdd-N/. /Infobase/ + /Infobase/hdd-5/ added as file-server
  roots and sampled; if they list, the generic folder reader takes them like any FTP.
- fmftp.net routes (owner, 2026-12-19): /movies?category=2 (list), /watch?type=MOVIE&id=23137 (title), file
  /data/disk-1/movies/hollywood/<year>/<Title (Year)>/<file>.mp4?type=movies&id=23137. Its api address is in the React
  bundle (/assets/index-*.js): samples v2 keep the api parts; a few guessed /api/... addresses are sampled too.
- fmftp reader (2026-12-19, crawlFmApi): React site; GET /api/movies?page=N&limit=100 = {total:23106,pages,data:[{id,
  title,year,tmdb_id,imdb_id,url:"/data/disk-1/movies/...",Library:{name,type}}]} (ALL libraries, category ignored);
  file link = origin + encoded url; tmdbHint from tmdb_id. FIRST_SITE (with Jatrapala, Flixhub), 12 min. Series list
  endpoint unknown: samples v3 try /api/series, /api/tvseries, /api/shows, /api/libraries. Infobase hdd-5 lists
  (633 titles read 2026-12-19). vod.cineplexbd.net:8081/movies/ = 404/403 (no listing) -> build from cineplexbd watch
  pages (sample v3 keeps the player part of watch.php).
- Phone slow (owner, 2026-12-19 evening, after 5 forced runs in one day): runs lighter — PARALLEL 3 (was 6),
  SCAN_PAR 32 (was 64), heap 40% of RAM max 2.5 GB (was 60%/3 GB), ionice -c3 when present, gc single-thread; a run
  does not start while /proc/loadavg > 70% of cores (postponed up to 6 checks). Changing addon/sample-sites.txt now
  starts a one-minute "samples" job (node dhaka-addon.js samples repo), not a full run. DO NOT bump rerun.txt for
  samples or small things; at most one forced run a day, and tell the owner first.
- Battery (owner 2026-12-19: Termux 37% since a full charge): checks every 30 min (job re-registered via
  ~/.dhaka-auto-30min); each check asks only `git ls-remote` for main's id and pulls only when it changed (was a full
  pull every check); the EXIT trap always runs termux-wake-unlock.
- cineplexbd reader (2026-12-20): cms kind now also takes watch.php?id / twatch.php?id links; the watch page has
  <source src="/hls/tr4/<folder>/<name>.mp4/master.m3u8"> (HLS on cineplexbd.net) -> file name = the .mp4 part.
  List pages: category.php?category=X (+ tcategory.php for TV) with &page=N. Mock 127.0.0.9.
  auto.sh: a lower rerun.txt number no longer starts a run (taking back 23 -> 22 started one on 2026-12-19).
- fmftp series (2026-12-21): GET /api/tv-shows?page=N&limit=M = {total:1370,...,data:[{id,title,year,tmdb_id,
  Library:{name:"English tv series",type:"TV_SHOW"},url:"/data/disk-1/tvseries/English/<Show>"}]}. Episodes from
  /api/tv-shows/<id> (shape not seen yet; reader walks the JSON for objects with a video url + season/episode fields or
  SxxEyy in the file name). ≤300 shows opened per run; shows already known with episodes kept. Sample v8 = /api/tv-shows/9422.
  The update check in auto.sh now uses gitx (DNS fallback); if the id cannot be read it pulls anyway.
- 2026-12-21: /api/tv-shows/<id> has NO episodes (show details only). The reader now tries several episode addresses
  on the first show (/api/tv-shows/{id}/episodes, /seasons, /api/episodes?tv_show_id=…) and keeps the one that works;
  samples v9 check them too. cineplexbd.net is now a FIRST_SITE (was not reached on First n Fast). auto.sh writes why
  a check did not run to ~/.dhaka-last-check.
- 2026-12-23: cineplexbd cards are long (poster + IMDb badge before </a>), pageLinks' 600-char window missed them -> cms
  grab reads watch.php links with its own 4000-char window (key drops &h=). Khulna Plex (khulnaplex.net) = cms too:
  cards are <div onclick="openMovie(N)"> / openSeries(N) -> watch.php?id=N&type=movie | &type=series&season=1&episode=1;
  lists movies.php?category=… and series.php (mock 127.0.0.11). fmftp: JSON read whole (peekUrl cuts at 300 kB), a
  failed list is logged and keeps last titles; /api/tv-shows/<id>/episodes answers 500 "Unknown column 'NaN'" without a
  season -> tries ?season=N (and other season forms) first, seasons 1..40. Samples mode now uses the router-DNS fallback.
- Flixhub search (2026-12-24): GET /search/suggestions?q=<name> = {results:[{tmdb_id,title,year,content_type:"tv"|"movie",
  is_available,watch_url}]} (found in its frontend.js, samples v12). Its lists showed only 106 series (Narcos missing; owner
  saw it in Eclipsia). The Flixhub reader now asks the names of titles known from other servers (byId entries with tid),
  series first, FH_ASK=400 per run (3000 on a full read), 3 at a time, ≤3 min; asked keys in ~/.dhaka-fh-asked.json
  (again after 30 days); available hits become items with tmdbHint. auto.sh: a pull that cannot merge now fetches and
  resets to GitHub (the phone sat on old code 2026-12-23/24). Idea for later: the plugin can ask the same search live.
- CircleFTP api (2026-12-24, idea from the Marza Stream app the owner sent; its other sources are foreign piracy sites,
  not used): crawlCircleApi reads http://new.circleftp.net:5000/api/posts?limit=50&page=N (all titles) and
  /api/posts/<id> (content = file link, or seasons [{seasonName, episodes:[{title,link}]}]) once per run when any
  circleftp site answers; ≤1500 new details per run, known ones kept. CIRCLE_API env (test mock 127.0.0.12).
- 2026-12-24 evening run (Antaranga): cineplexbd listed 32,163 titles but read only 16 (lists used the time, and each
  film page also opened 4 OTHER films' watch pages linked on it — their videos were added too). Fixed: cms pages open
  only player/episode links of the same id (none for a film whose page already has its video); a "film" whose video is
  named SxEy becomes a series (episode links, files named by the .mp4 part); cms lists get 35% of the site time, read
  pages 1-3 then continue from the page the last run reached (~/.dhaka-cms-pages.json). circleftp/khulnaplex are now
  FIRST_SITES (Circle and Khulna Plex were not reached). auto.sh report also keeps the search/CircleFTP/episode lines.
- Free APIs (2026-12-25, owner asked; list in research/free-apis.md): Jikan (api.jikan.moe/v4, no key) added after
  AniList in the cloud's extra posters (anime still without a poster, 150 per run, monthly retry, e.jikTried);
  ipwho.is (no key) is the last network-name fallback in auto.sh and the Vercel viewerNet (when ipinfo gives no AS).
  Trakt: Nuvio has its own Trakt sign-in (watched list / up next) — nothing to build in the addon.
- 2026-12-25 City Digital (Chittagong Telecom) run 18:47-21:14 ended with code 3 (upload failed; report not pushed
  either). auto.sh now: a check whose repo is ahead of origin pushes the waiting commit ("sent an upload that had
  failed" in the log); code 3 counts as "network read" (no second 2-hour crawl); the pull-failure reset keeps the
  phone's data/crawl.json.gz, networks.json and status files and commits them back on top.
- Top 10 rows (2026-12-27, addon 3.11.0, owner sent a "Top 10 Movies This Week" screenshot with big 1-2-3 numbers):
  "Dhaka Top 10 Movies/Series This Week" are the first rows = TMDB weekly trending order, only titles on our servers,
  "1. Name" in the card name. The big outlined numbers are drawn by the app (not found in NuvioTV's source); an addon
  can only send the list and posters. Possible later: posters with the number drawn in (image endpoint).
- Actions storage (2026-12-30, GitHub mail: 0.45 of the free 0.5 GB): the branch-built Pages site made a 218 MB
  "github-pages" artifact on every push to main (phone reports, code commits). build.yml now packs docs/ itself
  (upload-pages-artifact, retention 1 day) and deploys (deploy job, github-pages environment) — only when
  Settings > Pages > Source = "GitHub Actions" (checked with gh api .../pages build_type; before that it uploads nothing).
  Then Pages is rebuilt only by cloud builds. Owner asked to switch the source and to set a $0 Actions budget.
- 2026-12-30: phone uploads ended with code 3 on 12-25 and 12-27 ("Upload failed" after 8 tries; data reached GitHub
  later). The crawl push now: from the 2nd try, when push fails and fetch works, aborts a half-done merge and starts
  from GitHub's copy with this run's files on top (as after a squash); the last git error is printed in the report
  line "Upload failed. ... Upload error: <git cmd>: <message>".
- Review 2026-12-30 (two Claude reviewer agents + Context7) — fixed: `timeout N gitx` never ran (timeout cannot start a
  shell function) → gitx has its own limit (GITX_T); checks leave git alone while a run's pid is alive; the failed-upload
  resend runs after the lock and the mobile-data check (notification only when crawl.json.gz was waiting); recovery copy
  also keeps site-samples files. Titles of readers that do not list a whole site every run (Flixhub incl. search hits,
  cms, fmftp, CircleFTP) are no longer removed by the missing-3-runs rule (KEEP_SRC); CircleFTP's own source key counts as
  read (EXTRA_DONE, so networks.json gets its hosts). Khulna Plex card regex took digits 0/3/9 off ids and lost the last
  card; CircleFTP episode numbers came from words like "Game 2021"; Jikan pause 1.1 s (60/min) and jikTried kept in the
  cloud cache, set only after an answer; cms lists take turns being first and a failed page keeps the saved place.
  build.yml packs/deploys Pages only after a real commit; pages/id-token permissions only on the jobs that need them.
  Open: ongoing CircleFTP/fmftp series never re-asked for new episodes; fmftp episode address found on the first show only.
- New episodes (2026-12-30): CircleFTP series known with episodes are asked again when epAt is 7+ days old or the list's
  updatedAt is newer (≤200 per run, first in the queue; a failed answer keeps the old episodes); fmftp shows likewise by
  listedAt (≤100 per run); fmftp looks for its episode address on up to 5 shows. Report: "N series checked again, M new
  episodes" / "X: N new episodes". Test "CircleFTP: a known running series...".
- 2027-01-01: the phone's own title list (addon/dhaka-index.json) was found empty (loadIndex swallowed the error), so a run
  sent 143,419 of 277,553 titles; the cloud stopped at its 60% check (pages kept). Fixed: save() writes .tmp then renames
  and keeps .bak; loadIndex falls back to .bak and logs why; crawl mode takes back from repo data/crawl.json.gz every
  title the phone's list lacks. This session merged the last full pack (277,553) with the new one (new wins): 278,961.
- Battery (2027-01-02, owner: Termux 79% of the battery in 4 days, phone crashing; runs had grown to 87-96 min; TV not
  possible: 2 GB RAM). Phone runs are now light: RUN_MIN=20 (engine RUN_END: every reader and the site loop stop there,
  lists at most 5 min after), FIRST_PER_RUN=2 (favourite sites take turns, dhaka-first-turn.txt), FH_ASK=150,
  SITE_NEW=600; auto.sh starts a run only with 40%+ battery or while charging (termux-battery-status). Idea taken from the
  other BDIX Nuvio providers (StreamBDIX, Eclipsia BDIX): search live from the device instead of reading whole sites —
  plugin 1.6.4 adds Flixhub search (/search/suggestions, match tmdb_id) to the live sites.
- Daily job (2027-01-02, owner: "once a day, 5 minutes"; two outside developers' advice): auto.sh runs once per 24 h on
  any network (Wi-Fi, 40%+ battery or charging) `node dhaka-addon.js daily repo` (DAILY_MIN 5, timeout 420): reads
  data/daily-plan.json (written by the cloud after each build: ≤1500 folders where new titles land = parents with 2+
  titles from the last 3 years, each with md5[0:8] of every known name; ≤3000 running series = TMDB status returning /
  in production, or year ≥ this year-2 without details) only on hosts that answered on this network (~/dhaka-net-<md5>.json
  or ~/.dhaka-daily-hosts-<md5>.json), in turn (~/.dhaka-daily-turn.json); new names → items, longer episode lists →
  shows, written to data/delta/<time>-<net>.json; auto.sh sends it with the report (one push). The phone never loads the
  278k list for this. Cloud (build.yml, also on data/delta/**) merges deltas into data/crawl.json.gz first (mergeDeltas),
  deletes them, commits pack + plan. No plan yet → exit 5 (tried again next check). Full `crawl` runs only when
  addon/rerun.txt changes (FULL=1). Websites (Flixhub, Cineplex, Jatrapala, fmftp, Khulna Plex) are NOT read by the daily
  job: Flixhub/CircleFTP come from the plugin's live search; the others only in a full crawl.
- Plugin 1.6.5: an episode missing from links/tv/<tmdb>.json is looked up live in the show's folder (liveFolderEps: the
  same season's folder, else the old season folder and its parent's "Season N" folder; ≤4 pages, 6 s each, folder servers
  only). Test tests/plugin-episode.js.
- New network button (2027-01-02, owner asked for a one-tap run on a new network): when the daily job already ran today
  and the current network was never read (or not for 7 days), auto.sh shows ONE notification a day per network (id 6223,
  ~/.dhaka-net-asked) with the button "এখন চালাও" → `bash ~/repo/addon/auto.sh now` (NOWRUN=1: skips the 24 h rule, the
  busy check and the 40% battery rule; never on mobile data). auto.sh also writes ~/.shortcuts/tasks/Dhaka-Movie-update (tasks/ = background, no overlay permission) (the
  same "now" run) for the Termux:Widget home-screen widget, used only if the owner installs that app.
