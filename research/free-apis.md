# Free APIs useful for the owner's projects (from github.com/public-apis/public-apis, checked 2026-12-25)

"No key" = works without signing up. "Key" = free sign-up key (keep keys in GitHub secrets / app settings, never in code).
Already used: TMDB, OMDb, OpenSubtitles, TVmaze, AniList, Wikidata/Wikipedia, ipinfo / ipapi.co / ip-api / ipapi.is.

## Movie addon, ISP TV, our own movie app
- Jikan (unofficial MyAnimeList) — no key — anime details, episodes, posters (anime matching besides AniList).
- Kitsu — anime data (OAuth only for user lists; public reads free).
- Trakt — key — watched list / "up next" sync (blueprint section 9).
- IMDbOT — no key — unofficial IMDb lookup (fallback when TMDB has no match).
- Watchmode — key — where a title streams (OTT) — only for info, not links.
- ipwhois (ipwho.is) — no key — another network-name fallback for auto.sh / the Vercel network filter.
- QuickChart / Image-Charts — no key — chart pictures for status reports.

## Kolom (writing assistant)
- Free Dictionary (dictionaryapi.dev) — no key — meanings, examples, synonyms (English).
- Datamuse — no key — similar words, rhymes, "words that mean…" (word suggestions).
- LibreTranslate — free self-host / public instances — translation (Bangla ↔ English).
- Groq / Hugging Face / Cohere — key, free tiers — AI rewrite / grammar.
- (Not in the list but free: LanguageTool public API — grammar check, 20 requests/min.)

## Expense manager (আমার হিসাব)
- Currency-api (fawazahmed0) — no key, no rate limit — has BDT (taka) rates.
- Frankfurter / Exchangerate.dev — no key — ECB rates (USD, EUR, GBP…; Frankfurter has no BDT).
- Nager.Date — no key — public holidays (Bangladesh = BD) for reminders/budget months.

## Quran / Namaz page
- Quran Cloud (alquran.cloud) — no key — whole Quran, Ayah/Surah/Juz, many translations incl. Bengali, audio.
- Quran-api (fawazahmed0) — no key — 90+ languages, 400+ translations.
- QuranEnc — no key — translations + tafsir (explanations), audio.
- (Prayer times: AlAdhan api.aladhan.com — no key — not in the list but widely used; MuslimSalat needs a key.)

## Student counselling work (study abroad)
- Universities List (Hipolabs) — no key — university names, countries, web domains.
- REST Countries — no key — country facts, currency, languages, flags.
- Open-Meteo — no key — weather for a student's city.
- Nager.Date — holidays by country (intake / visa timing).

## General tools
- QR code (goqr.me) / QR Code Crafter — no key — QR images for links, payment notes.
- OCR.Space — key, free tier — text from pictures/PDFs (screenshots of server lists, documents).
- Kroki — no key — diagrams from text.
- CleanURI / Shrtcode — no key — short links.
- Telegram Bot — key (from BotFather) — send alerts to the owner's phone (camera app, run reports).
- Open Library / Gutendex — no key — books and covers.

## Checked 2026-12-25 (owner sent 3 more lists)
- public-api-lists/public-api-lists (128 entries) and marcelscruz/public-apis (2,593): mostly the same as public-apis.
  New and useful: LanguageTool (listed there, no key — grammar for Kolom), Canjean (no key, daily rates for 150+
  currencies in JSON — a second source for taka rates).
- cporter202/API-mega-list (≈41,700 entries): almost all are paid Apify/RapidAPI scrapers with referral links — nothing
  to use (TMDB/subtitle "scrapers" there only re-sell what the free TMDB/OpenSubtitles APIs give).
