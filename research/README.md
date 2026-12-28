# Research: other Bangladesh movie apps (for the owner's future app)

Notes from looking inside two apps the owner shared (December 2026). What they do, what is worth building
into our own app (see `../APP-BLUEPRINT.md`), and what we must not copy.

| | Janala (v-, Capacitor web app) | AsiaFun v2.8.0 (Kotlin, Cloudstream fork) | Ours today (Nuvio + addon + Termux engine) |
|---|---|---|---|
| Scans BDIX on the device | yes, in the app, 1–2 min | partly (built-in providers) | phone Termux, automatic every 30 min |
| Server types | autoindex, h5ai, emby, jellyfin, cms, flixhub, softin, portal, livetv, m3u | CircleFTP / CyberFTP / DhakaFlix / Dhaka FTP providers, emby/jellyfin, folder listings | all Janala types + generic website spider + JSON/API sites + /api/v2 sites |
| Metadata | Cinemeta | TMDB, AniList, Kitsu | TMDB + Cinemeta + IMDb + OMDb, cast photos, trailers, collections |
| Same title on many servers | per server | per provider | one card, every server's links, duplicates hidden |
| Player | libVLC (native plugin) | Media3/ExoPlayer + FFmpeg | Nuvio's player |
| Live TV | ISP api/channels + m3u | own backend (`/api/device/tv`, `/sports`) | ISP api/channels + m3u, Dhaka Live TV + Dhaka Sports rows |
| Downloads / offline | no | yes (download manager, offline subtitles) | no (Nuvio) |
| Bangla subtitles | OpenSubtitles | AI Bangla subtitles from own backend (`/api/device/subtitle-ai`) | OpenSubtitles, server .srt |
| Anime | — | AniList/Kitsu airing schedule ("New episodes this week") | — |
| Business | free, open data, crowd-shared server list (Cloudflare Worker) | paid subscription, device accounts, own server | free, owner's own |
| International piracy hosts | no | yes (streamtape, voe, mixdrop, vegamovies…) | no — never add |

## Worth building into our app
1. **In-app scanning** (Janala): scan on the TV itself; links always match the network.
2. **Player** (AsiaFun): Media3/ExoPlayer + FFmpeg extension (all audio codecs), audio/subtitle track switch,
   playback speed, next-episode countdown, "Resume Ep N", PiP.
3. **Downloads for offline** (AsiaFun): per-quality, Wi-Fi-only option, offline subtitles, download season.
4. **Continue Watching, My List, Up next, history** (both).
5. **Anime area** (AsiaFun): AniList/Kitsu metadata, "Airing now / next", "New episodes this week".
6. **Bangla subtitles**: translate English subtitles to Bangla (needs a translation service; do it in the app).
7. **Sports**: live sports channels row + match schedule.
8. **Chromecast** (AsiaFun uses play-services-cast).
9. **QR / phone pairing, voice search, Bangla UI** (Janala).
10. **Crowd-shared server directory** (Janala, opt-in): only addresses, never passwords.
11. **Remote config** (AsiaFun hosts.json on GitHub raw): server list / readers updated without an app update.

## Data we already use
- Janala's 1,076 known BDIX addresses → merged into `addon/bdix-list.txt` (names as labels).
- AsiaFun's download-site watermark words (katmoviehd, vegamovies, hdhub4u, mlbd, yts, telegram notes…) →
  `SITE_TAGS` / `dropSiteTags()` in `addon/dhaka-addon.js` (cleaner names → more TMDB matches).
- Site patterns (public conventions, no code copied): flixhub `/watch/movie/<slug>` + `/stream/movie/<slug>`;
  cms `view.php?id` / `tview.php?id` / `load_more_movies.php?offset`; softin `dashboard.php?session=` +
  `player.php?session=&play=`; livetv `api/channels`; `/api/v2/movies|series|search|stream/<id>` (CircleFTP-style).

## Kept for later (not used yet)
- AsiaFun's adult-OTT name list (for a "family mode" filter that hides such titles):
  ullu, moodx, atrangii, nuefliks, cineprime, xprime, rabbit movies, goodflix, hotshots, hotmasti, chikooflix,
  electecity, balloons, gullugullu, voovi, shotflix, fliz, gupchup, primeshots, primeflix, kooku, hunters,
  besharams, tadka prime, hothit, digimovieplex, eightshots, yessma, huntcinema, kangan.
  (The owner chose not to add this filter now — offer it with profiles / kids mode in the app.)

## Never copy
- AsiaFun's extractors for international piracy file hosts (streamtape, voe, mixdrop, vidhide, …).
- AsiaFun's backend (162.4.113.54 `/api/device/...`): their paid service; not ours to use.
- Any code from either app: we take ideas and public URL patterns only.

## MovieBox v4.0.04 (looked at December 2026)
- A large commercial streaming platform (aoneroom / Transsion app family), not a BDIX app: all video comes from its own
  internet CDN, so it uses mobile/broadband data, not free ISP-local speed. No BDIX code at all.
- Remote-configured tabs (`assets/appTab.json`): Home (Fight Zone, Trending, Nollywood, Movie, TV, ShortTV, Live,
  Anime, Kids, Education, Music, Free Novels), NovelHub, Fight Zone, Downloads, Me; a community area
  (Explore / Images / Nearby posts).
- Downloads with an offline manager and P2P sharing, many subtitle languages, picture-in-picture, short-drama
  vertical player ("ShortTV"), mini-apps and games, payments (Paynicorn), very heavy ads (Mintegral, Pangle/TikTok,
  Hisavana, AdColony, Facebook) and analytics; code protected with a packer (SecShell).
- Worth taking as ideas: tab set chosen from the server (change rows without an app update); Kids and Fight Zone
  (WWE/UFC) sections; Downloads tab with offline manager; PiP; "ShortTV" style vertical clips for trailers.
- Not to take: its content, CDN, ads/trackers, payment system; nothing from its code.

## xhuvom/BDIX-Media-Streaming-App "BDIX TV" v1.0 (GitHub, GPL-3.0, Aug 2026)
- Small open-source Kotlin Android TV app (Compose for TV, Media3/ExoPlayer, OkHttp + Jsoup, Coil), ~3,300 lines.
- Three fixed sources written into the code: DhakaFlix folder mirrors (172.16.50.7/9/12/14 `DHAKA-FLIX-N/...`),
  CTG Fun (movie.ctgfun.com, ftp.ctgfun.com), JagoBD live TV (tokenized web pages shown in a full-screen WebView).
- Live recursive search while browsing, OMDb (shared demo key) for posters, local SQLite index.
- No scanning, no other servers, no merging across servers, no TMDB details, no auto updates.
- Useful for us: its DhakaFlix/CTG Fun folder roots (added to bdix-list.txt); a clean, readable Compose-for-TV +
  Media3 code base (GPL) to study when we build the app (GPL code may not be copied into a non-GPL app).

## Sarker Net media hub (sarkernet.com/tv, an ISP portal)
- One page per ISP that lists its own services and partner BDIX portals: SN FTP 100.100.100.6, SN Emby :8096,
  Live TV 10.6.6.2 and 100.100.100.2, Cloud FTP 172.19.178.179, DhakaFlix 172.16.50.4, Circle (main/hd/new),
  Discovery FTP, FTPBD, Showtime, TimePassBD, 11Plus Play, WOW Movies, Movies World, Moviehaat, CTG Movies
  (all added to bdix-list.txt). Own "SN TV" live TV APK.
- Idea: ISP portal pages like this are the best source of new servers; the scan already follows portal links.

## Hamyra 2.3 APK + RajFlix site (checked 2026-12-06)
- Hamyra (package com.example, Kotlin/Compose, ExoPlayer + libVLC, Chromecast): an all-in-one "free" app.
  Sources found in the code are international piracy hosts and pirated BD OTT/sports feeds (MovieBox API,
  vixsrc, vidnest, cinejoy, Toffee playback endpoints, a bundled "sportzfy donor" APK, streamed.pk) — NOT to be
  used. No BDIX/FTP reader; one log line hints a "direct (BDIX) else proxy fallback" path. Ads: Start.io with an
  own house-ad page.
- Ideas worth keeping for the future app: Live sports schedule with match reminders ("Match starting soon"),
  FIFA calendar API for fixtures (official, public); Continue Watching + Watchlist + "Resume all"; download all
  episodes of a season + download quality choice; subtitle delay + subtitle style + online subtitle search;
  "Hide Adult Content" switch; Lock Controls (child lock while playing); Audio/Language picker; Chromecast;
  share a title/channel link; in-app "Update available / Update required"; TMDB discover/trending rows,
  person pages (search/person), watch-provider info; Turkish Series / Hindi Dubbed Anime rows.
- RajFlix (Cloudflare Worker): a single-file share page, not a catalog. Ideas: PIN-gated admin mode in the
  page itself (rename, change poster, note visible to all), soft delete with trash/restore, one-tap open in
  MX Player / VLC, share sheet. Sources are links the admin adds (direct, Mega) — not BDIX.
- RajFlix Android APK (com.videoplayer.app, checked 2026-12-06): the movies come from a Google Drive index
  running on Cloudflare Workers (GDIndex/"Bhadoo index" style paths /0:/folder/, /0:search, /0:/fileId/,
  /0:fallback) at site.raj-flix.workers.dev + rajflix.movielovers.workers.dev, plus Mega links. Not BDIX: it uses
  normal internet data. Posters: TMDB search, OMDb fallback. Not added (not a BDIX server; uploader's Drive).
  Ideas: in-app download manager (queue, progress notification, "Download failed; tap Retry", "Download Again"),
  folder browsing like a file manager, open in external player.

## Yumeiro 2.5.0 beta 12 (github.com/siamform/yumeiro, checked 2026-12-06)
- A Bangladeshi-made all-in-one client (Kotlin, Media3 + libtorrent4j): plays Stremio add-ons AND CloudStream /
  Aniyomi extensions (repo lists built by GitHub automation on branches extensions/, streams/, market/, feed/),
  Plex / Jellyfin / Emby servers, SMB network shares, torrents, Telegram videos, YouTube Music, Live TV (IPTV).
- Its backend is like ours: GitHub branches refreshed by scheduled automation (checks links, drops dead ones).
- Features to copy in the future app: Trakt / Simkl / AniList / MyAnimeList sync; MyDramaList + TVmaze + Kitsu
  metadata; skip intro / outro / recap (auto or button); watch together with friends; backup & restore; PIN +
  kids profile; subtitle search (OpenSubtitles, SubDL, Subsource, SubtitleCat) + AI subtitle translation; ML Kit
  OCR; Anime4K upscaling; audio boost; dual / multi audio; upcoming movies & shows calendar; notification inbox;
  live scores and fixtures; "Ask AI" assistant with the user's own free AI key (Groq, Google AI Studio,
  OpenRouter, Cerebras, Cloudflare Workers AI); extension market; episode range download.
- Data: public BDIX IPTV list abusaeeidx/Mrgify-BDIX-IPTV (playlist.m3u, ~350 channels, 25 groups) — useful for
  the owner's isp-tv-android app (live TV lives there, not here). Not added to Dhaka Movie.
- Our addon can be installed in Yumeiro (it accepts Stremio add-ons); the network-aware Nuvio plugin cannot.

## Extra film databases (checked 2026-12-06)
- Wikidata: in use in the cloud build (free, no key): search by name → film / series item → TMDB id (P4947/P4983),
  IMDb id (P345) or a free Commons picture (P18).
- KMDb (Korean Film Archive): free open API but needs a service key from kmdb.or.kr (Korean sign-up). Add only if
  many Korean titles stay without posters.
- BMDb (bmdb.com.bd): Bengali film site, no public API found; not read (commercial site).

## Apps named in a Facebook thread (2026-12-07) — ideas only
- Infuse (Apple, paid): reads SMB / FTP / Plex / Jellyfin / Emby shares and builds a rich library with posters
  itself; auto next episode; very good built-in player. Closest to what we do (local servers → library).
- Kodi (open source): library scrapers for local/network folders, add-on repositories, skins, profiles.
- Stremio / Nuvio + Apple TV clients (Fusion, Omni, STRMR): STRMR allows several Trakt profiles per app.
- FlixQuest (Android): tabs All / Movies / Series / Live TV, big hero banner with Play + My List, Continue Watching.
- Others named (VX Movie, Netfly, CinemaHQ, Cine Drop, sigmaplay, IPTV players) are piracy or IPTV apps: no sources taken.
- Ideas to keep: auto next episode with countdown; several watch profiles each with its own Trakt;
  "My List"; hero banner + tabs like FlixQuest; Infuse-style library straight from network shares.

## PordaX (pordax.pages.dev, checked 2026-12-10) and NetOut (netout.pages.dev)
- PordaX: web aggregator for Hindi / Hindi-dubbed / Bangla movies, series, anime + "150+ live TV"; routes
  /discover /library /livetv /app, detail pages under /vega/s14/detail?link=… (looks like the "Vega" scraper-app
  style: links from public piracy sites); "we don't host any movies". Not added (not BDIX, unknown sources).
  Ideas: language tags on cards (HI DUB, BN, MULTI, ORG Hindi, KO), Genre + Language filters, CTRL+K search,
  Library page, Telegram community link, "Get Apps" page.
- NetOut: Netflix look-alike flagged High Risk / phishing by scanners — avoid; no data taken.
- PordaBox 1.4.18 APK: a MovieBox client — its API is aoneroom.com (h5-api / api3–6 / api4sg), plus
  api.inmoviebox.com, officialmoviebox.com, fmoviesunblocked.net, ulluwebseries.me (adult). DNS-over-HTTPS
  (dns.google, 1.1.1.1) to get around ISP blocks. Netflix-style UI: profiles (add / edit / delete), My List,
  Continue watching, Trending Now, More Episodes, downloads, Chromecast, audio & subtitle language choice,
  subtitle appearance, video quality, playback speed. Not used (piracy API).
- PordaX phone 2.2 APK: a WebView wrapper of pordax.pages.dev (JavaScript bridge + DownloadManager). Idea for us:
  a tiny Android wrapper around our own web page is the cheapest way to an "app".
