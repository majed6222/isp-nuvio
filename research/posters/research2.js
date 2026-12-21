// Second, wider poster research (owner: "look everywhere available"), for every title the first pass did not VERIFY.
// Sources (all public, reachable from GitHub Actions): TMDB (search in several languages, multi search, alternative
// titles, translations), OMDb (owner's key), Stremio Cinemeta, IMDb suggestions, Wikidata, Wikipedia (en + the
// title's region language), TVmaze (series), Jikan/MyAnimeList (animation).
// Strict rule, as in the first pass, plus cross-checking:
//   VERIFIED  = exactly one production with the same type, exact year and an exact name in at least one source,
//               confirmed by a SECOND independent source (same IMDb id), with a poster address that opens as an image.
// Writes research/posters/output2.json.
const fs = require('fs');
const path = require('path');
const TMDB = '18c5a939865f2d093d1bcda9b234b58b';
const OMDB = fs.existsSync(path.join(__dirname, '../../addon/omdb-key.txt')) ? fs.readFileSync(path.join(__dirname, '../../addon/omdb-key.txt'), 'utf8').trim() : '747b41c5';
const rows = JSON.parse(fs.readFileSync(path.join(__dirname, 'input.json'), 'utf8'));
const first = JSON.parse(fs.readFileSync(path.join(__dirname, 'output.json'), 'utf8'));
const done1 = new Set(first.filter((o) => o.status === 'VERIFIED').map((o) => o.row));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = { 'User-Agent': 'isp-nuvio poster research (github.com/majed6222/isp-nuvio)' };
let calls = 0;
async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      calls++;
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { await sleep(2500 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { await sleep(800 * (i + 1)); }
  }
  return null;
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9ঀ-৿ऀ-ॿ぀-ヿ一-鿿가-힯]+/g, ' ').trim();
const yearOf = (d) => parseInt(String(d || '').slice(0, 4), 10) || 0;
const TAG = /\b(hindi|english|bangla|bengali|tamil|telugu|malayalam|kannada|korean|urdu|punjabi|marathi|dubbed|dual audio|esub|with esub|eng|org|hdrip|webrip|web dl|webdl|bluray|brrip|dvdrip|dvd|hdtv|hdcam|camrip|x264|x265|hevc|1080p|720p|480p|2160p|4k|uncut|unrated|extended|remastered|directors cut|director s cut|full movie|complete|ova|\d+(st|nd|rd|th) ann(iversary)?)\b/gi;
function variants(name, year) {
  const out = [];
  const add = (x) => { x = String(x || '').replace(/\s+/g, ' ').trim(); if (x.length >= 2 && !out.includes(x)) out.push(x); };
  let n = String(name).replace(/[._]+/g, ' ');
  // "A aka B", "A (B)": both names
  n.split(/\s+aka\s+|\s+a\.k\.a\.?\s+/i).forEach((p) => add(p.replace(/\(.*?\)|\[.*?\]/g, ' ')));
  (n.match(/\(([^)]{3,})\)/g) || []).forEach((p) => add(p.slice(1, -1)));
  n = n.replace(/\[.*?\]|\(.*?\)/g, ' ');
  if (year) n = n.replace(new RegExp('\\b' + year + '\\b', 'g'), ' ');
  const noNum = n.replace(/^\s*\d{1,3}[a-z]?\s+(?=\D)/i, '');
  add(noNum);
  const clean = noNum.replace(TAG, ' ').replace(/\b(19|20)\d\d\b/g, ' ').replace(/\s+/g, ' ').trim();
  add(clean);
  add(clean.replace(/\s*[:\-–]\s*.*$/, ''));
  const words = clean.split(' ').filter(Boolean);
  for (let k = words.length - 1; k >= 2 && out.length < 10; k--) add(words.slice(0, k).join(' '));
  return out.slice(0, 8);
}
const REGION_LANG = { Bollywood: 'hi', Hindi: 'hi', Indian_Bangla: 'bn', Bangla_Web_Series: 'bn', South_Indian: 'te', Korean: 'ko', Animation: 'ja', Animes: 'ja', Others_Language: '' };
const TMDB_LANGS = { Bollywood: ['hi-IN'], Hindi: ['hi-IN'], Indian_Bangla: ['bn-IN'], South_Indian: ['te-IN', 'ta-IN', 'ml-IN', 'kn-IN', 'hi-IN'], Korean: ['ko-KR'], Animation: ['ja-JP', 'zh-CN', 'hi-IN'], Others_Language: ['zh-CN', 'tr-TR', 'es-ES', 'fr-FR', 'ru-RU'] };

async function research(row) {
  const want = row.type === 'Series' ? 'tv' : 'movie';
  const y = parseInt(row.year, 10) || 0;
  const vars = variants(row.name, row.year);
  const nv = vars.map(norm);
  const C = new Map();   // key: imdb id or tmdb kind:id → candidate
  const keyOf = (c) => c.imdb || (c.tmdb ? c.kind + ':' + c.tmdb : c.src + ':' + norm(c.title) + ':' + c.year);
  function add(c) {
    c.names = (c.names || []).concat([c.title]).filter(Boolean);
    const k = keyOf(c);
    const cur = C.get(k);
    if (!cur) { c.srcs = new Set([c.src]); c.exactBy = new Set(); C.set(k, c); return c; }
    cur.srcs.add(c.src); cur.names = cur.names.concat(c.names);
    for (const f of ['tmdb', 'kind', 'poster', 'year', 'imdb']) if (!cur[f] && c[f]) cur[f] = c[f];
    return cur;
  }
  // 1. TMDB: search in English and the region's languages, movie + tv, with and without year
  const langs = ['en-US'].concat(TMDB_LANGS[row.cat] || []);
  for (const v of vars.slice(0, 4)) {
    for (const lang of langs.slice(0, 2)) {
      for (const kind of [want, want === 'tv' ? 'movie' : 'tv']) {
        const yr = y ? (kind === 'tv' ? '&first_air_date_year=' : '&primary_release_year=') + y : '';
        const j = await getJson(`https://api.themoviedb.org/3/search/${kind}?api_key=${TMDB}&include_adult=false&language=${lang}&query=${encodeURIComponent(v)}${yr}`);
        for (const r of ((j && j.results) || []).slice(0, 6)) {
          add({ src: 'TMDB', kind, tmdb: r.id, title: r.title || r.name, names: [r.original_title, r.original_name], year: yearOf(r.release_date || r.first_air_date), poster: r.poster_path ? 'https://image.tmdb.org/t/p/w500' + r.poster_path : '' });
        }
      }
    }
  }
  // 2. OMDb: exact title (+year, type) and a search
  for (const v of vars.slice(0, 3)) {
    const t = await getJson(`https://www.omdbapi.com/?apikey=${OMDB}&t=${encodeURIComponent(v)}${y ? '&y=' + y : ''}&type=${want === 'tv' ? 'series' : 'movie'}`);
    if (t && t.Response === 'True') add({ src: 'OMDb', kind: t.Type === 'series' ? 'tv' : 'movie', imdb: t.imdbID, title: t.Title, year: yearOf(t.Year), poster: /^http/.test(t.Poster || '') ? t.Poster : '', country: t.Country });
    if (t && /limit/i.test(t.Error || '')) break;
  }
  // 3. Stremio Cinemeta + IMDb suggestions
  for (const v of vars.slice(0, 3)) {
    const cm = await getJson(`https://v3-cinemeta.strem.io/catalog/${want === 'tv' ? 'series' : 'movie'}/top/search=${encodeURIComponent(v)}.json`);
    for (const m of ((cm && cm.metas) || []).slice(0, 6)) add({ src: 'Cinemeta', kind: want, imdb: m.imdb_id || m.id, title: m.name, year: yearOf(m.releaseInfo || m.year), poster: m.poster || '' });
    const sg = await getJson('https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(v.toLowerCase().slice(0, 60)) + '.json');
    for (const d of ((sg && sg.d) || []).slice(0, 6)) if (/^tt/.test(d.id || '')) add({ src: 'IMDb', kind: /series/i.test(d.q || '') ? 'tv' : 'movie', imdb: d.id, title: d.l, year: d.y || 0, poster: (d.i && d.i.imageUrl) || '' });
  }
  // 4. Wikidata (labels and aliases in any language) → IMDb / TMDB ids
  for (const v of vars.slice(0, 3)) {
    const s = await getJson(`https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&uselang=en&type=item&limit=7&search=${encodeURIComponent(v)}`);
    const ids = ((s && s.search) || []).map((x) => x.id);
    if (!ids.length) continue;
    const e = await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|labels|aliases&ids=${ids.join('|')}`);
    for (const id of ids) {
      const it = e && e.entities && e.entities[id]; if (!it) continue;
      const cl = it.claims || {};
      const val = (p) => (cl[p] || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);
      const imdb = val('P345')[0];
      if (!imdb || !/^tt/.test(imdb)) continue;
      const date = val('P577').map((d) => yearOf(String(d.time || '').replace('+', '')))[0] || 0;
      const labels = Object.values(it.labels || {}).map((l) => l.value).concat([].concat(...Object.values(it.aliases || {})).map((a) => a.value));
      const tmdbM = val('P4947')[0], tmdbT = val('P4983')[0];
      add({ src: 'Wikidata', kind: tmdbT ? 'tv' : 'movie', imdb, tmdb: tmdbM || tmdbT || 0, title: labels[0], names: labels.slice(0, 40), year: date });
    }
  }
  // 5. Wikipedia (English + the region's language): the page's own Wikidata item
  const wl = ['en'].concat(REGION_LANG[row.cat] ? [REGION_LANG[row.cat]] : []);
  for (const lang of wl) {
    const q = (vars[1] || vars[0]) + (y ? ' ' + y : '') + (want === 'tv' ? ' series' : ' film');
    const s = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=4&srsearch=${encodeURIComponent(q)}`);
    const titles = ((s && s.query && s.query.search) || []).map((x) => x.title);
    if (!titles.length) continue;
    const pp = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=pageprops&format=json&titles=${encodeURIComponent(titles.join('|'))}`);
    const qids = Object.values((pp && pp.query && pp.query.pages) || {}).map((p) => p.pageprops && p.pageprops.wikibase_item).filter(Boolean);
    if (!qids.length) continue;
    const e = await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|labels|aliases&ids=${qids.join('|')}`);
    for (const id of qids) {
      const it = e && e.entities && e.entities[id]; if (!it) continue;
      const cl = it.claims || {};
      const val = (p) => (cl[p] || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter(Boolean);
      const imdb = val('P345')[0]; if (!imdb || !/^tt/.test(imdb)) continue;
      const date = val('P577').map((d) => yearOf(String(d.time || '').replace('+', '')))[0] || 0;
      const labels = Object.values(it.labels || {}).map((l) => l.value).concat([].concat(...Object.values(it.aliases || {})).map((a) => a.value));
      add({ src: 'Wikipedia', kind: val('P4983')[0] ? 'tv' : 'movie', imdb, tmdb: val('P4947')[0] || val('P4983')[0] || 0, title: labels[0], names: labels.slice(0, 40), year: date });
    }
  }
  // 6. TVmaze (series), Jikan / MyAnimeList (animation)
  if (want === 'tv') {
    const j = await getJson('https://api.tvmaze.com/search/shows?q=' + encodeURIComponent(vars[1] || vars[0]));
    for (const it of (Array.isArray(j) ? j : []).slice(0, 5)) { const sh = it.show || {}; add({ src: 'TVmaze', kind: 'tv', imdb: (sh.externals || {}).imdb || '', title: sh.name, year: yearOf(sh.premiered), poster: (sh.image && (sh.image.original || sh.image.medium)) || '' }); }
  }
  if (/Anim/i.test(row.cat || '')) {
    const j = await getJson('https://api.jikan.moe/v4/anime?limit=5&q=' + encodeURIComponent(vars[1] || vars[0]));
    await sleep(400);
    for (const a of ((j && j.data) || [])) add({ src: 'MyAnimeList', kind: a.type === 'TV' ? 'tv' : 'movie', title: a.title_english || a.title, names: [a.title, a.title_japanese].concat((a.titles || []).map((t) => t.title)), year: a.year || yearOf(a.aired && a.aired.from), poster: (a.images && a.images.jpg && (a.images.jpg.large_image_url || a.images.jpg.image_url)) || '' });
  }
  // TMDB ids for IMDb-only candidates that match name + year (needed for the card), and a TMDB poster when there is one
  const all = [...C.values()];
  for (const c of all) {
    c.exact = c.names.map(norm).some((t) => nv.includes(t));
    c.sameYear = !!(y && c.year && c.year === y);
    if (c.exact && c.sameYear && c.imdb && !c.tmdb) {
      const f = await getJson(`https://api.themoviedb.org/3/find/${c.imdb}?api_key=${TMDB}&external_source=imdb_id`);
      const r = f && ((f.movie_results || [])[0] || (f.tv_results || [])[0]);
      if (r) { c.tmdb = r.id; c.kind = (f.tv_results || [])[0] === r ? 'tv' : 'movie'; c.srcs.add('TMDB'); if (r.poster_path) c.poster = 'https://image.tmdb.org/t/p/w500' + r.poster_path; }
    }
  }
  // merge TMDB-only candidates into IMDb-keyed ones (same tmdb id)
  const byT = new Map();
  for (const c of all) if (c.tmdb) { const k = c.kind + ':' + c.tmdb; if (byT.has(k) && byT.get(k) !== c) { const a = byT.get(k); c.srcs.forEach((s) => a.srcs.add(s)); a.names = a.names.concat(c.names); a.imdb = a.imdb || c.imdb; a.poster = a.poster || c.poster; a.exact = a.exact || c.exact; c.merged = true; } else byT.set(k, c); }
  const live = all.filter((c) => !c.merged);
  const strict = live.filter((c) => c.kind === want && c.exact && c.sameYear && c.poster && c.srcs.size >= 2);
  const single = live.filter((c) => c.kind === want && c.exact && c.sameYear && c.poster && c.srcs.size === 1);
  let status, pick = null, note;
  if (strict.length === 1) { status = 'VERIFIED'; pick = strict[0]; note = 'Exact name, year and type; confirmed by ' + [...pick.srcs].join(' + ') + '.'; }
  else if (strict.length > 1) { status = 'AMBIGUOUS'; note = 'Several productions fit: ' + strict.slice(0, 4).map((c) => c.names[0] + ' (' + (c.imdb || 'TMDB ' + c.tmdb) + ')').join('; '); }
  else if (single.length === 1) { status = 'PARTIALLY VERIFIED'; pick = single[0]; note = 'Exact name, year and type, but found in one source only (' + [...pick.srcs][0] + ').'; }
  else if (single.length > 1) { status = 'AMBIGUOUS'; note = 'Several one-source matches: ' + single.slice(0, 4).map((c) => c.names[0] + ' ' + c.year + ' [' + [...c.srcs][0] + ']').join('; '); }
  else {
    const near = live.filter((c) => c.exact && c.poster && (!y || (c.year && Math.abs(c.year - y) <= 1)));
    if (near.length === 1) { status = 'PARTIALLY VERIFIED'; pick = near[0]; note = (!y ? 'No year in the file' : near[0].kind !== want ? 'Other type (' + (near[0].kind === 'tv' ? 'series' : 'movie') + ')' : 'Year ' + near[0].year + ' instead of ' + y) + '; found in ' + [...near[0].srcs].join(' + ') + '.'; }
    else if (near.length > 1) { status = 'AMBIGUOUS'; note = 'Several near matches: ' + near.slice(0, 4).map((c) => c.names[0] + ' ' + c.year).join('; '); }
    else { status = 'NOT FOUND'; note = 'Not in TMDB, OMDb, IMDb, Cinemeta, Wikidata, Wikipedia' + (want === 'tv' ? ', TVmaze' : '') + (/Anim/i.test(row.cat || '') ? ', MyAnimeList' : '') + ' under this name' + (y ? ' and year' : '') + (y ? '' : ' (no year in the file)') + '.'; }
  }
  const out = { row: row.row, status, note, sources: pick ? [...pick.srcs] : [] };
  if (pick) {
    out.kind = pick.kind; out.tmdb = pick.tmdb || ''; out.imdb = pick.imdb || ''; out.poster = pick.poster;
    out.title = pick.names.find((n) => /^[\x00-\x7f]+$/.test(n || '')) || pick.names[0]; out.year = pick.year;
    if (pick.tmdb) {
      const d = await getJson(`https://api.themoviedb.org/3/${pick.kind}/${pick.tmdb}?api_key=${TMDB}&append_to_response=external_ids`);
      if (d) { out.title = d.title || d.name || out.title; out.original = d.original_title || d.original_name || ''; out.countries = (d.production_countries || []).map((c) => c.name).concat(d.origin_country || []).filter((v, i, a) => a.indexOf(v) === i).join(', '); out.imdb = out.imdb || (d.external_ids && d.external_ids.imdb_id) || ''; out.homepage = d.homepage || ''; if (d.poster_path) out.poster = 'https://image.tmdb.org/t/p/w500' + d.poster_path; }
      out.tmdbUrl = `https://www.themoviedb.org/${pick.kind}/${pick.tmdb}`;
    }
    out.imdbUrl = out.imdb ? 'https://www.imdb.com/title/' + out.imdb + '/' : '';
    try { const h = await fetch(out.poster, { method: 'GET', headers: { Range: 'bytes=0-1023', ...UA }, signal: AbortSignal.timeout(12000) }); out.posterOk = (h.ok || h.status === 206) && /image\//.test(h.headers.get('content-type') || ''); } catch (e) { out.posterOk = false; }
    if (!out.posterOk && status === 'VERIFIED') { out.status = 'PARTIALLY VERIFIED'; out.note += ' Poster address did not open as an image.'; }
  }
  return out;
}
(async () => {
  const outFile = path.join(__dirname, 'output2.json');
  const res = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : [];
  const have = new Set(res.map((r) => r.row));
  const todo = rows.filter((r) => !done1.has(r.row) && !have.has(r.row));
  const save = () => { const s2 = res.slice().sort((a, b) => a.row - b.row); fs.writeFileSync(outFile, JSON.stringify(s2, null, 1)); };
  const stopAt = Date.now() + parseInt(process.env.MAX_MIN || '80', 10) * 60000;
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length && Date.now() < stopAt) { const k = i++; try { res.push(await research(todo[k])); } catch (e) { res.push({ row: todo[k].row, status: 'NOT FOUND', note: 'Research error: ' + e.message }); } if (k % 20 === 0) { save(); console.log(k + ' / ' + todo.length + ', calls ' + calls); } }
  }));
  save();
  console.log(todo.length - i > 0 ? 'stopped for time, left: ' + (todo.length - i) : 'all done');
  const c = {}; res.forEach((r) => { c[r.status] = (c[r.status] || 0) + 1; });
  console.log('done', JSON.stringify(c), 'calls', calls);
})();
