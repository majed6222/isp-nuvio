// Dhaka Movie addon on Vercel.
// It never touches your ISP server. It reads the files you published on GitHub Pages
// (manifest, catalogs, meta, stream and search-index.json) and adds smart features on top:
// search (with typo tolerance), Trending, Top Rated, Random Picks and an "All" list with genre filter.

const PAGES = (process.env.PAGES_URL || 'https://majed6222.github.io/isp-nuvio').replace(/\/$/, '');
const TMDB_KEY = process.env.TMDB_KEY || '18c5a939865f2d093d1bcda9b234b58b';
const POSTER_PREFIX = 'https://image.tmdb.org/t/p/w342';
const PAGE = 100;
const RPDB_KEY = process.env.RPDB_KEY || '';   // optional: ratings printed on the posters (ratingposterdb.com)

let cache = { at: 0, items: null };

const LABEL = { Indian_Bangla: 'Bengali', Others_Language: 'Others', IMDB_TOP_250: 'IMDb Top 250', South_Indian: 'South Indian' };
const catLabel = (c) => LABEL[c] || String(c || '').replace(/_/g, ' ');

function norm(s) {
  return String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/&/g, ' ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

async function loadIndex() {
  if (cache.items && Date.now() - cache.at < 10 * 60 * 1000) return cache.items;
  const r = await fetch(PAGES + '/search-index.json');
  if (!r.ok) throw new Error('search-index.json not found (' + r.status + ')');
  const rows = await r.json();
  const items = rows.map((x) => {
    const genres = x[7] ? String(x[7]).split('|') : [];
    const nameKey = norm(x[2]);
    return {
      id: x[0], type: x[1], name: x[2], year: x[3], poster: x[4], cat: x[5],
      rating: x[6] || 0, genres, tid: x[8] || 0, added: x[9] || 0,
      alt: x[10] || '', coll: x[11] || '', runtime: x[12] || 0, complete: x[13], people: x[14] || '', imdb: x[15] || '',
      key: nameKey, nameTokens: nameKey.split(' ').concat(norm(x[10] || '').split(' ')).filter(Boolean),
      full: norm(x[2] + ' ' + x[3] + ' ' + genres.join(' ') + ' ' + catLabel(x[5]) + ' ' + (x[10] || '') + ' ' + (x[11] || '') + ' ' + (x[14] || ''))
    };
  });
  const byId = new Map();
  items.forEach((e) => byId.set(e.id, e));
  cache = { at: Date.now(), items, byId };
  return items;
}

const posterOf = (e) => (RPDB_KEY && e.imdb) ? 'https://api.ratingposterdb.com/' + RPDB_KEY + '/imdb/poster-default/' + e.imdb + '.jpg?fallback=true' : (e.poster ? POSTER_PREFIX + e.poster : undefined);

// Cards of titles that TMDB/IMDb know carry the IMDb id: Nuvio then opens its rich page AND asks the
// "ISP Local Server" plugin for links, which shows only servers that answer on the network you are on.
// CARD_IDS=dm (Vercel setting) brings back the old dm.* ids.
const cardId = (e) => (process.env.CARD_IDS !== 'dm' && e && e.imdb && e.tid && /^tt\d+$/.test(e.imdb)) ? e.imdb : e.id;
function toMeta(e) {
  return {
    id: cardId(e), type: e.type, name: e.name,
    poster: posterOf(e),
    releaseInfo: e.year || undefined,
    genres: e.genres.concat([catLabel(e.cat)]),
    imdbRating: e.rating ? String(e.rating.toFixed ? e.rating.toFixed(1) : e.rating) : undefined
  };
}

// ---------- search with typo tolerance ----------
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = [];
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

async function search(type, q) {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) return { metas: [] };
  const items = (await loadIndex()).filter((e) => e.type === type);
  const text = words.join(' ');
  let hits = items.filter((e) => words.every((w) => e.full.indexOf(w) >= 0));
  if (hits.length < 5) {
    // typos: every word must be inside the title/year/genre text, or be one or two letters away from a title word
    const fuzzy = items.filter((e) => hits.indexOf(e) < 0 && words.every((w) =>
      e.full.indexOf(w) >= 0 || (w.length >= 4 && e.nameTokens.some((t) => lev(w, t, w.length >= 7 ? 2 : 1) <= (w.length >= 7 ? 2 : 1)))));
    hits = hits.concat(fuzzy);
  }
  hits.sort((a, b) =>
    (b.key === text) - (a.key === text) ||
    (b.key.indexOf(text) === 0) - (a.key.indexOf(text) === 0) ||
    (b.key.indexOf(text) >= 0) - (a.key.indexOf(text) >= 0) ||
    (b.year || '0').localeCompare(a.year || '0') ||
    a.name.localeCompare(b.name));
  return { metas: hits.slice(0, 60).map(toMeta) };
}

// ---------- smart rows ----------
let trendCache = {};
async function trending(type) {
  const kind = type === 'series' ? 'tv' : 'movie';
  const c = trendCache[kind];
  if (c && Date.now() - c.at < 6 * 3600 * 1000) return c.ids;
  const ids = [];
  for (let page = 1; page <= 5; page++) {
    try {
      const r = await fetch('https://api.themoviedb.org/3/trending/' + kind + '/week?api_key=' + TMDB_KEY + '&page=' + page);
      const j = await r.json();
      (j.results || []).forEach((x) => ids.push(x.id));
    } catch (e) {}
  }
  trendCache[kind] = { at: Date.now(), ids };
  return ids;
}

function collectionList(items) {
  const n = {};
  items.forEach((e) => { if (e.type === 'movie' && e.coll) n[e.coll] = (n[e.coll] || 0) + 1; });
  return Object.keys(n).filter((k) => n[k] >= 2).sort((a, b) => n[b] - n[a] || a.localeCompare(b)).slice(0, 120);
}

function genreList(items) {
  const n = {};
  items.forEach((e) => e.genres.forEach((g) => { n[g] = (n[g] || 0) + 1; }));
  return Object.keys(n).sort((a, b) => n[b] - n[a]).slice(0, 24);
}

async function smart(kind, type, extra) {
  let items = (await loadIndex()).filter((e) => e.type === type);
  if (extra.genre && kind !== 'coll') items = items.filter((e) => e.genres.indexOf(extra.genre) >= 0);
  const skip = parseInt(extra.skip || '0', 10) || 0;
  let list;
  if (kind === 'top') {
    list = items.filter((e) => e.rating > 0 && e.poster).sort((a, b) => b.rating - a.rating || (b.year || '0').localeCompare(a.year || '0'));
  } else if (kind === 'trend') {
    const ids = await trending(type);
    const byTid = {};
    items.forEach((e) => { if (e.tid) byTid[e.tid] = e; });
    list = ids.map((i) => byTid[i]).filter(Boolean);
  } else if (kind === 'top10') {   // Top 10 this week: TMDB's weekly trending order, only titles on our servers, rank in the name
    const ids = await trending(type);
    const byTid = {};
    items.forEach((e) => { if (e.tid && e.poster) byTid[e.tid] = e; });
    const ten = ids.map((i) => byTid[i]).filter(Boolean).slice(0, 10);
    return { metas: skip ? [] : ten.map((e, i) => { const m = toMeta(e); m.name = (i + 1) + '. ' + m.name; return m; }) };
  } else if (kind === 'pick') {
    const pool = items.filter((e) => e.poster);
    list = [];
    for (let i = 0; i < 40 && pool.length; i++) list.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  } else if (kind === 'coll') {   // franchises: films grouped by collection, optional collection name as "genre"
    list = items.filter((e) => e.coll && (!extra.genre || e.coll === extra.genre))
      .sort((a, b) => a.coll.localeCompare(b.coll) || (a.year || '0').localeCompare(b.year || '0'));
    return { metas: list.slice(skip, skip + PAGE).map((e) => { const m = toMeta(e); m.genres = [e.coll].concat(m.genres); return m; }) };
  } else if (kind === 'complete') {
    list = items.filter((e) => e.complete === 1).sort((a, b) => b.rating - a.rating || (b.year || '0').localeCompare(a.year || '0'));
  } else if (kind === 'quick') {   // Quick Watch: films of 60-100 minutes, rated 6.5+, newest first
    list = items.filter((e) => e.poster && e.runtime >= 60 && e.runtime <= 100 && e.rating >= 6.5)
      .sort((a, b) => (b.year || '0').localeCompare(a.year || '0') || b.rating - a.rating);
  } else if (kind === 'gems' || kind === 'binge') {
    // Hidden Gems: films rated 7.0-8.3 (the famous 8.4+ are in Top Rated), not trending, 3+ years old.
    // Binge-worthy: series rated 7.8+ (finished ones first). Both change order once a day.
    const hot = new Set(kind === 'gems' ? await trending(type) : []);
    const now = new Date().getFullYear();
    list = kind === 'gems'
      ? items.filter((e) => e.poster && e.rating >= 7 && e.rating < 8.4 && !hot.has(e.tid) && parseInt(e.year, 10) && parseInt(e.year, 10) <= now - 3)
      : items.filter((e) => e.poster && e.rating >= 7.8);
    const day = Math.floor(Date.now() / 86400000);
    const mix = (e) => { let h = day; for (const ch of String(e.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
    list.sort((a, b) => (kind === 'binge' ? (b.complete === 1) - (a.complete === 1) : 0) || mix(a) - mix(b));
  } else {   // all
    list = items.slice().sort((a, b) => (b.year || '0').localeCompare(a.year || '0') || a.name.localeCompare(b.name));
  }
  return { metas: list.slice(skip, skip + PAGE).map(toMeta) };
}

// ---------- subtitles from OpenSubtitles (needs the IMDb id, which comes from TMDB) ----------
const imdbCache = new Map();
async function imdbOf(type, tid) {
  const k = type + ':' + tid;
  if (imdbCache.has(k)) return imdbCache.get(k);
  let id = '';
  try {
    const r = await fetch('https://api.themoviedb.org/3/' + (type === 'series' ? 'tv' : 'movie') + '/' + tid + '/external_ids?api_key=' + TMDB_KEY);
    const j = await r.json();
    id = (j && j.imdb_id) || '';
  } catch (e) {}
  if (id) imdbCache.set(k, id);
  return id;
}

async function subtitles(type, rawId) {
  const parts = String(rawId).split('.');          // dm.<code>[.season.episode]
  const base = parts[0] + '.' + parts[1];
  const item = (await loadIndex()).find((e) => e.id === base);
  if (!item || !item.tid) return { subtitles: [] };
  const imdb = await imdbOf(type, item.tid);
  if (!imdb) return { subtitles: [] };
  const vid = type === 'series' && parts.length >= 4 ? imdb + ':' + parts[2] + ':' + parts[3] : imdb;
  try {
    const r = await fetch('https://opensubtitles-v3.strem.io/subtitles/' + type + '/' + vid + '.json');
    const j = await r.json();
    return { subtitles: ((j && j.subtitles) || []).slice(0, 30) };
  } catch (e) { return { subtitles: [] }; }
}

// ---------- live details that change over time (next episode of a running series) ----------
const liveCache = new Map();
async function liveText(tid) {
  const c = liveCache.get(tid);
  if (c && Date.now() - c.at < 6 * 3600 * 1000) return c.text;
  let text = '';
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch('https://api.themoviedb.org/3/tv/' + tid + '?api_key=' + TMDB_KEY, { signal: ctl.signal });
    clearTimeout(t);
    const j = await r.json();
    const day = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    if (j.next_episode_to_air && j.next_episode_to_air.air_date) {
      const n = j.next_episode_to_air;
      text = 'Next episode: S' + n.season_number + 'E' + n.episode_number + ' on ' + day(n.air_date) + '.';
    } else if (j.status === 'Returning Series') text = 'Returning series. The next episode date has not been announced.';
    else if (j.status === 'Ended' || j.status === 'Canceled') text = 'This series has ended.';
  } catch (e) {}
  liveCache.set(tid, { at: Date.now(), text });
  return text;
}

async function decorate(seg, j) {
  const items = await loadIndex();
  const byId = cache.byId;
  if (RPDB_KEY) {
    (j.metas || []).forEach((m) => { const it = byId.get(m.id); if (it && it.imdb) m.poster = posterOf(it); });
    if (j.meta) { const it = byId.get(j.meta.id); if (it && it.imdb) j.meta.poster = posterOf(it); }
  }
  if (seg[0] === 'meta' && seg[1] === 'series' && j.meta) {
    const it = byId.get(j.meta.id);
    if (it && it.tid) { const t = await liveText(it.tid); if (t) j.meta.description = (j.meta.description || '') + '\n\n' + t; }
  }
}

async function manifest() {
  const r = await fetch(PAGES + '/manifest.json');
  if (!r.ok) throw new Error('manifest.json not found (' + r.status + ')');
  const m = await r.json();
  let genres = [], colls = [];
  try { const all = await loadIndex(); genres = genreList(all); colls = collectionList(all); } catch (e) {}
  const skip = { name: 'skip', isRequired: false };
  const gen = genres.length ? [{ name: 'genre', options: genres, isRequired: false }, skip] : [skip];
  const mk = (id, name, extra) => ['movie', 'series'].map((t) => ({ type: t, id: 'dm-' + id + '-' + t, name, extra }));
  const old = m.catalogs || [];
  const isNew = (c) => /_new$/.test(c.id);
  m.catalogs = [{ type: 'movie', id: 'dm-top10-movie', name: 'Dhaka Top 10 Movies This Week', extra: [skip] },
    { type: 'series', id: 'dm-top10-series', name: 'Dhaka Top 10 Series This Week', extra: [skip] }]
    .concat(old.filter(isNew))
    .concat(mk('trend', 'Dhaka Trending', [skip]))
    .concat(mk('top', 'Dhaka Top Rated', gen))
    .concat(mk('pick', 'Dhaka Random Picks', []))
    .concat([{ type: 'movie', id: 'dm-coll-movie', name: 'Dhaka Franchises', extra: colls.length ? [{ name: 'genre', options: colls, isRequired: false }, skip] : [skip] }])
    .concat([{ type: 'series', id: 'dm-complete-series', name: 'Dhaka Complete Series', extra: [skip] }])
    .concat([{ type: 'movie', id: 'dm-quick-movie', name: 'Dhaka Quick Watch', extra: gen }])
    .concat([{ type: 'movie', id: 'dm-gems-movie', name: 'Dhaka Hidden Gems', extra: gen }])
    .concat([{ type: 'series', id: 'dm-binge-series', name: 'Dhaka Binge-worthy', extra: gen }])
    .concat(old.filter((c) => !isNew(c)))
    .concat(mk('all', 'Dhaka All', gen))
    .concat([
      { type: 'movie', id: 'dm-search-movie', name: 'Dhaka Search', extra: [{ name: 'search', isRequired: true }] },
      { type: 'series', id: 'dm-search-series', name: 'Dhaka Search', extra: [{ name: 'search', isRequired: true }] }
    ]);
  // no Live TV rows (live TV lives in the owner's ISP TV app); LIVE_ROWS=1 brings them back
  if (process.env.LIVE_ROWS !== '1') {
    m.catalogs = m.catalogs.filter((c) => c.type !== 'tv');
    m.types = (m.types || []).filter((x) => x !== 'tv');
    m.idPrefixes = (m.idPrefixes || []).filter((x) => x !== 'dmtv.');
  }
  // links for Dhaka Movie cards (dm.) and for IMDb titles (tt, Nuvio's own pages): addon links sit above plugins
  m.resources = ['catalog', 'meta', { name: 'stream', types: ['movie', 'series'], idPrefixes: ['dm.', 'tt'] }, 'subtitles'];
  m.version = '3.11.0';
  m.description = 'Every movie and series on your ISP and BDIX servers, with search, trending, top rated and genres.';
  return m;
}

// ---------- links that fit the viewer's network ----------
// The phone's scan writes data/networks.json: for each network (ISP, by ipinfo "AS… name"), the servers that
// answered there. The device asking for links is on some network too (its address → its ISP), so only the
// servers that answer on THAT network are shown. Unknown network: all links.
const NETS_URL = process.env.NETS_URL || 'https://raw.githubusercontent.com/majed6222/isp-nuvio/main/data/networks.json';
let netsCache = { at: 0, data: {} };
const ipNet = new Map();
async function loadNets() {
  if (Date.now() - netsCache.at < 5 * 60000) return netsCache.data;
  try { const r = await fetch(NETS_URL); if (r.ok) netsCache = { at: Date.now(), data: await r.json() }; } catch (e) {}
  return netsCache.data;
}
async function viewerNet(req) {
  const ip = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || '').split(',')[0].trim();
  if (!ip) return null;
  let org = ipNet.get(ip);
  if (!org || Date.now() - org.at > 6 * 3600000) {
    let txt = '';
    try { const r = await fetch('https://ipinfo.io/' + encodeURIComponent(ip) + '/org'); if (r.ok) txt = (await r.text()).trim(); } catch (e) {}
    // ipinfo can answer 429 (rate limit): ipwho.is (no key) gives the same AS number
    if (!/^AS\d+/i.test(txt)) { try { const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip) + '?fields=connection'); const j = r.ok ? await r.json() : null; if (j && j.connection && j.connection.asn) txt = 'AS' + j.connection.asn + ' ' + (j.connection.org || j.connection.isp || ''); } catch (e) {} }
    org = { at: Date.now(), txt };
    ipNet.set(ip, org);
  }
  const asn = (org.txt.match(/^AS\d+/i) || [''])[0].toUpperCase();
  if (!asn) return null;
  const nets = await loadNets();
  const key = Object.keys(nets).find((k) => k.split(' ')[0].toUpperCase() === asn);
  if (!key || Date.now() - (nets[key].at || 0) > 30 * 24 * 3600000) return null;
  return { name: key, hashed: !!nets[key].hashed, hosts: new Set((nets[key].hosts || []).map((h) => String(h).toLowerCase())) };
}
const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch (e) { return ''; } };
// networks.json keeps hosts as sha256 fingerprints (first 16 hex), not as addresses
const hostHash = (h) => require('crypto').createHash('sha256').update(h).digest('hex').slice(0, 16);
const onNet = (net, u) => { const h = hostOf(u); return !!h && net.hosts.has(net.hashed ? hostHash(h) : h); };
const tidCache = new Map();
async function tidOf(kind, base) {
  if (/^tt\d+$/i.test(base)) {
    const k = kind + base;
    if (tidCache.has(k)) return tidCache.get(k);
    let tid = 0;
    try {
      const f = await (await fetch('https://api.themoviedb.org/3/find/' + base + '?external_source=imdb_id&api_key=' + TMDB_KEY)).json();
      const hit = (kind === 'tv' ? f.tv_results : f.movie_results) || [];
      tid = hit[0] ? hit[0].id : 0;
    } catch (e) {}
    tidCache.set(k, tid);
    return tid;
  }
  await loadIndex();
  const e = cache.byId.get(base);
  return e && e.tid ? e.tid : 0;
}
// every server's links for a card (dm. or tt): the TMDB links file, else the card's own stream page
async function allLinks(type, id) {
  const [base, s, ep] = String(id).split(':');
  const kind = type === 'series' ? 'tv' : 'movie';
  const tid = await tidOf(kind, base);
  if (tid) {
    const r = await fetch(PAGES + '/links/' + kind + '/' + tid + '.json');
    if (r.ok) {
      const j = await r.json();
      const list = kind === 'tv' ? ((j.episodes || {})[s + ':' + ep] || []) : (j.streams || []);
      if (list.length) return list;
    }
  }
  if (!/^dm\./.test(base)) return [];
  for (const name of kind === 'tv' ? [base + '.' + s + '.' + ep, id] : [base]) {
    const r = await fetch(PAGES + '/stream/' + type + '/' + encodeURIComponent(name) + '.json');
    if (r.ok) { const j = await r.json(); if ((j.streams || []).length) return j.streams; }
  }
  return [];
}

// the same file on both servers (or twice on one) is shown once: same quality, size and audio = same link.
// The list is already ordered Dhaka Movie first, so its link is the one kept.
// short clips are not the film: "sample" / "trailer" / "teaser" files, or under 15 MB (3 MB for an episode);
// dropped only when a real file is left
function isClip(st, type) {
  const f = String(st.title || '').split('\n')[0].toLowerCase();
  if (/(?:^|[^a-z])(sample|trailer|teaser)(?:[^a-z]|$)/.test(f)) return true;
  const m = String(st.name || '').match(/(\d+(?:\.\d+)?)\s*(MB|GB)\b/i);
  const mb = m ? parseFloat(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 : 1) : 0;
  return mb > 0 && mb < (type === 'series' ? 3 : 15);
}
function dedupeStreams(list, type) {
  const full = list.filter((st) => !isClip(st, type));
  if (full.length) list = full;
  const seen = new Set();
  return list.filter((st) => {
    const lines = String(st.name || '').split('\n').map((x) => x.trim());
    let key = lines.length >= 3 ? lines.slice(1).join('|').replace(/\s*\(per name\)/g, '').toLowerCase() : '';
    if (!key || !/\d/.test(lines[1] || '')) {
      key = 'f:' + String(st.title || '').split('\n')[0].toLowerCase().replace(/\.(mkv|mp4|avi|webm|ts|mov)$/, '').replace(/[ ._-]*justnirob$/, '').replace(/[^a-z0-9]+/g, '');
    }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseExtra(s) {
  const o = {};
  String(s || '').replace(/\.json$/, '').split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) {
      let v = kv.slice(i + 1).replace(/\+/g, ' ');
      try { v = decodeURIComponent(v); } catch (e) {}
      o[kv.slice(0, i)] = v;
    }
  });
  return o;
}

module.exports = async (req, res) => {
  const send = (code, body, cacheSeconds) => {
    res.statusCode = code;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Cache-Control', cacheSeconds ? 'public, s-maxage=' + cacheSeconds + ', max-age=' + Math.min(cacheSeconds, 300) : 'no-store');
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  try {
    if (req.method === 'OPTIONS') return send(204, '');
    let p = req.query && req.query.p;
    if (Array.isArray(p)) p = p.join('/');
    if (p === undefined) {
      const u = new URL(String(req.url || '/'), 'http://x');
      p = u.searchParams.get('p');
      if (p === null) p = u.pathname.replace(/^\/api\/addon/, '').replace(/^\/dm(?=\/|$)/, '');
    }
    p = '/' + String(p).replace(/^\/+/, '');
    p = p.replace(/\.json$/, '');
    if (p === '/' || p === '') return send(200, { ok: true, message: 'Dhaka Movie addon is running. Add /dm/manifest.json in Nuvio.' });
    if (p === '/manifest') return send(200, await manifest(), 300);

    const seg = p.split('/').filter(Boolean);
    if (seg[0] === 'catalog') {
      const extra = parseExtra(seg.slice(3).join('/'));
      if (/^dm-search-/.test(seg[2] || '')) return send(200, await search(seg[1], extra.search || ''), 60);
      const m = /^dm-(top10|top|trend|pick|all|coll|complete|quick|gems|binge)-(movie|series)$/.exec(seg[2] || '');
      if (m) return send(200, await smart(m[1], seg[1], extra), m[1] === 'pick' ? 0 : (m[1] === 'gems' || m[1] === 'binge') ? 3600 : 600);
    }
    // copies of the plugin's link files, for networks where github.io (or TMDB) does not open on the device
    if (seg[0] === 'servers') { const r = await fetch(PAGES + '/servers.json'); return r.ok ? send(200, await r.text(), 600) : send(404, { error: 'not found' }); }
    if (seg[0] === 'links' && /^(movie|tv)$/.test(seg[1] || '')) {
      let id = String(seg[2] || '');
      if (/^tt\d+$/i.test(id)) {
        try {
          const f = await (await fetch('https://api.themoviedb.org/3/find/' + id + '?external_source=imdb_id&api_key=' + TMDB_KEY)).json();
          const hit = (seg[1] === 'tv' ? f.tv_results : f.movie_results) || [];
          id = hit[0] ? String(hit[0].id) : '';
        } catch (e) { id = ''; }
      }
      // a Dhaka Movie card (dm.…): its TMDB id gives every server's links; without one, this card's own links
      if (/^dm\./.test(id)) {
        await loadIndex();
        const e = cache.byId.get(id);
        if (e && e.tid) {
          const r = await fetch(PAGES + '/links/' + seg[1] + '/' + e.tid + '.json');
          if (r.ok) return send(200, await r.text(), 600);
        }
        const q = new URL(String(req.url || '/'), 'http://x').searchParams;
        const s = parseInt(q.get('s') || (req.query && req.query.s) || '', 10), ep = parseInt(q.get('e') || (req.query && req.query.e) || '', 10);
        const file = seg[1] === 'tv' ? 'stream/series/' + encodeURIComponent(id) + '.' + s + '.' + ep + '.json' : 'stream/movie/' + encodeURIComponent(id) + '.json';
        if (seg[1] === 'tv' && !(s >= 0 && ep >= 0)) return send(404, { error: 'season and episode needed' });
        const r = await fetch(PAGES + '/' + file);
        if (!r.ok) return send(404, { error: 'not found' });
        const streams = ((await r.json()).streams || []);
        return send(200, seg[1] === 'tv' ? { episodes: { [s + ':' + ep]: streams } } : { streams }, 600);
      }
      if (!/^\d+$/.test(id)) return send(404, { error: 'not found' });
      const r = await fetch(PAGES + '/links/' + seg[1] + '/' + id + '.json');
      return r.ok ? send(200, await r.text(), 600) : send(404, { error: 'not found' });
    }
    if (seg[0] === 'subtitles') return send(200, await subtitles(seg[1], (seg[2] || '').replace(/\.json$/, '')), 86400);
    // everything else is a ready-made file on GitHub Pages
    // titles that the ISP Server plugin covers: the plugin shows only servers that answer on your network,
    // so the addon gives no links for them (no dead links, no doubles). Others keep the addon's links.
    // links for dm. and tt cards: every server's links, then only the servers that answer on the viewer's network
    if (seg[0] === 'stream' && /^(dm\.|tt\d)/.test(seg[2] || '') && process.env.ADDON_STREAMS !== 'plain') {
      let id = String(seg[2]); try { id = decodeURIComponent(id); } catch (e) {}
      let list = [], net = null;
      try { [list, net] = await Promise.all([allLinks(seg[1], id), viewerNet(req)]); } catch (e) {}
      list.forEach((x) => { if (/^ISP Server\b/.test(x.name || '') && /dhakamovie\.com/i.test(x.url || '')) x.name = x.name.replace(/^ISP Server/, 'Dhaka Movie'); });
      if (net) {
        const ok = list.filter((x) => onNet(net, x.url));
        // nothing from a server that answered at the last scan: still show the others (a server can be back by
        // now), marked so it is clear they may not play on this network
        list = ok.length ? ok : list.map((x) => Object.assign({}, x, {
          name: '⚠ ' + String(x.name || ''),
          title: (x.title ? x.title + '\n' : '') + 'This server did not answer on ' + net.name.replace(/^AS\d+\s*/, '') + ' at the last scan: may not play.'
        }));
      }
      if (!net && list.length) list = list.map((x) => Object.assign({}, x, {
        title: (x.title ? x.title + '\n' : '') + 'Your network has not been scanned yet: this server is not checked here.'
      }));
      list = dedupeStreams(list, seg[1]);
      return send(200, { streams: list }, 0);   // depends on the viewer's network: never shared
    }
    if (seg[0] === 'stream' && process.env.ADDON_STREAMS === 'plugin') {
      try {
        await loadIndex();
        const sid = String(seg[2] || '').replace(/\.json$/, '').split('.').slice(0, 2).join('.');
        const e = cache.byId && cache.byId.get(sid);
        if (e && e.tid) {
          const lr = await fetch(PAGES + '/links/' + (seg[1] === 'series' ? 'tv' : 'movie') + '/' + e.tid + '.json', { method: 'HEAD' });
          if (lr.ok) return send(200, { streams: [] }, 600);
        }
      } catch (err) {}
    }
    if (['catalog', 'meta', 'stream'].indexOf(seg[0]) >= 0) {
      const url = PAGES + '/' + seg.map((x) => { let d = x; try { d = decodeURIComponent(x); } catch (e) {} return encodeURIComponent(d); }).join('/') + '.json';
      const r = await fetch(url);
      if (r.status === 404) {
        return send(200, seg[0] === 'catalog' ? { metas: [] } : seg[0] === 'meta' ? { meta: null } : { streams: [] }, 60);
      }
      let body = await r.text();
      if (seg[0] === 'catalog' && process.env.CARD_IDS !== 'dm') {
        try {
          await loadIndex();
          const j = JSON.parse(body);
          (j.metas || []).forEach((m) => { const e = cache.byId && cache.byId.get(m.id); if (e) m.id = cardId(e); });
          body = JSON.stringify(j);
        } catch (e) {}
      }
      if (seg[0] === 'stream') {
        try {
          const j = JSON.parse(body);
          // old pages call server1.dhakamovie.com "ISP Server": name the server, so it is clear which one does not open
          (j.streams || []).forEach((s) => { if (/^ISP Server\b/.test(s.name || '') && /dhakamovie\.com/i.test(s.url || '')) s.name = s.name.replace(/^ISP Server/, 'Dhaka Movie'); });
          j.streams = dedupeStreams(j.streams || [], seg[1]); body = JSON.stringify(j);
        } catch (e) {}
      }
      if (RPDB_KEY || (seg[0] === 'meta' && seg[1] === 'series')) {
        try { const j = JSON.parse(body); await decorate(seg, j); body = JSON.stringify(j); } catch (e) {}
      }
      return send(200, body, seg[0] === 'meta' && seg[1] === 'series' ? 600 : 3600);
    }
    send(404, { error: 'not found' });
  } catch (e) {
    send(500, { error: String(e && e.message ? e.message : e) });
  }
};
