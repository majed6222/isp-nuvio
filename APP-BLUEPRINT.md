# Blueprint: the owner's own movie app

Goal: one Android phone + Android TV app that does what Nuvio, Stremio, Cloudstream, Netflix and Janala do,
better for Bangladesh BDIX users. Written so a future Claude session can start building straight away.

## 1. What each existing app does best (what to take)

| App | Best at | Take into our app |
|---|---|---|
| Netflix | Polish: profiles, continue watching, auto-play next, skip intro/recap, previews on hover, downloads, adaptive quality, very fast start | The whole UX bar: instant home, rows that learn, trailer backdrops, next-episode countdown, per-profile history |
| Stremio | Open addon protocol (catalog/meta/stream/subtitles), Cinemeta metadata, sync across devices | Speak the Stremio protocol in and out: install any Stremio addon, and publish our library as an addon |
| Nuvio | Stremio addons + on-device JS scrapers, TMDB-rich pages, Trakt, good TV UI | On-device scrapers (plugins) and TMDB enrichment; Trakt/Simkl sync |
| Cloudstream | Extension repositories that scrape many websites, downloads, Chromecast | A plugin repository for site readers that the app updates by itself |
| Jellyfin/Plex | Library server, transcoding, audio/subtitle tracks, watch state | Track switching (MKV audio/subs), resume points, library view |
| Janala (BD) | Scans BDIX servers on the device itself, many server types, live TV, voice search, QR add, Bangla UI, libVLC player, crowd-shared server list | On-device scanning (no Termux), live TV, voice/QR, Bangla-first UI, shared server directory |

See `research/README.md` for what Janala and AsiaFun do (features, server types, what to take, what never to copy).

## 2. Where the current system (isp-nuvio) is already ahead
- TMDB matching across servers: one card per title, links from every server on it, duplicate links removed.
- Rich pages: cast photos, trailers, collections, recommendations, certification, Rotten Tomatoes/Metacritic (OMDb),
  RPDB posters, real audio languages (ffprobe / Emby), quality/HDR/size labels.
- Generic website spider and file-server discovery behind websites; h5ai, autoindex, Emby/Jellyfin, portals.
- Network-aware links (plugin checks servers and each file on the device).
- Full automation on the phone: network change → update → GitHub → every device, with a notification.

## 3. Gaps to close in the new app
1. Scanning inside the app (Janala-style): run the engine on the TV/phone itself, no Termux, links always match the
   network the device is on — including titles opened from our own rows.
2. Live TV (172.17.50.112 and BDIX IPTV/m3u, EPG) in the same app.
3. Player: libVLC or ExoPlayer+FFmpeg — MKV audio/subtitle switching, external subs, speed, skip intro, next episode,
   resume across devices.
4. Profiles, kids mode, watch history, downloads for offline, Chromecast.
5. Crowd-shared directory (opt-in): only server addresses (never passwords) shared between users, so a new network
   is known instantly.
6. Remaining site types: session sites (dashboard.php?session=), PHP CMS sites (view.php?id=), stream sites
   (/watch/movie/), Cloudflare-protected sites (only through an in-app WebView the user opens).

## 4. Architecture
```
            ┌──────────────────────── App (Android phone + TV) ────────────────────────┐
            │ UI: React Native (react-native-tvos) or Kotlin Compose for TV            │
            │ Player: libVLC (all codecs, track switching) / ExoPlayer fallback        │
            │ Engine (shared JS, from addon/dhaka-addon.js):                           │
            │   scanner → readers (autoindex, h5ai, emby/jellyfin, website spider,    │
            │   portal, m3u/livetv, cms, session) → TMDB matcher → local DB (SQLite)   │
            │ Network watcher: on change → rescan in background (WorkManager)         │
            │ Addon client: any Stremio addon + Nuvio-style JS plugins                │
            └───────────────┬───────────────────────────────────────┬─────────────────┘
                            │ optional                              │
               GitHub Pages / Vercel (today's data, shared        Trakt / Simkl sync,
               directory, OTA plugin updates)                      OpenSubtitles, TMDB, OMDb
```
- Keep today's data formats (`search-index.json`, `links/…`, Stremio meta/stream) as the exchange format, so the app
  can start from what exists and old Nuvio/Stremio installs keep working.
- Engine split: `engine/readers/*.js`, `engine/match.js` (TMDB), `engine/store.js` (SQLite on device, JSON in Termux).

## 5. Build order (each step is a usable release)
1. Engine as a library (no behaviour change): split dhaka-addon.js into modules; tests with the mock servers.
2. App v0.1 (TV + phone): home rows, search, title page, player (libVLC), reads today's GitHub data + on-device
   reachability. Install via APK from GitHub Releases, self-update.
3. v0.2: engine runs in the app (background scan on network change) — Termux no longer needed.
4. v0.3: live TV + EPG, voice search, QR/phone pairing.
5. v0.4: Stremio addons + plugin repository (Cloudstream-style), Trakt sync, profiles, downloads.
6. v0.5: Netflix polish — previews, skip intro (chapter/silence detection), next-episode, recommendations from
   history, Bengali/English UI switch.

## 6. Needed from the owner when building
- A PC is not needed: builds run on GitHub Actions (Android APK), the owner installs the APK from the Releases page.
- One-time: allow GitHub Actions on the repo; Android TV "install unknown apps" for the file manager / browser.

## 7. Added 2026-12-13 (what the owner ran into while using the system)
Must-have, beyond sections 3 and 5:
- Sound: volume boost to 200%, dialogue boost / night mode (loudness normalisation), 5.1 → stereo downmix by default
  on phone and TV speakers (owner found movies too quiet; Nuvio only has downmix behind the FFmpeg decoder).
- Network badge on every link: "works here" / "not checked on this network" / "not on this network", and never a
  fake playable line for "no link" (owner pressed Nuvio's "ISP Server · Unknown" info line and got an error).
- One-tap "wrong poster / wrong movie" report on the title page → becomes a fixes.json entry (Animals vs Animales).
- Statistics screen: titles per server, per year, per country/language, without poster, last scan per network.
- Battery-light scanning: each network at most every 48 h, a new network at once, servers we have titles from always
  checked; scan in WorkManager with a time budget; never a charging-only rule (owner charges with Wi-Fi off).
- DNS: resolve with the router/ISP DNS first (jatrapala.com and other BDIX names do not resolve on 8.8.8.8).
- Site readers as plugins (Cloudstream-style repo): OXOO (Jatrapala), flixhub, cms, h5ai, Emby guest, CircleFTP API,
  DFLIX, ICC FTP — updated without a new APK.
- Duplicate merging by TMDB id, then by type + name + year for titles TMDB does not know.
- Player from StreamGoat's model: libVLC + Media3/FFmpeg, ASS subtitles, Chromecast, downloads queue, continue
  watching, sleep timer, PiP. (StreamGoat also runs Stremio addons and Cloudstream extensions: our app should too.)
- No cloud limits in the path of watching: the app reads GitHub Pages data directly; Vercel only for optional extras
  (its free 10 GB deployment storage filled once).
Never: torrents/debrid of pirated content, international piracy hosts, paid (Prime) items, logins bypassed.

## 8. Ideas from other BDIX projects (2026-12-18, ideas only, no code copied)
- dhakaflix-pc (MIT, Windows): Continue Watching + resume from own watch history, watchlist/favourites, one search box
  with year/rating/genre/quality/audio filters, rails built only from titles that exist (Hidden Gems, Critically
  Acclaimed, Quick Watch, Binge-Worthy), "More Info" panel with backdrop + muted trailer, updates from GitHub Releases.
- BDIX-Media-Streaming-App (GPL, Android TV): Compose for TV + Media3/ExoPlayer, full D-pad focus, live search that
  fills the grid while it crawls. (Its JagoBD live TV uses tokenized web streams: not for us.)
- DhakaFlix-Stremio-Addon (JahidHasanCO): index stored as a GitHub Release file (repo history does not grow), stream
  labels with quality + size + audio + section, files < 15 MB skipped as samples, weekly-show folders ("(2024) RAW")
  turned into one series per show.
- DhakaFlix-Searcher: make a VLC playlist (M3U) of a whole season / search result.
- Nucleus hub: one page listing our addon + plugin with one-tap install and a short guide.

## 9. Ideas from the Yumeiro app (2.7.2, owner sent 2026-12-23; looked inside, ideas only, no code)
Yumeiro is one player app for many source types. What fits our own app (✅ take, ⚠ later, ❌ no):
- ✅ One app, many source kinds: Stremio add-ons (our Vercel addon goes in as-is), home/BDIX media servers
  (Jellyfin, Emby, Plex, DLNA, WebDAV, SMB — Taltola/RoarZone/FTPBD Emby guest users, plain FTP/HTTP folders).
- ✅ Player: back button → choose picture-in-picture, floating window or close; quality + playback settings in one place;
  skip intro; resume where stopped (continue watching).
- ✅ Subtitles: several sources (OpenSubtitles, SubDL, SubSource, Subtitlecat), download per file, and subtitle
  TRANSLATION (English → Bangla) when no Bangla subtitle exists.
- ✅ Downloads for offline (not for live streams), with a clear message when a link cannot be downloaded.
- ✅ Tracking sync: Trakt / Simkl / MyAnimeList / AniList / Kitsu / MyDramaList (watched list, ratings, "up next");
  sign-ins kept in a backup only with a password.
- ✅ Backup and restore (also "choose a backup from another app" = import a Nuvio/Stremio library).
- ✅ Profiles (incl. a private profile) so each family member has their own list.
- ✅ Library that keeps its titles even when a source is removed.
- ✅ Built-in ad/popup filter lists for web players (EasyList / AdGuard) — useful for BDIX websites with ads.
- ✅ Chromecast / cast to TV.
- ✅ Clear error texts that say what to do ("install an older copy of this extension…", "no add-on returned a stream").
- ⚠ Extension runtimes (CloudStream 4.8 plugins, Mangayomi/Sora JS sources): powerful, but most public repos are foreign
  piracy sites; if built, only our own BDIX providers are listed by default.
- ⚠ Music (YouTube Music, SoundCloud, Bandcamp) and manga/light-novel readers — outside a movie app; maybe never.
- ⚠ Text from pictures (on-device OCR) — e.g. read a server list from a screenshot the owner takes.
- ❌ Torrent streaming, TeraBox/Pixeldrain/DiskWala/foreign file hosts — not in our app (rules).

## 10. Ideas from ARVIO (github.com/ProdigyV21/ARVIO, Apache-2.0, looked at 2027-01-01)
ARVIO = open-source media hub (Android TV/phone in Kotlin + Compose, Samsung Tizen, web). It plays Stremio-style add-ons,
so "Dhaka Movie (ISP)" can be installed in it today. Apache-2.0 allows reuse with credit (keep its licence notice).
- ✅ Expanded-card TV home with trailer preview on focus, clear focus ring, choice of classic layout; accent colours.
- ✅ Collections: rows of folders made from add-on catalogs / TMDB lists (we can publish a collections JSON of our rows:
  Dhaka Top 10, Bangla, Hindi, Korean, Anime… for ARVIO users to import).
- ✅ Release calendar of upcoming episodes for shows you watch (local time).
- ✅ Emby/Jellyfin/Plex servers as sources (Taltola, RoarZone, FTPBD guest users).
- ✅ Profiles with PIN and age-filtered kids profiles; optional cloud sync of watch state.
- ✅ Player: automatic frame-rate matching, audio/subtitle preferences, AI subtitle translation (own key).
- ✅ Live TV guide with mini-player + Sports hub (for ISP TV: match events to channels).
- ⚠ Music tab (Navidrome/Subsonic) — outside a movie app.
- ❌ Debrid, Telegram search and public piracy add-ons — not in our app (rules).
