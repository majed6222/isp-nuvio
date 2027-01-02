// Dhaka Movie addon for Nuvio (Stremio-style addon).
// Runs on YOUR phone (Termux) because the server only opens on your ISP network.
// It reads the folder lists of server1.dhakamovie.com, builds a catalog of every movie and series,
// and serves them to Nuvio with direct stream links. No passwords, no other sources.
//
// Start:  node dhaka-addon.js
// Add in Nuvio (Addons):  http://127.0.0.1:7000/manifest.json   (on the TV use the phone's Wi-Fi IP instead of 127.0.0.1)

const http = require('http');
const fs = require('fs');
const path = require('path');
// CLOUD=1: running on GitHub's servers, where the BDIX servers cannot be reached: only data the phone sent is used
const CLOUD = process.env.CLOUD === '1';

const CFG = {
  base: process.env.BASE || 'http://server1.dhakamovie.com/',
  movies: process.env.MOVIES || 'Movies/',
  series: process.env.SERIES || 'Tv_Shows/',
  port: parseInt(process.env.PORT || '7000', 10),
  tmdbKey: process.env.TMDB_KEY || '18c5a939865f2d093d1bcda9b234b58b', // used only for posters and descriptions; '' to turn off
  indexFile: process.env.INDEX_FILE || path.join(__dirname, 'dhaka-index.json'),
  parallel: parseInt(process.env.PARALLEL || '16', 10),          // folder pages read at the same time
  maxDepth: 6,          // how many folders deep to look
  pageSize: 100,        // titles per catalog page
  refreshHours: 24      // rebuild the list when the saved one is older than this
};

// extra servers shown together with Dhaka Movie (same addon). FS10=0 turns the 146.196.48.10 server off.
const FS10 = {
  on: process.env.FS10 !== '0',
  label: 'Taltola FTP',
  files: process.env.FS10_FILES || 'http://146.196.48.10/FILE--SERVER/',
  diskPrefix: '/var/www/html/FILE--SERVER/',
  emby: process.env.FS10_EMBY || 'http://146.196.48.9/emby',
  embyUser: 'Taltola.Net',          // the public no-password user its login page offers
  // series folders (Emby only lists movies)
  seriesRoots: [
    { base: 'FTP-2/', cats: ['Awards & TV Shows'] },
    { base: 'FTP-2/Bangla%20Collection/BANGLA/', cats: ['Web Series'] }
  ],
  // folder on that server -> row in Nuvio (same rows as Dhaka Movie where it fits)
  catMap: {
    'ANIMATION': 'Animation', 'English Movies': 'Hollywood', 'Hindi Movies': 'Bollywood', 'South Indian Movies': 'South_Indian',
    'Bangla Collection': 'Indian_Bangla', 'Foreign Language Movies': 'Others_Language',
    'Awards & TV Shows': 'TV_Shows', 'Web Series': 'Bangla_Web_Series'
  }
};
const SRC_LABEL = { dm: 'Dhaka Movie', fs10: FS10.label };
const SRC_NAMES = {};   // auto-found servers: key -> address
const srcOf = (e) => (e && e.src) || 'dm';
// titles that get their own card: not a copy of another title, and (for auto-found servers) matched to TMDB
const shown = (e) => !e.dup && !e.hide;

const SUB_RE = /\.(srt|vtt)(\?.*)?$/i;
const IMG_RE = /\.(jpe?g|png|webp)(\?.*)?$/i;
const VIDEO_RE = /\.(mkv|mp4|avi|webm|m3u8|ts|mov)(\?.*)?$/i;
const SEASON_DIR = /^(season|series|s)[ ._-]*0*\d+/i;

let index = [];            // all titles
let byId = {};
let state = { crawling: false, pages: 0, posters: 0, started: 0, finished: 0, error: '' };
const listCache = new Map();   // url -> { dirs, files }
const showCache = new Map();   // show id -> episodes
const sizeOf = new Map();      // video url -> bytes (when the folder page shows sizes)

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// very long addresses would make file names too long for the phone, so those get a short fixed code instead
const enc = (url) => {
  const b = 'dm.' + Buffer.from(url).toString('base64url');
  return b.length <= 220 ? b : 'dm.h' + require('crypto').createHash('sha256').update(url).digest('hex').slice(0, 40);
};
function dec(id) {
  try { return Buffer.from(String(id).replace(/^dm\./, ''), 'base64url').toString(); } catch (e) { return ''; }
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }
function lastSeg(u) { return safeDecode(u.split('?')[0].split('/').filter(Boolean).pop() || ''); }

// every request has a hard time limit that also covers reading the answer: a server that sends the start of
// an answer and then stops sending used to make the whole run wait forever
// hosts this project must never contact (owner's rule): exact host or any subdomain of it.
// Checked on EVERY request (redirects too) and on every saved title, so a list or a link cannot bring them back.
const DENY_HOSTS = ['come2speed.com'];
const deniedHost = (u) => {
  let h = ''; try { h = new URL(String(u)).hostname.toLowerCase().replace(/\.$/, ''); } catch (e) { return false; }
  return DENY_HOSTS.some((d) => h === d || h.endsWith('.' + d));
};
const _fetch = global.fetch;
global.fetch = async (url, opt) => {
  opt = opt || {};
  if (deniedHost(url)) throw new Error('blocked host');
  if (opt.redirect === undefined) {
    // follow redirects by hand so a redirect to a blocked host is refused too
    let u = String(url);
    for (let hop = 0; hop < 5; hop++) {
      const r = await guardedFetch(u, Object.assign({}, opt, { redirect: 'manual' }));
      const loc = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!loc) return r;
      u = new URL(loc, u).href;
      if (deniedHost(u)) throw new Error('blocked host');
    }
    throw new Error('too many redirects');
  }
  return guardedFetch(url, opt);
};
function guardedFetch(url, opt) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), opt.hardMs || 120000);
  if (t.unref) t.unref();
  if (opt.signal) { if (opt.signal.aborted) ctl.abort(); else opt.signal.addEventListener('abort', () => ctl.abort(), { once: true }); }
  return _fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
}
// Termux asks Google's DNS (8.8.8.8); Android apps ask the router / ISP DNS, which also knows the ISP's local names
// (jatrapala.com plays in its app but did not resolve in Termux). When a name is not found, ask the router / ISP DNS.
async function installLocalDns() {
  if (CLOUD) return;
  const dns = require('dns');
  const sym = Symbol.for('undici.globalDispatcher.1');
  try { await _fetch('http://127.0.0.1:9/'); } catch (e) {}   // makes Node create its connection pool
  const Agent = globalThis[sym] && globalThis[sym].constructor;
  if (!Agent) return;
  let local = [];
  try { local = (require('child_process').execSync('ip route 2>/dev/null; getprop net.dns1 2>/dev/null; getprop net.dns2 2>/dev/null', { timeout: 4000 }).toString().match(/\b(?:10|172|192)\.\d+\.\d+\.\d+\b/g) || []); } catch (e) {}
  local = Array.from(new Set(local.filter((ip) => !/\.0$/.test(ip)).concat(['192.168.0.1', '192.168.1.1', '192.168.10.1', '10.0.0.1'])));
  const cache = new Map();
  const viaLocal = async (host) => {
    if (cache.has(host)) return cache.get(host);
    let ip = '';
    // the first DNS that answers at all (even "no such name") is the router's: use only that one from then on
    for (const d of local) {
      try { const R = new dns.promises.Resolver({ timeout: 2000, tries: 1 }); R.setServers([d]); ip = (await R.resolve4(host))[0]; local = [d]; break; }
      catch (e) { if (/ENOTFOUND|ENODATA/.test(e.code || '')) { local = [d]; break; } }
    }
    cache.set(host, ip);
    return ip;
  };
  const before = globalThis[sym];
  let agent;
  try { agent = new Agent({ connect: { lookup: (host, opts, cb) => {
    dns.lookup(host, opts, (err, addr, fam) => {
      if (!err || !/ENOTFOUND|EAI_AGAIN|ESERVFAIL/.test(err.code || '')) return cb(err, addr, fam);
      viaLocal(host).then((ip) => {
        if (!ip) return cb(err);
        state.localDns = (state.localDns || 0) + 1;
        return opts && opts.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4);
      });
    });
  } } }); } catch (e) { return; }
  // only keep it when it really works on this Node (some versions build it differently): else stay as before
  if (!agent || typeof agent.dispatch !== 'function') return;
  globalThis[sym] = agent;
  try { await _fetch('http://127.0.0.1:9/'); } catch (e) {
    if (/dispatch|InvalidArgument/i.test(String(e && (e.message + ' ' + (e.cause && e.cause.message))))) { globalThis[sym] = before; console.log('Local DNS fallback not available on this phone.'); }
  }
}
async function getText(url) {
  for (let i = 0; i < 2; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 15000);
      try {
        const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
        state.pages++;
        if (!r.ok) return null;
        return await r.text();       // the time limit also covers the page itself (some servers stop half way)
      } finally { clearTimeout(t); }
    } catch (e) { state.error = String(e.message || e); await sleep(300); }
  }
  return null;
}

// read one folder page -> { dirs:[{name,url}], files:[{name,url}] }
async function list(url) {
  if (listCache.has(url)) return listCache.get(url);
  const html = await getText(url);
  const out = { dirs: [], files: [], subs: [], imgs: [] };
  if (!html) return out;
  const seen = new Set();
  const re = /<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    let href = (m[1] !== undefined ? m[1] : m[2] || '').trim()
      .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (!href || href[0] === '#' || href[0] === '?' || href === '../' || href === '/') continue;
    let full;
    try { full = new URL(href, url).href; } catch (e) { continue; }
    if (!full.startsWith(url) || full === url || seen.has(full)) continue;   // only children of this folder
    seen.add(full);
    const name = lastSeg(full);
    if (/\/$/.test(full.split('?')[0])) out.dirs.push({ name, url: full });
    else if (VIDEO_RE.test(full)) {
      out.files.push({ name, url: full });
      // size shown on the folder page after the date, e.g. "12-Nov-2026 10:30  1503238553" or "... 1.4G"
      const tail = html.slice(m.index + m[0].length, m.index + m[0].length + 300).split(/<a\s|\n|<\/tr>/i)[0]
        .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim();
      const sm = tail.match(/\d\d:\d\d(?::\d\d)?\s+(\d+(?:\.\d+)?)\s*([KMGT]?)i?B?\s*$/i);
      if (sm) sizeOf.set(full, Math.round(parseFloat(sm[1]) * ({ '': 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 })[sm[2].toUpperCase()]));
    } else if (SUB_RE.test(full)) out.subs.push({ name, url: full });
    else if (IMG_RE.test(full)) out.imgs.push({ name, url: full });
  }
  if (!out.dirs.length && !out.files.length && /h5ai/i.test(html)) await h5aiList(url, out);
  if (listCache.size > 3000) listCache.clear();
  listCache.set(url, out);
  return out;
}
// h5ai folder pages (common on BDIX servers) are drawn by JavaScript: ask h5ai's own API instead
async function h5aiList(url, out) {
  try {
    const u = new URL(url);
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(u.origin + u.pathname + '?', { method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ action: 'get', items: { href: u.pathname, what: 1 } }) });
    const j = await r.json().finally(() => clearTimeout(t));
    (j.items || []).forEach((it) => {
      if (!it || !it.href) return;
      const href = /%[0-9a-f]{2}/i.test(it.href) ? it.href : encodeURI(it.href);
      let full; try { full = new URL(href, u.origin).href; } catch (e) { return; }
      const base = u.origin + u.pathname;
      if (!full.startsWith(base) || full === base) return;
      const rest = full.slice(base.length).replace(/\/$/, '');
      if (!rest || rest.indexOf('/') >= 0) return;            // only direct children
      const name = lastSeg(full);
      if (/\/$/.test(full)) out.dirs.push({ name, url: full });
      else if (VIDEO_RE.test(full)) { out.files.push({ name, url: full }); if (typeof it.size === 'number' && it.size > 0) sizeOf.set(full, it.size); }
      else if (SUB_RE.test(full)) out.subs.push({ name, url: full });
    });
  } catch (e) {}
}

// download-site / uploader watermarks in file names ("[KatmovieHD]", "www.vegamovies.nl", "Join @telegram")
const SITE_TAGS = /movielinkbd|\bmlbd\b|vegamovies|hdhub4u|katmovie ?hd|mkvcinemas|mkvmoviespoint|moviesmod|bollyflix|psarips|\byts(?:\.[a-z]{2,3})?\b|rarbg|ftpbd|circleftp|dhakaftp|samftp|samonline|cyberftp|toonworld4all|rareanimes|tamilrockers|tamilblasters|filmyzilla|filmywap|moviesverse|9xmovies|worldfree4u|khatrimaza|skymovieshd|hdmovies4u|mkvking|pahe(?:\.(?:in|ph|li))?|justnirob|ganool|pirates?bay/i;
function dropSiteTags(s) {
  s = String(s);
  // a bracket / brace / parenthesis holding a site name or a "join / visit / telegram" note
  s = s.replace(/[\[({][^\])}]{0,60}[\])}]/g, (m) => (SITE_TAGS.test(m) || /join|visit|follow|telegram|t\.me|@|downloaded from|download from|www\.|\.(com|net|org|in|me|cc|nl|ws|to|lol)\b/i.test(m) ? ' ' : m));
  // "www.site.xx - ", "Downloaded from site", "Join @channel"
  s = s.replace(/\bwww\.[^\s]+\s*-?\s*/ig, ' ').replace(/\b(downloaded|download) from\s+\S+/ig, ' ').replace(/\b(join|follow|visit)\s+@?\S+/ig, (m) => (/[@.]|telegram|channel/i.test(m) ? ' ' : m));
  s = s.replace(new RegExp('(^|[\\s._-])(' + SITE_TAGS.source + ')(?=$|[\\s._-])', 'ig'), ' ');
  return s.replace(/\s+/g, ' ').trim() || String(s);
}
// streaming-platform and "web series" words that are not part of a title
const OTT_TAGS = /\b(hoichoi(?:\s+(?:originals?|com(?:edy)?|exclusive))?|addatimes|paanch ?phoron|klikk|zee ?5|sony ?liv|mx ?player|alt ?balaji|ullu|voot|disney\+? ?hotstar|hotstar|netflix|amazon(?: prime)?|prime video|jio ?cinema|aha|binge|chorki|bongo(?:bd)?|bioscope|deepto play|toffee|iscreen|cinematic|sunnxt|eros ?now)\b/i;
function dropOttTags(s) {
  s = String(s);
  // "Name – Bengali Series – Platform – 720p": the name is the first part
  const parts = s.split(/\s+[\u2013\u2014–—]\s+|\s+-\s+(?=(?:bengali|bangla|hindi|web|series|hoichoi|addatimes|paanch|klikk|zee|complete|season|s\d))/i);
  if (parts.length > 1 && parts[0].trim().length >= 2) s = parts[0];
  s = s.replace(/[\[(][^\])]*(hoichoi|addatimes|web ?series|bengali (?:web )?series|bengali movie|complete|all episodes)[^\])]*[\])]/ig, ' ');
  s = s.replace(new RegExp(OTT_TAGS.source + '.*$', 'i'), (m, a, off) => (off > 1 ? ' ' : m));
  s = s.replace(/\b(bengali|bangla|hindi)\s+(web\s+)?(series|movie|film|drama)\b.*$/i, ' ');
  s = s.replace(/\b(web\s*series|complete(?:\s+series)?|all\s+episodes|full\s+season)\b/ig, ' ');
  s = s.replace(/\s+S(?:eason)?\s*0?\d{1,2}(?:\s*E\d{1,3})?\b/i, ' ');
  s = s.replace(/\[\s*(?:19|20)\d\d\s*\]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}
function cleanName(raw) {
  let s = dropOttTags(dropSiteTags(safeDecode(raw))).replace(/\.(mkv|mp4|avi|webm|m3u8|ts|mov)$/i, '');
  s = s.replace(/(\b\d)\.(\d\b)(?!\s*(?:ch|channel))/g, '$1\u2024$2');   // "Koli 2.0", "Drishyam 2.0" keep their dot
  s = s.replace(/\(\s*(?:TV[ -]?Series|Series|Movie)?[ -]*(?:19|20)\d\d[^)]*\)/ig, ' ');
  s = s.replace(/[._]+/g, ' ').replace(/-{2,}/g, ' ').replace(/\s-\s/g, ' - ');
  s = s.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  { const t = s.replace(/\s+(?:2160p|1080p|720p|480p|4k|hdcam|hdts|camrip|dvdscr|predvd|hdrip|webrip|web ?dl|bluray|brrip|bdrip|hevc|x264|x265|rip)\b.*$/i, '').trim(); if (t.length >= 2) s = t; }
  // a year stuck on the end of the folder name ("... Unit 1999") is shown separately
  const m = s.match(/^(.+\s)((?:19|20)\d\d)$/);
  if (m && +m[2] <= new Date().getFullYear() && m[1].trim().split(' ').length > 1) s = m[1].trim();
  return s.replace(/\u2024/g, '.');
}
// names Emby could not identify are raw file names: drop site / group tags, "CD1", "~" and such
function tidyName(raw) {
  let n = String(raw || '');
  for (let k = 0; k < 3; k++) n = n.replace(/^\s*[\[({](?:\d{4}|[^\])}]*(?:www|\.com|\.net|\.org|\.in\b|\.cc|torrent|project|bt|samaple|sample)[^\])}]*)[\])}]\s*/i, '');
  n = n.replace(/\bwww\.[^\s]+/ig, ' ').replace(/[~_]+/g, ' ').replace(/\b(?:cd|part|disc)\s*0*\d\b\s*$/i, ' ');
  n = cleanName(n);
  return n || String(raw || '');
}
function yearOf(raw) {
  const m = safeDecode(raw).match(/(?:^|[^0-9])((?:19|20)\d\d)(?![0-9])(?!.*(?:19|20)\d\d(?![0-9]))/);
  return m ? m[1] : '';
}
function quality(t) {
  const m = String(t).match(/2160p|4k|1080p|720p|480p/i);
  return m ? m[0].toLowerCase() : '';
}

// ---------- crawl everything into the index ----------
async function crawlRoot(type, rootPath, add, known, opt) {
  opt = opt || {};
  const root = new URL(rootPath, opt.base || CFG.base).href;
  const queue = [{ url: root, depth: 0, cat: '', name: '' }];
  async function worker() {
    while (queue.length) {
      const job = queue.shift();
      const { dirs, files } = await list(job.url);
      // category / year / year-range folders only hold other folders; anything else with videos is a title
      const container = job.depth <= 1 || /^(19|20)\d\d$/.test(job.name) || /^(19|20)\d\d\s*[-_ ]+\s*((19|20)\d\d|\D+)$/.test(job.name);
      const isTitleFolder =
        job.depth > 0 && !container &&
        (files.length > 0 || (type === 'series' && dirs.some((d) => SEASON_DIR.test(d.name))));
      if (isTitleFolder) {
        add(type, job.url, job.cat, false, files, opt.extra);
        continue;
      }
      // loose video files sitting in a year / category folder: each file is a title
      for (const f of files) add(type, f.url, job.cat, true, null, opt.extra);
      if (job.depth >= CFG.maxDepth) continue;
      for (const d of dirs) {
        if (job.depth === 0 && opt.cats && opt.cats.indexOf(d.name) < 0) continue;
        // update mode: a folder that is already a known title is not opened again
        const k = known && known[enc(d.url)];
        if (k && !k.isFile && k.type === type && job.depth > 0) { add(type, d.url, job.cat, false, k.files && k.files.map((f) => ({ name: f.file, url: f.url, size: f.size })), opt.extra); continue; }
        queue.push({ url: d.url, depth: job.depth + 1, cat: job.depth === 0 ? d.name : job.cat, name: d.name });
      }
    }
  }
  // the queue can be empty for a moment while others work, so run workers in rounds
  while (true) {
    await Promise.all(Array.from({ length: CFG.parallel }, worker));
    if (!queue.length) break;
  }
}

// ---------- posters ----------
const ROMAN = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' };
const normT = (t) => String(t || '').toLowerCase().replace(/['\u2019`]/g, '').replace(/&/g, ' ').replace(/[^a-z0-9]+/g, ' ')
  .split(' ').filter((w) => w && w !== 'and' && w !== 'the').map((w) => ROMAN[w] || w).join(' ');
const TAGS = /\b(2160p|1080p|720p|480p|360p|4k|uhd|hdr|bluray|blu-ray|brrip|bdrip|webrip|web[ -]?dl|hdrip|hdtv|dvdrip|dvdscr|hdcam|hdts|hdtc|camrip|cam|predvd|pre-dvd|hq|rip|x264|x265|hevc|h264|h265|10bit|dual|multi|audio|dubbed|esubs?|subs?|amzn|nf|complete|season|uncut|unrated|proper|repack|extended|remastered|imax|directors?|director's|final cut|theatrical|dc)\b.*$/i;

function searchName(e) {
  let n = String(e.name || '')
    // site words around the real name: "Watch X Movie online with English sub KissAsian", "X A K A Y", "X 202"
    .replace(/^\s*watch\s+/i, '').replace(/\s+(full\s+)?(movie\s+)?online\b.*$/i, '').replace(/\s+with\s+english\s+sub.*$/i, '')
    .replace(/\b(kissasian|dramacool|540p|576p)\b.*$/i, '').replace(/\s+a\s*\.?\s*k\s*\.?\s*a\b.*$/i, '').replace(/\s+(19|20)\d$/, '');
  // cut the junk tags, but never when the tag is the very first word (a title can start with "Cam" or "Rip")
  const m = TAGS.exec(n);
  if (m && m.index > 0) n = n.slice(0, m.index);
  n = n.replace(/[\[\(\{].*$/, ' ').trim();           // anything after an opening bracket
  const noYear = n.replace(/\b(19|20)\d\d\b.*$/, '').trim();
  if (noYear) n = noYear;
  return n.trim();
}
const NET = { fail: 0, ok: 0, last: '' };
async function getJson(url) {
  for (let t = 0; t < 3; t++) {
    try {
      const r = await fetch(url);
      if (r.status === 429) { NET.last = 'HTTP 429 (too many requests)'; await new Promise((x) => setTimeout(x, 1500 * (t + 1))); continue; }
      const j = await r.json();
      if (!r.ok) { NET.fail++; NET.last = 'HTTP ' + r.status + ' ' + String(j && j.status_message || '').slice(0, 80); return null; }
      NET.ok++; return j;
    } catch (err) { NET.fail++; NET.last = String(err && (err.cause && err.cause.code || err.message) || err).slice(0, 120); await new Promise((x) => setTimeout(x, 500)); }
  }
  return null;
}
const yearNum = (d) => parseInt(String(d || '').slice(0, 4), 10) || 0;

// everything extra we keep for one title: rating, genres, cast with photos, trailers, franchise, seasons, original language
async function fetchDetails(e, kind, id) {
  const more = kind === 'tv' ? 'content_ratings' : 'release_dates';
  const d = await getJson('https://api.themoviedb.org/3/' + kind + '/' + id + '?api_key=' + CFG.tmdbKey + '&append_to_response=credits,videos,external_ids,recommendations,' + more + '&include_video_language=en,hi,bn,ta,te,ml,kn,ko,ja,null');
  if (!d || d.status_code) return false;
  const crew = (d.credits && d.credits.crew) || [];
  const cast = (d.credits && d.credits.cast) || [];
  const title = d.title || d.name || '', orig = d.original_title || d.original_name || '';
  const seasons = {};
  (d.seasons || []).forEach((x) => { if (x.season_number > 0 && x.episode_count) seasons[x.season_number] = x.episode_count; });
  // videos: trailers first, then teasers, clips, featurettes, behind the scenes
  const ORDER = ['Trailer', 'Teaser', 'Clip', 'Featurette', 'Behind the Scenes', 'Bloopers'];
  const vids = ((d.videos && d.videos.results) || []).filter((v) => v.site === 'YouTube' && v.key && ORDER.indexOf(v.type) >= 0);
  vids.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || (b.official ? 1 : 0) - (a.official ? 1 : 0));
  // age certification
  let cert = '';
  const rs = kind === 'tv' ? ((d.content_ratings && d.content_ratings.results) || []) : ((d.release_dates && d.release_dates.results) || []);
  for (const cc of ['US', 'GB', 'IN']) {
    const r = rs.find((x) => x.iso_3166_1 === cc);
    if (!r) continue;
    cert = kind === 'tv' ? (r.rating || '') : ((r.release_dates || []).map((x) => x.certification).find(Boolean) || '');
    if (cert) break;
  }
  const dir = kind === 'tv' ? [] : crew.filter((c) => c.job === 'Director');
  const writers = [];
  crew.filter((c) => ['Writer', 'Screenplay', 'Story', 'Novel', 'Creator'].indexOf(c.job) >= 0).forEach((c) => { if (writers.indexOf(c.name) < 0) writers.push(c.name); });
  const byTv = (d.created_by || []);
  const prevOmdb = e.det && e.det.omdb;
  e.det = {
    v: 3,
    title,
    rating: d.vote_average ? d.vote_average.toFixed(1) : '',
    genres: (d.genres || []).map((g) => g.name).slice(0, 4),
    runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || 0,
    tagline: d.tagline || '',
    cast: cast.slice(0, 8).map((c) => c.name),
    castFull: cast.slice(0, 10).map((c) => [c.name, c.character || '', c.profile_path || '']),
    director: (kind === 'tv' ? byTv.map((c) => c.name) : dir.map((c) => c.name)).slice(0, 2),
    directorFull: (kind === 'tv' ? byTv : dir).slice(0, 2).map((c) => [c.name, c.profile_path || '']),
    writers: writers.slice(0, 3),
    released: d.release_date || d.first_air_date || '',
    status: d.status || '',
    cert,
    countries: ((d.production_countries || []).map((c) => c.name)).concat(d.production_countries && d.production_countries.length ? [] : (d.origin_country || [])).slice(0, 3),
    studios: (d.production_companies || []).slice(0, 3).map((c) => c.name),
    networks: (d.networks || []).slice(0, 2).map((n) => n.name),
    lang: d.original_language || '',
    imdb: (d.external_ids && d.external_ids.imdb_id) || '',
    videos: vids.slice(0, 8).map((v) => [v.key, v.type, v.name || '']),
    trailers: vids.filter((v) => v.type === 'Trailer').slice(0, 2).map((v) => v.key),
    collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : null,
    rec: ((d.recommendations && d.recommendations.results) || []).slice(0, 20).map((r) => r.id),
    alt: orig && orig !== title ? [orig] : [],      // for Bengali films this is the Bengali-script title
    seasons
  };
  if (prevOmdb) e.det.omdb = prevOmdb;
  if (d.overview) e.description = d.overview;
  return true;
}

// A poster is used only when the title matches and the year fits. No poster is better than a wrong one.
// corrections: the phone's own (fix mode) + addon/fixes.json in the repo (wrong matches found by the owner);
// keys: exact title, "start of title*", or the server's folder / Emby item number
let fixCache = null;
function loadFixes() {
  if (fixCache && Date.now() - fixCache.at < 60000) return fixCache.f;
  let f = {};
  try { f = JSON.parse(fs.readFileSync(path.join(path.dirname(CFG.indexFile), 'dhaka-fixes.json'), 'utf8')); } catch (err) {}
  for (const p of [path.join(__dirname, 'fixes.json'), path.join('repo', 'addon', 'fixes.json')]) {
    try { const r = JSON.parse(fs.readFileSync(p, 'utf8')); Object.keys(r).forEach((k) => { if (k[0] !== '_') f[k] = r[k]; }); break; } catch (err) {}
  }
  fixCache = { at: Date.now(), f };
  return f;
}
function fixFor(e) {
  const f = loadFixes(), n = String(e.name || '').toLowerCase().trim();
  let folder = ''; try { folder = decodeURIComponent(lastSeg(e.url)).toLowerCase().trim(); } catch (err) { folder = String(lastSeg(e.url) || '').toLowerCase(); }
  // a fix may name the year and type it is for ("year", "type"), or be a list of such fixes for one name
  const fits = (v) => (Array.isArray(v) ? v : [v]).find((x) => x && (!x.year || String(x.year) === String(e.year || '')) && (!x.type || x.type === e.type)) || null;
  for (const k of Object.keys(f)) {
    if (k[0] === '_') continue;
    let kk = k.toLowerCase().trim();
    let hit = false;
    if (kk.slice(-1) === '*') { kk = kk.slice(0, -1).trim(); hit = !!kk && (n.indexOf(kk) === 0 || folder.indexOf(kk) === 0); }
    else hit = n === kk || folder === kk;
    if (hit) { const v = fits(f[k]); if (v) return v; }
  }
  return null;
}
const lev = (a, b) => { const m = a.length, n = b.length; if (!m || !n) return Math.max(m, n); let prev = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; };
const overlap = (a, b) => { const x = a.split(' '), y = b.split(' '); const sy = new Set(y); const hit = x.filter((w) => sy.has(w)).length; return Math.min(x.length, y.length) >= 2 ? hit / Math.min(x.length, y.length) : 0; };
const sim = (a, b) => { const x = a.split(' '), y = b.split(' '); const sy = new Set(y); const hit = x.filter((w) => sy.has(w)).length; return hit / Math.max(x.length, y.length); };
async function tmdbPoster(e) {
  const fail0 = NET.fail;
  try { await tmdbPoster1(e); } finally {
    // TMDB did not answer (too many requests / network): not a real "not found", ask again next run
    if (!e.tid && NET.fail > fail0) { e.posterTried = false; NET.retryLater = (NET.retryLater || 0) + 1; }
  }
}
async function tmdbPoster1(e) {
  e.posterTried = true;
  e.poster = ''; e.background = ''; e.description = ''; e.tid = 0; e.det = null;
  if (!CFG.tmdbKey) return;
  let kind = e.type === 'series' ? 'tv' : 'movie';
  const fx = fixFor(e) || (e.tmdbHint ? { tmdb: e.tmdbHint } : null);
  // a fix with only a poster (title not on TMDB, poster verified elsewhere: OMDb, MyAnimeList, TVmaze)
  if (fx && fx.poster && !fx.tmdb) { e.poster = fx.poster; e.description = fx.description || ''; e.matchedBy = 'fix-poster'; return; }
  if (fx && fx.tmdb) {
    if (fx.kind) kind = fx.kind;
    const j = await getJson('https://api.themoviedb.org/3/' + kind + '/' + fx.tmdb + '?api_key=' + CFG.tmdbKey);
    if (j && j.id) {
      e.poster = j.poster_path ? 'https://image.tmdb.org/t/p/w342' + j.poster_path : '';
      e.background = j.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + j.backdrop_path : '';
      e.description = j.overview || '';
      e.tid = j.id;
      await fetchDetails(e, kind, j.id);
      return;
    }
    // a correction exists but TMDB did not answer: never fall back to a name search (it would pick the wrong film again)
    e.posterTried = false; NET.fail++;
    return;
  }
  const q = searchName(e), want = normT(q), wy = parseInt(e.year, 10) || 0;
  if (!want) return;
  // the name with its numbers kept ("Batwara 1947"), and the name without a trailing year
  let full = String(e.name || '');
  const m0 = TAGS.exec(full); if (m0 && m0.index > 0) full = full.slice(0, m0.index);
  full = full.replace(/[\[\(\{].*$/, ' ').replace(/\b(19|20)\d\d\s*$/, (x) => (wy && parseInt(x, 10) === wy ? '' : x)).trim();
  const noLang = full.replace(/(\s+(hindi|english|bangla|bengali|tamil|telugu|malayalam|kannada|korean|urdu|punjabi|marathi|bhojpuri))+\s*$/i, '').trim();
  // a series folder named "Katakuti 2" is usually season 2 of "Katakuti": try the name without the number too
  const noSeason = kind === 'tv' ? noLang.replace(/\s+(?:s(?:eason)?\s*)?0?[2-9]$/i, '').trim() : '';
  const queries = Array.from(new Set([full, q, noLang, noSeason].filter((x) => x && normT(x))));
  async function search(query, withYear) {
    const yr = withYear && wy ? '&' + (kind === 'tv' ? 'first_air_date_year=' : 'year=') + wy : '';
    const j = await getJson('https://api.themoviedb.org/3/search/' + kind + '?api_key=' + CFG.tmdbKey + '&query=' + encodeURIComponent(query) + yr);
    const res = (j && j.results) || [];
    const w = normT(query);
    let best = null, bs = 0;
    const exactNear = res.slice(0, 10).filter((r) => r.poster_path && [r.title, r.name, r.original_title, r.original_name].map(normT).some((t) => t === w)
      && (!wy || !yearNum(r.release_date || r.first_air_date) || Math.abs(yearNum(r.release_date || r.first_air_date) - wy) <= 4));
    if (!withYear && wy && exactNear.length === 1 && w.length >= 6) {
      const r = exactNear[0], ry = yearNum(r.release_date || r.first_air_date);
      if (ry && Math.abs(ry - wy) > 1) { best = r; bs = 0.6; }
    }
    for (const r of res.slice(0, 10)) {
      if (!r.poster_path) continue;
      const ry = yearNum(r.release_date || r.first_air_date);
      const exactName = [r.title, r.name, r.original_title, r.original_name].map(normT).some((t) => t === normT(query));
      if (wy && ry && Math.abs(ry - wy) > 1 && !(kind === 'tv' && !withYear && exactName && ry <= wy)) continue;
      const names = [r.title, r.name, r.original_title, r.original_name].map(normT).filter(Boolean);
      let sc = 0;
      if (names.some((t) => t === w)) sc = (wy && ry && Math.abs(ry - wy) > 1) ? 0.85 : 1;
      else if (w.split(' ').length >= 2 && ry === wy && names.some((t) => t.indexOf(w + ' ') === 0 || w.indexOf(t + ' ') === 0)) sc = 0.9;
      else if (wy && ry && Math.abs(ry - wy) <= 1) {
        const s2 = Math.max.apply(null, names.map((t) => sim(w, t)));
        const s3 = Math.max.apply(null, names.map((t) => overlap(w, t)));
        const s4 = Math.max.apply(null, names.map((t) => 1 - lev(w, t) / Math.max(w.length, t.length)));
        if (w.split(' ').length >= 2 && s2 >= 0.75) sc = 0.8 * s2;
        else if (ry === wy && s3 >= 0.8) sc = 0.7 * s3;
        else if (ry === wy && w.length >= 5 && s4 >= 0.8) sc = 0.7 * s4;
      }
      if (sc > bs) { bs = sc; best = r; }
    }
    return best;
  }
  let h = null;
  for (const qq of queries) { h = await search(qq, true); if (h) break; }
  if (!h && wy) for (const qq of queries) { h = await search(qq, false); if (h) break; }
  if (h) {
    e.poster = 'https://image.tmdb.org/t/p/w342' + h.poster_path;
    e.background = h.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + h.backdrop_path : '';
    e.description = h.overview || '';
    e.tid = h.id;
    await fetchDetails(e, kind, h.id);
    return;
  }
  // names with extra words ("01 Dirty Harry Clint Eastwood", "Mission Impossible Tom Cruise Thriller Eng"):
  // drop the leading number and tag words, then try the name's first words, longest first, same year only, exact name
  if (wy) {
    const clean = full.replace(/^\s*\d{1,3}[a-z]?\s+(?=\D)/i, '').replace(/\b(OVA|Eng|English|with Esub|Esub|Directors? Cut|Extended|Remastered|Uncut|Unrated|\d+(st|nd|rd|th) Ann(iversary)?|Sci Fi|Action|Thriller|Comedy|Drama|Horror|Romance|Adventure|Crime|Mystery|Fantasy|Animation|Dubbed|Dual Audio)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const words = clean.split(' ').filter(Boolean);
    let tries = 0;
    for (let n = words.length; n >= 1 && tries < 5; n--) {
      const pre = words.slice(0, n).join(' ');
      if (normT(pre).length < 4 || queries.some((x) => normT(x) === normT(pre))) continue;
      tries++;
      const r = await search(pre, true);
      if (r && [r.title, r.name, r.original_title, r.original_name].map(normT).some((t) => t === normT(pre))) { h = r; break; }
    }
    if (h) {
      e.poster = 'https://image.tmdb.org/t/p/w342' + h.poster_path;
      e.background = h.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + h.backdrop_path : '';
      e.description = h.overview || '';
      e.tid = h.id; e.matchedBy = 'prefix';
      await fetchDetails(e, kind, h.id);
      return;
    }
  }
  // still nothing: ask Stremio's Cinemeta and IMDb's own search, then turn the IMDb id into a TMDB id
  const deep = await deepMatch(e, kind, queries, wy);
  if (deep) {
    const j = await getJson('https://api.themoviedb.org/3/' + kind + '/' + deep + '?api_key=' + CFG.tmdbKey);
    if (j && j.id) {
      e.poster = j.poster_path ? 'https://image.tmdb.org/t/p/w342' + j.poster_path : '';
      e.background = j.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + j.backdrop_path : '';
      e.description = j.overview || '';
      e.tid = j.id;
      e.matchedBy = 'imdb';
      await fetchDetails(e, kind, j.id);
      if (e.poster) return;
    }
  }
  // second source for series: TVmaze (no key needed)
  if (e.type === 'series') {
    const j = await getJson('https://api.tvmaze.com/search/shows?q=' + encodeURIComponent(q));
    for (const it of (Array.isArray(j) ? j : []).slice(0, 5)) {
      const sh = it && it.show;
      if (!sh || !sh.image) continue;
      const ry = yearNum(sh.premiered);
      if (wy && ry && Math.abs(ry - wy) > 1) continue;
      if (normT(sh.name) === want) {
        e.poster = sh.image.original || sh.image.medium || '';
        e.description = String(sh.summary || '').replace(/<[^>]*>/g, '');
        return;
      }
    }
  }
}

// Cinemeta (Stremio's catalog) and IMDb suggestions know many titles TMDB search misses
// (other spellings, Bangla/Hindi transliterations). A hit gives an IMDb id; TMDB's /find turns it into a TMDB id.
async function deepMatch(e, kind, queries, wy) {
  const want = queries.map(normT).filter(Boolean);
  const ok = (name, year) => {
    const n = normT(name), y = parseInt(year, 10) || 0;
    if (wy && y && Math.abs(y - wy) > 1) return false;
    if (want.some((w) => w === n)) return !!(wy ? y : true);
    return !!(wy && y && want.some((w) => w.split(' ').length >= 2 && (overlap(w, n) >= 0.8 || 1 - lev(w, n) / Math.max(w.length, n.length) >= 0.85)));
  };
  const ids = [];
  for (const q of queries.slice(0, 2)) {
    const cm = await getJson('https://v3-cinemeta.strem.io/catalog/' + (kind === 'tv' ? 'series' : 'movie') + '/top/search=' + encodeURIComponent(q) + '.json');
    ((cm && cm.metas) || []).slice(0, 8).forEach((m) => { if (m.imdb_id && ok(m.name, String(m.releaseInfo || m.year || '').slice(0, 4))) ids.push(m.imdb_id); });
    if (ids.length) break;
    const sg = await getJson('https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(q.toLowerCase()) + '.json');
    ((sg && sg.d) || []).slice(0, 8).forEach((m) => {
      const isTv = /tv(series|miniseries)/i.test(m.qid || '');
      if (m.id && /^tt/.test(m.id) && isTv === (kind === 'tv') && ok(m.l, m.y)) ids.push(m.id);
    });
    if (ids.length) break;
  }
  for (const imdb of ids.slice(0, 2)) {
    const f = await getJson('https://api.themoviedb.org/3/find/' + imdb + '?api_key=' + CFG.tmdbKey + '&external_source=imdb_id');
    const r = f && (kind === 'tv' ? f.tv_results : f.movie_results);
    if (r && r[0] && r[0].id) return r[0].id;
  }
  return 0;
}

// written to a new file first and then renamed, so a run stopped halfway (or a failed write) never leaves a broken list;
// the list before is kept as .bak (2027-01-01: the phone's list was found empty and a run sent only 143k of 277k titles)
function save() {
  try {
    const tmp = CFG.indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), items: index }));
    try { if (fs.existsSync(CFG.indexFile)) fs.renameSync(CFG.indexFile, CFG.indexFile + '.bak'); } catch (e) {}
    fs.renameSync(tmp, CFG.indexFile);
  } catch (e) { console.log('Could not save the title list: ' + e.message); }
}

// ---------- Taltola FTP (146.196.48.10) ----------
// Movies come from its Emby (146.196.48.9), which lists every file with its TMDB id, size and audio languages.
// Playback uses the plain file links of 146.196.48.10, so no Emby access code is ever saved.
async function embyJson(p, token, body) {
  const auth = 'MediaBrowser Client="DhakaAddon", Device="Termux", DeviceId="dhaka-addon-termux", Version="1.0.0"' + (token ? ', Token="' + token + '"' : '');
  for (let t = 0; t < 3; t++) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 60000);
      const r = await fetch(FS10.emby + p, { method: body ? 'POST' : 'GET', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': auth }, body: body ? JSON.stringify(body) : undefined });
      clearTimeout(tm);
      if (r.ok) return await r.json();
      state.error = 'Emby HTTP ' + r.status;
    } catch (err) { state.error = 'Emby ' + String((err.cause && err.cause.code) || err.message || err); }
    await sleep(1000);
  }
  return null;
}
const diskToUrl = (p) => {
  if (String(p).indexOf(FS10.diskPrefix) !== 0) return '';
  return FS10.files + String(p).slice(FS10.diskPrefix.length).split('/').map((x) => encodeURIComponent(x)).join('/');
};
async function crawlFs10(add, known) {
  const login = await embyJson('/Users/AuthenticateByName', '', { Username: FS10.embyUser, Pw: '' });
  if (!login || !login.AccessToken) { console.log('Taltola FTP: not reachable on this network (' + state.error + '). Its titles from last time are kept.'); return false; }
  const token = login.AccessToken, uid = login.User.Id;
  const items = [];
  for (let start = 0; ; start += 1000) {
    const j = await embyJson('/Users/' + uid + '/Items?Recursive=true&IncludeItemTypes=Movie&Fields=Path,ProviderIds,ProductionYear,MediaSources&StartIndex=' + start + '&Limit=1000', token);
    if (!j || !j.Items) break;
    j.Items.forEach((x) => items.push(x));
    console.log('Taltola FTP movies read: ' + items.length + ' / ' + j.TotalRecordCount);
    if (!j.Items.length || items.length >= j.TotalRecordCount) break;
  }
  // group the files by folder: a folder of its own = one title; files loose in a year/category folder = one title each
  const skip = /\/(Web Series|Awards & TV Shows)\//i;
  const byDir = new Map();
  items.forEach((x) => {
    const u = diskToUrl(x.Path || '');
    if (!u || skip.test(x.Path) || !VIDEO_RE.test(u)) return;
    if (/\bsam?a?ple\b/i.test(String(x.Path).split('/').pop())) return;      // "Sample" clips are not titles
    const ms = (x.MediaSources && x.MediaSources[0]) || {};
    const langs = [];
    (ms.MediaStreams || []).forEach((st) => { if (st.Type === 'Audio') { const n = ISO3[String(st.Language || '').toLowerCase()]; if (n && langs.indexOf(n) < 0) langs.push(n); } });
    if (langs.length) audioMap[u] = langs;
    const rel = String(x.Path).slice(FS10.diskPrefix.length).split('/');   // FTP-2 / Hindi Movies / 2026 / Title (2026) / file.mkv
    const dir = u.replace(/[^\/]*$/, '');
    const parent = rel[rel.length - 2] || '';
    const own = rel.length >= 5 && !/^\(?(19|20)\d\d\)?$/.test(parent) && !/^\(?(19|20)\d\d\)?\s*(&|-|and)/i.test(parent) && parent !== rel[1];
    const key = own ? dir : u;
    if (!byDir.has(key)) byDir.set(key, { own, cat: rel[1] || 'Other', files: [], x });
    byDir.get(key).files.push({ name: safeDecode(u.split('/').pop()), url: u, size: ms.Size || x.Size || 0 });
  });
  byDir.forEach((g, key) => {
    const x = g.x, tid = parseInt((x.ProviderIds || {}).Tmdb, 10) || 0, imdb = (x.ProviderIds || {}).Imdb || '';
    g.files.forEach((f) => { if (f.size) sizeOf.set(f.url, f.size); });
    add('movie', key, g.cat, !g.own, g.own ? g.files : null, (e, isNew) => {
      const o = { src: 'fs10', files: g.files.map((f) => ({ file: f.name, url: f.url, size: f.size })) };
      if (x.Name) o.name = tid ? x.Name : tidyName(x.Name);
      const prev = byId[e.id];
      if (prev && !prev.poster && prev.name !== o.name) o.posterTried = false;   // cleaner name: try TMDB again
      if (x.ProductionYear) o.year = String(x.ProductionYear);
      if (tid) o.tmdbHint = tid;
      if (imdb) o.imdbHint = imdb;
      // the TMDB id from Emby is enough to know if Dhaka Movie already has it
      if (tid && !e.tid) e.tid = tid;
      return o;
    });
  });
  saveAudio();
  console.log('Taltola FTP movies: ' + byDir.size + ' titles');
  console.log('Reading Taltola FTP series folders...');
  for (const r of FS10.seriesRoots) {
    await crawlRoot('series', '', add, known, { base: new URL(r.base, FS10.files).href, cats: r.cats, extra: { src: 'fs10' } });
  }
  console.log('Taltola FTP series folders read.');
  return true;
}

// ---------- other BDIX servers ----------
// addon/bdix-list.txt holds public BDIX server addresses. Each update checks which of them answer on the network
// you are on right now; the ones that are plain open folder listings with videos are read like Dhaka Movie.
// Results are remembered in dhaka-bdix.json, so servers seen on another network keep their titles.
const os = require('os');
const BDIX_LIST = process.env.BDIX_LIST || [path.join(os.homedir(), 'repo', 'addon', 'bdix-list.txt'), path.join(__dirname, 'bdix-list.txt')].find((f) => fs.existsSync(f)) || '';
const BDIX_FILE = path.join(path.dirname(CFG.indexFile), 'dhaka-bdix.json');
const JUNK_DIR = /(^_h5ai$|^cgi-bin$|^icons?$|^assets?$|^css$|^js$|^images?$|^img$|^fonts?$|^\$recycle|system volume|lost\+found|software|tutorial|firmware|driver|\bgames?\b|\bapps?\b|e-?books?|\bbooks?\b|music|\bsongs?\b|\bmp3\b|wallpaper|\bwindows\b|\blinux\b|\bmac ?os\b|\bandroid\b|document|\bphotos?\b|\bbackup\b|\bcourses?\b)/i;
const hostLabel = (u) => { try { const x = new URL(u); return x.host.replace(/^www\./, '') + (x.pathname.length > 1 ? safeDecode(x.pathname.replace(/\/$/, '')) : ''); } catch (e) { return u; } };
const keyOf = (u) => 'bx' + require('crypto').createHash('md5').update(String(u)).digest('hex').slice(0, 8);
function loadBdix() { try { return JSON.parse(fs.readFileSync(BDIX_FILE, 'utf8')); } catch (e) { return {}; } }
// links that are never movie servers (social sites, shops, help pages, style / script files, big cloud hosts)
const NOT_SERVER = /facebook|google|youtube|cloudflare|bootstrap|jquery|fonts\.|twitter|instagram|t\.me|whatsapp|wa\.me|apple\.com|microsoft|github|linkedin|tiktok|telegram|play\.|\.apk|speedtest|fast\.com|apache\.org|wordpress|w3\.org|mozilla|amazon|cpanel|whmcs|bkash|nagad|payment|billing|selfcare|domain|hosting|webmail|support|about|contact|privacy|terms|blog|news|career|cloudfront\.net|akamai|\.(?:css|js|png|jpe?g|gif|svg|ico|woff2?|xml|pdf|php\?|aspx?)(?:\?|$|\s)|bugreport|download-apk|sportzfy|iflix\.com|bioscopelive|binge\.buzz|toffeelive|chorki|hoichoi\.tv|movielinkbd|atlassian|confluence|jira\.|^status\.|\.gov\.bd|^(www\.)?dhakamovie\.com/i;
const notServer = (u) => { try { const v = new URL(u); return NOT_SERVER.test((v.host + ' ' + v.pathname).toLowerCase()); } catch (e) { return true; } };
async function peekUrl(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const txt = (await r.text()).slice(0, 300000);
    return { status: r.status, url: r.url || url, txt };
  } catch (e) { return null; } finally { clearTimeout(t); }
}
async function scanBdix() {
  const known = loadBdix();
  let urls = [];
  const names = {};
  try {
    urls = fs.readFileSync(BDIX_LIST, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => /^https?:\/\//i.test(x)).map((x) => {
      const m = x.match(/^(\S+)\s*(?:#\s*(.*))?$/);
      if (m && m[2]) names[m[1].replace(/\/$/, '').toLowerCase()] = m[2].trim();
      return m ? m[1] : x;
    });
  } catch (e) {}
  const nameOf = (u) => names[String(u).replace(/\/$/, '').toLowerCase()] || '';
  const skipHost = [CFG.base, FS10.files, FS10.emby, 'http://dhakamovie.com/', 'http://www.dhakamovie.com/'].map((u) => { try { return new URL(u).host; } catch (e) { return ''; } });
  // servers found through links on other servers' pages last time are checked again too
  Object.keys(known).forEach((u) => { if (known[u].from) urls.push(u); });
  urls = Array.from(new Set(urls.map((u) => u.split('#')[0]).filter((u) => { if (deniedHost(u)) return false; try { return skipHost.indexOf(new URL(u).host) < 0; } catch (e) { return false; } })));
  const queued = new Set(urls.map((u) => u.replace(/\/$/, '').toLowerCase()));
  let discovered = 0;
  if (!urls.length) { console.log('BDIX list not found (' + (BDIX_LIST || 'addon/bdix-list.txt') + '), skipped.'); return []; }
  // light check on a network seen before (DHAKA_NET from auto.sh): only the addresses that answered here last
  // time, plus a sixth of the others in turn (so new servers are still found). A full check every 7 days.
  const netKey = process.env.DHAKA_NET ? require('crypto').createHash('md5').update(process.env.DHAKA_NET).digest('hex').slice(0, 10) : '';
  const netFile = netKey ? path.join(path.dirname(CFG.indexFile), 'dhaka-net-' + netKey + '.json') : '';
  let netMem = null; try { netMem = JSON.parse(fs.readFileSync(netFile, 'utf8')); } catch (e) {}
  const lightScan = netMem && Array.isArray(netMem.alive) && Date.now() - (netMem.full || 0) < 7 * 24 * 3600 * 1000 && !process.env.FULL_SCAN;
  let skipped = 0;
  // servers we already have titles from are always checked (one slow answer must not drop them for 6 runs)
  const hostOf = (u) => { try { return new URL(u).host.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
  const dataHosts = new Set();
  try { (index || []).forEach((e) => { const h = hostOf(e.url); if (h) dataHosts.add(h); }); } catch (e) {}
  if (lightScan) {
    const was = new Set(netMem.alive.map((u) => u.replace(/\/$/, '').toLowerCase()));
    const turn = (netMem.turn || 0) % 6;
    // a server we have titles from: one address of it is enough to know it answers (not all its folders)
    const oneOf = new Set();
    const keep = urls.filter((u, k) => {
      if (was.has(u.replace(/\/$/, '').toLowerCase()) || k % 6 === turn) return true;
      const h = hostOf(u);
      if (!dataHosts.has(h) || oneOf.has(h)) return false;
      oneOf.add(h); return true;
    });
    // addresses not checked now did not answer on this network last time: treated as not answering
    urls.forEach((u0) => { if (keep.indexOf(u0) < 0) { const u = /\.[a-z0-9]{2,4}$|\?/i.test(u0) ? u0 : u0.replace(/\/?$/, '/'); known[u] = known[u] || {}; known[u].dead = Date.now(); skipped++; } });
    urls = keep; netMem.turn = turn + 1;
    console.log('Network seen before: light check of ' + urls.length + ' addresses (' + skipped + ' that did not answer here are checked in turn).');
  } else console.log('Checking ' + urls.length + ' BDIX server addresses on this network (about 2 minutes)...');
  let i = 0, alive = 0;
  const aliveNow = [];
  do await Promise.all(Array.from({ length: parseInt(process.env.SCAN_PAR || '64', 10) }, async () => {
    while (i < urls.length) {
      const u0 = urls[i++];
      const u = /\.[a-z0-9]{2,4}$|\?/i.test(u0) ? u0 : u0.replace(/\/?$/, '/');
      let r = await peekUrl(u, 5000);
      if (!r && dataHosts.has(hostOf(u))) r = await peekUrl(u, 15000);   // a slow server we have titles from: wait longer
      const rec = known[u] || {};
      known[u] = rec;
      if (!r) { rec.dead = Date.now(); continue; }
      alive++; aliveNow.push(u); state.aliveNow = aliveNow;
      delete rec.dead;
      rec.seen = Date.now();
      const t = r.txt;
      const listing = r.status === 200 && (/<title>\s*index of/i.test(t) || /<h1>\s*index of/i.test(t) || /directory listing for/i.test(t) || /_h5ai/i.test(t));
      const dirs = (t.match(/<a\s[^>]*href\s*=\s*["'][^"'?#]+\/["']/gi) || []).length;
      const media = /\.(mkv|mp4|avi)["']|movie|film|series|tv[ _-]?show|season|hindi|english|bangla|bengali|anim|hollywood|bollywood|tamil|telugu|korean|dubbed/i.test(t);
      const loose = r.status === 200 && !listing && dirs >= 3 && /(19|20)\d\d|movie|series|season|\.(mkv|mp4)/i.test(t) && !/<script[^>]+src=/i.test(t);
      rec.kind = (listing || loose) && dirs >= 1 && media ? 'listing' : (listing ? 'listing-nomedia' : 'web');
      // live TV servers and IPTV playlists (read for the "Dhaka Live TV" row)
      if (r.status === 200 && (t.trimStart().startsWith('#EXTM3U') || /channel_logo|\/api\/channels|LiveTV/i.test(t))) rec.live = 1;
      // h5ai folders are drawn by JavaScript, so the page itself shows no links: ask its API
      if (r.status === 200 && /h5ai/i.test(t) && rec.kind !== 'listing') {
        const h = { dirs: [], files: [], subs: [] };
        await h5aiList(r.url || u, h);
        if (h.dirs.length || h.files.length) rec.kind = 'listing';
      }
      rec.root = listing && r.url && r.url.indexOf(u) !== 0 ? r.url : u;
      if (rec.kind === 'web') {
        const em = await findEmby(u);
        if (em) Object.assign(rec, em);
        rec.final = r.url || u;
        rec.site = rec.kind === 'web' && r.status === 200 && looksLikeMovieSite(rec, t);
        rec.origin = (() => { try { return new URL(r.url || u).origin + '/'; } catch (e) { return u; } })();
      }
      // portal pages ("Main", "HD", "New" server buttons...): follow their links to other servers once
      if (rec.kind === 'web' && r.status === 200 && !rec.from && discovered < 300) {
        const re = /href\s*=\s*["'](https?:\/\/[^"'#\s]+)["'][^>]*>([^<]{0,60})/gi;
        let m;
        while ((m = re.exec(t)) && discovered < 300) {
          let v; try { v = new URL(m[1]); } catch (e) { continue; }
          const txt = (v.host + ' ' + v.pathname + ' ' + m[2]).toLowerCase();
          if (NOT_SERVER.test(txt)) continue;
          // addresses found on pages are never home or local devices: no 192.168.x, 127.x, 169.254.x, 0.x, and no
          // bare local names (BDIX servers use public names, 10.x or 172.16-31.x, which stay allowed)
          if (/^(192\.168\.|127\.|169\.254\.|0\.)/.test(v.hostname) || (!/\./.test(v.hostname) && v.hostname !== 'localhost') || v.hostname === 'localhost') continue;
          if (DENY_HOSTS.some((d) => v.hostname === d || v.hostname.endsWith('.' + d))) continue;
          if (!/ftp|server|movie|media|flix|cdn|file|fs\d|emby|jelly|stream|plex|\bhd\b|main|new|tv|series|anime|data|\d+\.\d+\.\d+\.\d+/.test(txt)) continue;
          const nu = v.origin + (v.pathname.length > 1 ? v.pathname : '/');
          const k2 = nu.replace(/\/$/, '').toLowerCase();
          if (queued.has(k2) || skipHost.indexOf(v.host) >= 0) continue;
          queued.add(k2); urls.push(nu); discovered++;
          known[nu] = Object.assign(known[nu] || {}, { from: u });
        }
      }
    }
  }));
  while (i < urls.length);
  fs.writeFileSync(BDIX_FILE, JSON.stringify(known, null, 1));
  if (netFile) {
    const mem = lightScan ? netMem : { full: Date.now(), turn: 0 };
    mem.alive = lightScan ? Array.from(new Set(netMem.alive.filter((u) => known[u] && !known[u].dead).concat(aliveNow))) : aliveNow;
    mem.at = Date.now();
    try { fs.writeFileSync(netFile, JSON.stringify(mem)); } catch (e) {}
  }
  // Emby / Jellyfin servers with a public no-password user (the user their own login page offers)
  const embyNow = {};
  const embyHost = {};
  Object.keys(known).forEach((u) => {
    const k = known[u];
    if (k.kind !== 'emby' || k.dead || k.embyUser === undefined) return;
    let h = k.embyBase; try { h = new URL(k.embyBase).host; } catch (e) {}
    if (embyHost[h] && embyHost[h].length <= k.embyBase.length) return;    // the same server found through several addresses
    if (embyHost[h]) delete embyNow[embyHost[h]];
    embyHost[h] = k.embyBase; embyNow[k.embyBase] = k;
  });
  const embyList = Object.keys(embyNow).map((b) => ({ kind: 'emby', url: b, base: b, user: embyNow[b].embyUser, key: keyOf(b), label: embyNow[b].name || hostLabel(b) }));
  const now = Object.keys(known).filter((u) => known[u].kind === 'listing' && !known[u].dead);
  // an address and its own sub-folder both in the list: read once (the shorter one)
  const roots = Array.from(new Set(now.map((u) => known[u].root || u))).sort((a, b) => a.length - b.length);
  const pick = [];
  roots.forEach((r) => { if (!pick.some((p) => r.indexOf(p) === 0)) pick.push(r); });
  if (discovered) console.log('Found ' + discovered + ' more server addresses through links on server pages.');
  console.log('Answering here: ' + alive + ' of ' + urls.length + '. Open folder listings with videos: ' + pick.length +
    (pick.length ? ' (' + pick.map(hostLabel).slice(0, 12).join(', ') + (pick.length > 12 ? ' ...' : '') + ')' : ''));
  const embyLogin = Object.keys(known).filter((u) => known[u].kind === 'emby-login' && !known[u].dead).length;
  console.log('Emby / Jellyfin servers with a public user: ' + embyList.length + (embyList.length ? ' (' + embyList.map((x) => x.label).slice(0, 12).join(', ') + ')' : '') +
    (embyLogin ? '. Needing a password (skipped): ' + embyLogin : ''));
  // movie websites (own-made sites): one per site
  const siteSet = {};
  Object.keys(known).forEach((u) => { const k = known[u]; if (k.kind === 'web' && k.site && !k.dead && k.origin && !notServer(u) && (!siteSet[k.origin] || u.length < siteSet[k.origin].length)) siteSet[k.origin] = u; });
  const pickHosts = new Set(pick.concat(Object.keys(embyNow)).map((u) => { try { return new URL(u).host; } catch (e) { return ''; } }));
  const sites = Object.keys(siteSet).filter((o) => { try { return !pickHosts.has(new URL(o).host); } catch (e) { return false; } })
    .map((o) => ({ kind: 'site', url: siteSet[o], key: keyOf(o), label: nameOf(siteSet[o]) || hostLabel(siteSet[o]) }));
  console.log('Movie websites to read: ' + sites.length + (sites.length ? ' (' + sites.map((x) => x.label).slice(0, 12).join(', ') + (sites.length > 12 ? ' ...' : '') + ')' : ''));
  return pick.map((u) => ({ kind: 'listing', url: u, key: keyOf(u), label: nameOf(u) || hostLabel(u) })).concat(embyList, sites);
}
// ---------- movie websites (own-made BDIX sites: IBCCL-FTP, Amaderftp, MathaNosto, CTGMovies ...) ----------
// No site-specific code: it walks the site's own pages, collects every link to a video file, and groups the
// files into movies and series by name (TMDB matching does the rest). The file servers those links point to
// are remembered too, so if one of them is an open folder listing it gets read directly next time.
const PARKED = /for sale|redirecting\.\.\.|parking page|coming soon|bot verification|just a moment|website has been stopped|default page|welcome to nginx|it works!|sign in|log ?in to|404 not found|403 forbidden/i;
const MOVIE_SITE = /ftp|movie|flix|cinema|stream|media|server|film|series|plex|entertain/i;
const VIDEO_URL = /https?:\\?\/\\?\/[^"'\s<>()]+?\.(?:mkv|mp4|avi|m4v|webm|m3u8)(?:\?[^"'\s<>()]*)?(?=["'\s<>()]|$)/gi;
const REL_VIDEO = /href\s*=\s*["']([^"'#]+?\.(?:mkv|mp4|avi|m4v|webm))["']/gi;
const SKIP_PAGE = /\.(?:css|js|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|zip|rar|apk|exe|pdf|srt|vtt|xml)(?:\?|$)|logout|login|register|signin|signup|password|wp-admin|\/cart|\/account|mailto:|javascript:|whatsapp|facebook|\?sort=|\?order=|\?C=|\/tag\/|\/feed\b/i;
function looksLikeMovieSite(rec, txt) {
  const title = ((txt.match(/<title[^>]*>([^<]*)/i) || [])[1] || '');
  if (PARKED.test(title) || /domain may be for sale/i.test(txt)) return false;
  const words = (txt.match(/\b(movies?|films?|series|tv shows?|season|episode|hollywood|bollywood|download|watch)\b/gi) || []).length;
  return !!siteKind(txt, rec.final || '') || new RegExp(VIDEO_URL.source, 'i').test(txt) || MOVIE_SITE.test(title) || words >= 6;
}
// JSON answers: every object that holds a video address and a title/name gives one named video
function jsonVideos(txt, base) {
  const t = String(txt || '').trim();
  if (!/^[\[{]/.test(t)) {
    const nd = t.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);   // Next.js pages
    if (!nd) return [];
    return jsonVideos(nd[1], base);
  }
  let j; try { j = JSON.parse(t); } catch (e) { return []; }
  const out = [];
  const isVid = (v) => typeof v === 'string' && /\.(mkv|mp4|avi|m4v|webm|m3u8)(\?|$)/i.test(v);
  (function walk(o, depth, parentTitle) {
    if (!o || depth > 12 || out.length > 20000) return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, depth + 1, parentTitle)); return; }
    if (typeof o !== 'object') return;
    const title = ['title', 'name', 'movie_name', 'post_title', 'Title', 'Name'].map((k) => o[k]).find((v) => typeof v === 'string' && v.length > 1 && !isVid(v)) || parentTitle;
    const year = ['year', 'release_year', 'Year'].map((k) => o[k]).find(Boolean) || String(o.release_date || o.releaseDate || '').slice(0, 4);
    const label = title ? title + (year && !/(19|20)\d\d/.test(title) ? ' (' + year + ')' : '') : '';
    Object.keys(o).forEach((k) => {
      const v = o[k];
      if (isVid(v)) { try { out.push({ url: new URL(v, base).href, title: label }); } catch (e) {} }
      else if (v && typeof v === 'object') walk(v, depth + 1, label);
    });
  })(j, 0, '');
  return out;
}
// data addresses written inside a site's JavaScript ("/api/movies", "data/list.json", "load.php?page=")
function apiPaths(txt) {
  const out = new Set();
  const re = /["'`]((?:https?:\/\/[^"'`\s\/]+)?\/?[a-z0-9_\/.-]{0,60}?(?:api\/[^"'`\s]{2,80}|\.json(?:\?[^"'`\s]*)?|\.php\?[^"'`\s]{0,60}))["'`]/gi;
  let m;
  while ((m = re.exec(txt)) && out.size < 40) {
    const p = m[1];
    if (/\$\{|manifest\.json|package\.json|tsconfig|\.map$|login|logout|register|token|auth|password|admin/i.test(p)) continue;
    out.add(p);
  }
  return Array.from(out);
}
// ---------- known BDIX movie-site types (same patterns the Janala app reads) ----------
// flixhub: /movies, /tv-shows?page=N, items /watch/movie/<slug>, files /stream/movie/<slug>
// cms:     view.php?id=N / tview.php?id=N, load_more_movies.php?offset=N, player.php / play.php pages with the files
// softin:  dashboard.php?session=<given to the ISP's own customers>&category=N, player.php?session=..&play=ID
// Each title is remembered, so later updates only open the new ones (at most SITE_NEW per site per run).
function pageLinks(html, base) {
  const out = [];
  const re = /<a\s[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,600}?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    let href; try { href = new URL(m[1].replace(/&amp;/g, '&'), base).href; } catch (e) { continue; }
    const inner = m[2];
    const alt = ((inner.match(/alt\s*=\s*["']([^"']+)["']/i) || [])[1] || '').trim();
    const text = inner.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
    out.push({ href, text, alt });
  }
  return out;
}
// file name of a video address; for HLS (".../Movie (2026) 1080p.mp4/playlist.m3u8") the folder part is the name
function hlsName(v) {
  const parts = String(v).split('?')[0].split('/').map((x) => safeDecode(x));
  let f = parts.pop();
  if (/^(playlist|index|master|chunklist)[^/]*\.m3u8$/i.test(f) && parts.length) f = parts.pop();
  return f;
}
function videosIn(html, base) {
  const out = new Set();
  (String(html).match(VIDEO_URL) || []).forEach((v) => out.add(v.replace(/\\\//g, '/').replace(/\\u0026/g, '&')));
  let m; const re = new RegExp(REL_VIDEO.source, 'gi');
  while ((m = re.exec(html))) { try { out.add(new URL(m[1].replace(/&amp;/g, '&'), base).href); } catch (e) {} }
  const src = /<source[^>]+src\s*=\s*["']([^"']+)["']/gi;
  while ((m = src.exec(html))) { try { out.add(new URL(m[1].replace(/&amp;/g, '&'), base).href); } catch (e) {} }
  jsonVideos(html, base).forEach((x) => out.add(x.url));
  return Array.from(out);
}
function siteKind(html, url) {
  // OXOO / OVOO movie script (jatrapala.com): /movies.html, /tv-series.html, items /watch/<slug>.html
  if (/\/watch\/[a-z0-9][a-z0-9-]*\.html/i.test(html) && /ovoo|oxoo|tv-series\.html/i.test(html)) return 'oxoo';
  if (/dashboard\.php\?session=|player\.php\?session=/i.test(html) || /dashboard\.php/i.test(url)) return 'softin';
  if (/\/watch\/(movie|series|tv)\//i.test(html)) return 'flixhub';
  if (/load_more_movies\.php|(?:view|tview|watch|twatch)\.php\?id=\d+/i.test(html)) return 'cms';
  if (/function openMovie\(id\)[^}]*watch\.php\?id=/i.test(html)) return 'cms';   // khulnaplex.net: cards open watch.php from onclick   // watch.php: cineplexbd.net
  return '';
}
async function crawlSiteKind(kind, srv, add, known, first) {
  const origin = new URL(first.url || srv.url).origin;
  const base = (first.url || srv.url);
  const extra = { src: srv.key, srcLabel: srv.label };
  // one-time full read of an OXOO site (owner asked to finish Jatrapala in one run): JP_FULL_RUN=1 from auto.sh
  // the engine checks the flag itself: addon/jatrapala-full.txt (in the repo) differs from ~/.dhaka-jp-full
  // Flixhub the same way (owner: "add everything on Flixhub"): addon/flixhub-full.txt differs from ~/.dhaka-fh-full
  const fh = kind === 'flixhub';
  const jpFlag = (() => { try { return fs.readFileSync(path.join(process.argv[3] || 'repo', 'addon', fh ? 'flixhub-full.txt' : 'jatrapala-full.txt'), 'utf8').trim(); } catch (e) { return ''; } })();
  const jpMark = path.join(os.homedir(), fh ? '.dhaka-fh-full' : '.dhaka-jp-full');
  const jpDone = (() => { try { return fs.readFileSync(jpMark, 'utf8').trim(); } catch (e) { return ''; } })();
  const full = (kind === 'oxoo' && process.env.JP_FULL_RUN === '1') || ((kind === 'oxoo' || fh) && !!jpFlag && jpFlag !== jpDone);
  if (full) console.log('  ' + srv.label + ': full read this run (all pages, all titles)');
  const maxNew = full ? 30000 : parseInt(process.env.SITE_NEW || '1500', 10);
  const until = capEnd(Date.now() + (full ? 40 : parseInt(process.env.SITE_MAX_MIN || (kind === 'oxoo' ? '6' : fh ? '10' : '5'), 10)) * 60000);
  const listUntil = full ? capEnd(Date.now() + 15 * 60000) : kind === 'oxoo' ? Date.now() + (until - Date.now()) / 2 : until;   // oxoo: half the time for listing, half for the new titles' players
  const items = new Map();      // ref -> { ref, title, year, type, cat }
  let opened = 0, reused = 0, fresh = 0;
  const idFor = (ref) => origin + '/#' + kind + '=' + encodeURIComponent(ref);
  const keep = (ref) => { const k = known && known[enc(idFor(ref))]; return k && srcOf(k) === srv.key && ((k.files && k.files.length) || (k.eps && (k.eps.length > 1 || kind !== 'flixhub'))) ? k : null; };
  const putTitle = (it, files, eps) => {
    const name = cleanName(tidyName(it.title)) || it.title;
    add(it.type, idFor(it.ref), catFor(it.type, (it.cat || '') + ' ' + it.title), false, null, () => Object.assign({}, extra, { name, year: it.year || yearOf(it.title), files: files || undefined, eps: eps || undefined, tmdbHint: it.tmdbHint || undefined }));
  };
  const reuse = (it) => { const k = keep(it.ref); if (!k) return false; putTitle(it, k.files, k.eps); reused++; return true; };
  // ---- 1. list the titles
  if (kind === 'flixhub') {
    // TV series first: listing used to run out of time on the movie pages and the series list stopped at 86
    const sections = new Map([[origin + '/tv-shows', 'TV Series'], [origin + '/movies', 'Movies']]);
    pageLinks(first.txt, base).forEach((l) => { if (/\/(movies|tv-shows|kidztime)(\?category=[^#]*)?$/i.test(l.href) && l.text.length < 40) sections.set(l.href, l.text); });
    const grab = (html, cat) => {
      let n = 0;
      pageLinks(html, base).forEach((l) => {
        const m = l.href.match(/\/watch\/(movie|series|tv)\/([^/?#]+)/i);
        if (!m || items.has(l.href)) return;
        let title = (l.alt || l.text.replace(/\b(FHD|HD|4K|CAM)\b/g, '')).trim();
        // a button text ("Watch Now", "Play") is not the name: use the address ("/watch/movie/the-raid-2011")
        if (!title || /^(watch( now)?|play( now)?|download|details|view|more|stream)$/i.test(title)) title = safeDecode(m[2]).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        if (!title) return;
        items.set(l.href, { ref: l.href, slug: m[2], title, year: (l.text.match(/\b(19|20)\d{2}\b/) || [])[0] || '', type: m[1].toLowerCase() === 'movie' ? 'movie' : 'series', cat });
        n++;
      });
      return n;
    };
    grab(first.txt, '');
    // titles the owner sent (addon/site-extra.txt: one Flixhub /watch/... address per line) are always read
    try {
      fs.readFileSync(path.join(process.argv[3] || 'repo', 'addon', 'site-extra.txt'), 'utf8').split('\n').forEach((line) => {
        const m = line.trim().match(/^https?:\/\/[^/]*flixhub[^/]*\/(?:watch|stream)\/(movie|series|tv)\/([^/?#\s]+)/i);
        if (!m) return;
        const ref = origin + '/watch/' + m[1].toLowerCase() + '/' + m[2];
        if (items.has(ref)) return;
        items.set(ref, { ref, slug: m[2], title: safeDecode(m[2]).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), year: '', type: m[1].toLowerCase() === 'movie' ? 'movie' : 'series', cat: '' });
      });
    } catch (e) {}
    // Flixhub search (/search/suggestions?q= -> {results:[{tmdb_id,title,year,content_type,is_available,watch_url}]}):
    // its lists show only part of the site (106 series of many; Narcos missing, 2026-12-24), so the names of titles we
    // know from other servers are asked here, up to FH_ASK (400) names per run, each name again after 30 days
    if (fh) {
      KEEP_SRC.add(srv.key);
      const askedF = process.env.FH_ASKED_FILE || path.join(os.homedir(), '.dhaka-fh-asked.json');
      let asked = {}; try { asked = JSON.parse(fs.readFileSync(askedF, 'utf8')); } catch (e) {}
      const today = Math.floor(Date.now() / 864e5), seenT = new Set(), names = [];
      Object.values(byId || {}).forEach((e) => {
        if (!e || !e.tid || !e.name) return;
        const k = (e.type === 'series' ? 'tv:' : 'movie:') + e.tid;
        if (seenT.has(k)) return; seenT.add(k);
        if (asked[k] && today - asked[k] < 30) return;
        names.push({ k, q: String(e.name).replace(/\s*\((19|20)\d{2}\)\s*$/, '').slice(0, 60), tv: e.type === 'series', tid: String(e.tid) });
      });
      names.sort((a, b) => (b.tv - a.tv));                          // series first (Flixhub's lists miss them most)
      const lim = Math.min(names.length, parseInt(process.env.FH_ASK || (full ? '3000' : '400'), 10)), searchUntil = Date.now() + (full ? 12 : 3) * 60000;
      let i = 0, hits = 0, askedN = 0;
      const one = async () => {
        while (i < lim && Date.now() < searchUntil) {
          const n = names[i++];
          const r = await peekUrl(origin + '/search/suggestions?q=' + encodeURIComponent(n.q), 10000); askedN++;
          let j = null; try { j = r && r.status === 200 ? JSON.parse(r.txt) : null; } catch (e) {}
          if (!j) continue;
          asked[n.k] = today;
          (j.results || []).forEach((x) => {
            if (!x || !x.is_available || !x.watch_url) return;
            const m = String(x.watch_url).match(/\/watch\/(movie|series|tv)\/([^/?#]+)/i);
            if (!m) return;
            const ref = origin + '/watch/' + m[1].toLowerCase() + '/' + m[2];
            asked[(x.content_type === 'tv' ? 'tv:' : 'movie:') + x.tmdb_id] = today;
            if (items.has(ref)) return;
            items.set(ref, { ref, slug: m[2], title: x.title || m[2], year: String(x.year || ''), type: m[1].toLowerCase() === 'movie' ? 'movie' : 'series', cat: '', tmdbHint: parseInt(x.tmdb_id, 10) || undefined });
            hits++;
          });
        }
      };
      await Promise.all([one(), one(), one()]);
      try { fs.writeFileSync(askedF, JSON.stringify(asked)); } catch (e) {}
      console.log('  ' + srv.label + ': search asked ' + askedN + ' names (' + (names.length - askedN) + ' left), ' + hits + ' titles found that way');
    }
    for (const [u, cat] of sections) {
      for (let p = 1; p <= 500 && Date.now() < until; p++) {
        const r = await peekUrl(u + (u.indexOf('?') >= 0 ? '&' : '?') + 'page=' + p, 10000);
        opened++;
        if (!r || !grab(r.txt, cat)) break;
      }
    }
  } else if (kind === 'oxoo') {
    // free titles only: a page that shows no video (paid "Prime" items) simply gives nothing
    const grab = (html, cat, type) => {
      let n = 0;
      pageLinks(html, base).forEach((l) => {
        const m = l.href.match(/\/watch\/([a-z0-9][a-z0-9-]*)\.html(?:$|[?#])/i);
        if (!m || l.href.indexOf(origin) !== 0) return;
        const ref = origin + '/watch/' + m[1] + '.html';
        if (items.has(ref)) return;
        const slug = m[1];
        const fromSlug = slug.replace(/-(movie|series|tv-series|web-series|drama)$/i, '').replace(/-/g, ' ');
        let title = (l.alt || l.text || '').replace(/\b(FHD|HD|4K|CAM|Watch Now|Play)\b/gi, '').replace(/\s+/g, ' ').trim();
        if (!title || title.length > 150) title = fromSlug.replace(/\b(19|20)\d{2}\b/, '').trim();
        const year = (slug.match(/-((?:19|20)\d{2})(?:-|$)/) || l.text.match(/\b(19|20)\d{2}\b/) || [])[1] || '';
        const t2 = type || (/-movie$/i.test(slug) ? 'movie' : /-(series|tv-series|web-series|drama|season-\d+)$/i.test(slug) ? 'series' : 'movie');
        items.set(ref, { ref, slug, title, year: year.length === 4 ? year : '', type: t2, cat });
        n++;
      });
      return n;
    };
    // links also inside script / JSON text (escaped slashes)
    const grabRaw = (txt, cat, type) => {
      const t = String(txt || '').replace(/\\\//g, '/');
      const re = /(?:https?:\/\/[^"'\s<>]+)?\/watch\/([a-z0-9][a-z0-9-]*)\.html/gi; let m, n = 0;
      const pseudo = [];
      while ((m = re.exec(t))) pseudo.push('<a href="' + origin + '/watch/' + m[1] + '.html"></a>');
      if (pseudo.length) n = grab(pseudo.join(''), cat, type);
      return n + grab(t, cat, type);
    };
    grabRaw(first.txt, '', '');
    // titles read on earlier runs stay, even when this run's listing does not reach them
    if (known) Object.keys(known).forEach((kk) => {
      const e = known[kk];
      if (!e || srcOf(e) !== srv.key || String(e.url || '').indexOf(origin + '/#oxoo=') !== 0 || !((e.files && e.files.length) || (e.eps && e.eps.length))) return;
      add(e.type, e.url, e.cat, false, null, () => Object.assign({}, extra, { name: e.name, year: e.year, files: e.files, eps: e.eps }));
    });
    // 1) sitemap (OVOO makes one)
    const smQueue = [origin + '/sitemap.xml'], smSeen = new Set();
    while (smQueue.length && smSeen.size < 30 && Date.now() < listUntil) {
      const su = smQueue.shift(); if (smSeen.has(su)) continue; smSeen.add(su);
      const r = await peekUrl(su, 15000); opened++;
      if (!r || !r.txt || r.status >= 400) continue;
      const locs = (r.txt.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi) || []).map((x) => x.replace(/<\/?loc>/gi, '').trim());
      locs.filter((l) => /\.xml(\?|$)/i.test(l)).forEach((l) => { try { if (new URL(l).host === new URL(origin).host) smQueue.push(l); } catch (e) {} });
      grabRaw(locs.filter((l) => /\/watch\//i.test(l)).map((l) => '<a href="' + l + '"></a>').join(''), '', '');
    }
    if (items.size) console.log('  ' + srv.label + ': ' + items.size + ' titles in its sitemap');
    // 2) the list pages' own data requests (filter_movies/<page>, filter_tvseries/<page>)
    const filters = [];
    for (const [sp, cat, type] of [['/movies.html', 'Movies', 'movie'], ['/tv-series.html', 'TV Series', 'series']]) {
      const r = sp === '/movies.html' && /movies\.html/.test(first.url || '') ? first : await peekUrl(origin + sp, 10000); opened++;
      const fu = r && (r.txt.match(/url:\s*["']([^"']*filter_[a-z]+\/)["']\s*\+\s*page/i) || [])[1];
      if (r) grabRaw(r.txt, cat, type);
      if (fu) filters.push([new URL(fu, origin + '/').href, cat, type]);
    }
    // each list gets its share of the time; the newest pages first, then on from where the last run stopped
    const curFile = path.join(path.dirname(CFG.indexFile), 'dhaka-oxoo-' + srv.key + '.json');
    let cur = {}; try { cur = JSON.parse(fs.readFileSync(curFile, 'utf8')); } catch (e) {}
    const t0 = Date.now(), share = (listUntil - t0) / Math.max(1, filters.length);
    for (let fi = 0; fi < filters.length; fi++) {
      const [fu, cat, type] = filters[fi];
      const fUntil = t0 + share * (fi + 1);
      let empty = 0, last = 0;
      const pagesToRead = [1, 2, 3, 4, 5];
      // after one complete pass only the newest pages are read (full pass again once a week): less work for the phone
      const doneAt = (cur.done || {})[fu] || 0;
      if (full) for (let p = 6; p <= 3000; p++) pagesToRead.push(p);
      else if (Date.now() - doneAt > 7 * 24 * 3600 * 1000) for (let p = Math.max(6, (cur[fu] || 0) + 1); p <= 3000; p++) pagesToRead.push(p);
      let pi = 0;
      await Promise.all(Array.from({ length: full ? 4 : 1 }, async () => { while (pi < pagesToRead.length) {
        const p = pagesToRead[pi++];
        if (Date.now() >= fUntil || empty >= 2) break;
        let txt = '';
        try {
          const body = 'action=fetch_data&minimum_rating=0&maximum_rating=10&category=&country=&language=&sort=&page=' + p;
          const r = await fetch(fu + p, { method: 'POST', headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body, signal: AbortSignal.timeout(12000) });
          txt = await r.text();
        } catch (e) {}
        opened++;
        if (p === 1) apiSample(srv.label, fu + '1', txt);
        if (!grabRaw(txt, cat, type)) empty++; else { empty = 0; last = Math.max(last, p); }
      } }));
      if (empty >= 2 && pagesToRead.length > 5) { cur.done = cur.done || {}; cur.done[fu] = Date.now(); cur[fu] = 0; }
      else if (pagesToRead.length > 5) cur[fu] = last;
    }
    try { fs.writeFileSync(curFile, JSON.stringify(cur)); } catch (e) {}
    const sections = full ? [] : [[origin + '/movies.html', 'Movies', 'movie'], [origin + '/tv-series.html', 'TV Series', 'series']];
    for (const [u, cat, type] of sections) {
      // walk the section's own page links (page numbers), however the site writes them
      const seen = new Set([u]), queue = [u];
      const sec = u.replace(/\.html$/, '');
      while (queue.length && Date.now() < listUntil && seen.size <= 800) {
        const pu = queue.shift();
        const r = await peekUrl(pu, 10000); opened++;
        if (!r || !r.txt) continue;
        grab(r.txt, cat, type);
        pageLinks(r.txt, pu).forEach((l) => {
          const h = l.href.split('#')[0];
          if (seen.has(h) || h.indexOf(sec) !== 0) return;
          if (!/[?&](page|per_page|p)=\d+|\/page\/\d+|\/\d+(\.html)?$/i.test(h)) return;
          seen.add(h); queue.push(h);
        });
      }
    }
  } else if (kind === 'cms') {
    const grab = (html, cat) => {
      let n = 0;
      // cards can be long (cineplexbd: poster, play button, IMDb badge before </a>), so these links are read here
      // with a wider window than pageLinks; key = page + id (the extra &h= is dropped)
      const cards = [], cre = /<a\s[^>]*href\s*=\s*["']([^"'#]*(?:t?view|t?watch)\.php\?id=\d+[^"'#]*)["'][^>]*>([\s\S]{0,4000}?)<\/a>/gi;
      let cm;
      while ((cm = cre.exec(html))) {
        let href; try { href = new URL(cm[1].replace(/&amp;/g, '&'), base).href; } catch (e) { continue; }
        const inner = cm[2];
        cards.push({ href: href.replace(/&h=[^&]*$/, ''), alt: ((inner.match(/alt\s*=\s*["']([^"']+)["']/i) || [])[1] || '').trim(),
          text: inner.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim() });
      }
      // khulnaplex.net: <div onclick="openMovie(123)"> / openSeries(45) cards -> watch.php?id=…&type=movie|series
      const ore = /onclick\s*=\s*["']\s*open(Movie|Series)\(\s*(?:['"]|&#0?39;|&quot;)*([\w-]+?)(?:['"]|&#0?39;|&quot;)*\s*\)[^>]*>([\s\S]{0,2500})/gi;
      while ((cm = ore.exec(html))) {
        // the card ends where the next card starts (or after 2500 characters); the search goes on from there
        let inner = cm[3];
        const cut = inner.search(/onclick\s*=\s*["']\s*open(?:Movie|Series)\(/i);
        if (cut >= 0) { inner = inner.slice(0, cut); ore.lastIndex = cm.index + cm[0].length - cm[3].length + cut; }
        const tv = /series/i.test(cm[1]);
        const head = (inner.match(/<h\d[^>]*>([\s\S]*?)<\/h\d>/i) || [])[1] || '';
        cards.push({ href: new URL('watch.php?id=' + encodeURIComponent(cm[2]) + (tv ? '&type=series&season=1&episode=1' : '&type=movie'), base).href,
          alt: ((inner.match(/alt\s*=\s*["']([^"']+)["']/i) || [])[1] || '').trim(),
          text: (head || inner).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim().slice(0, 150), tv });
      }
      cards.forEach((l) => {
        if (/^(imdb|play|poster)$/i.test(l.alt)) l.alt = '';
        const m = l.href.match(/(t?view|t?watch)\.php\?id=(\d+)/i);
        if (!m || items.has(l.href)) return;
        const title = (l.alt || l.text.replace(/\b(19|20)\d{2}\b.*$/, '').replace(/^\s*#?\d+\s+/, '')).trim();
        if (!title || title.length > 200) return;
        items.set(l.href, { ref: l.href, title, year: (l.text.match(/\b(19|20)\d{2}\b/) || [])[0] || '', type: l.tv || /^t(view|watch)$/i.test(m[1]) || /[?&]type=series/i.test(l.href) || /tv|series|show/i.test(cat) ? 'series' : 'movie', cat });
        n++;
      });
      return n;
    };
    grab(first.txt, '');
    if (/load_more_movies\.php/i.test(first.txt)) {
      for (let off = 0; off < 20000 && Date.now() < until; off += 24) {
        const r = await peekUrl(new URL('load_more_movies.php?offset=' + off, base).href, 10000);
        opened++;
        if (!r || !grab(r.txt, '')) break;
      }
    }
    const cats = new Map();
    pageLinks(first.txt, base).forEach((l) => { if (l.href.indexOf(origin) === 0 && /category|tcategory|genre|type=|\/(movies|series|tvs)\.php$/i.test(l.href) && l.text && l.text.length < 60) cats.set(l.href, l.text); });
    // big sites (cineplexbd: 32,000 titles on 2,340 list pages) used all the time on lists, leaving 16 films read
    // (2026-12-24): lists get 35% of the time; each list reads its first 3 pages (new titles), then goes on from the
    // page the last run reached (~/.dhaka-cms-pages.json) and starts over once it reaches the end
    KEEP_SRC.add(srv.key);
    const pagesF = path.join(os.homedir(), '.dhaka-cms-pages.json');
    let pagesAt = {}; try { pagesAt = JSON.parse(fs.readFileSync(pagesF, 'utf8')); } catch (e) {}
    const listUntil = Date.now() + Math.max(60000, (until - Date.now()) * (full ? 0.5 : 0.35));
    const pageUrl = (u, p) => p === 1 ? u : u + (u.indexOf('?') >= 0 ? '&' : '?') + 'page=' + p;
    // the lists take turns being first (a big first list used to take all the time every run), and a page that did
    // not load keeps the saved place (only a page with no new titles counts as the end)
    const catList = Array.from(cats);
    const turnKey = '__turn ' + origin, start = catList.length ? (pagesAt[turnKey] || 0) % catList.length : 0;
    pagesAt[turnKey] = start + 1;
    for (const [u, cat] of catList.slice(start).concat(catList.slice(0, start))) {
      if (Date.now() > listUntil) break;
      let end = false, failed = false;
      for (let p = 1; p <= 3 && Date.now() < listUntil; p++) { const r = await peekUrl(pageUrl(u, p), 10000); opened++; if (!r) { failed = true; break; } if (!grab(r.txt, cat)) { end = true; break; } }
      if (failed) continue;
      if (end) { delete pagesAt[u]; continue; }
      let p = Math.max(4, (pagesAt[u] || 0) + 1);
      for (; p <= 3000 && Date.now() < listUntil; p++) {
        const r = await peekUrl(pageUrl(u, p), 10000); opened++;
        if (!r) { failed = true; break; }
        if (!grab(r.txt, cat)) { end = true; break; }
      }
      if (end) delete pagesAt[u]; else pagesAt[u] = p - 1;
    }
    try { fs.writeFileSync(pagesF, JSON.stringify(pagesAt)); } catch (e) {}
  } else if (kind === 'softin') {
    // the server gives a session code to its own customers (in its address or page); no password involved
    const sess = ((first.url || '').match(/[?&]session=([A-Za-z0-9]{16,128})/) || first.txt.match(/[?&]session=([A-Za-z0-9]{16,128})/) || [])[1];
    if (!sess) { console.log(srv.label + ': this site gives no session code on this network, skipped.'); return true; }
    srv.session = sess;
    const dash = (cat, p) => origin + '/dashboard.php?session=' + sess + '&category=' + cat + (p > 1 ? '&page=' + p : '');
    const r0 = await peekUrl(dash(0, 1), 10000);
    const cats = new Map();
    pageLinks((r0 && r0.txt) || '', origin + '/').forEach((l) => { const m = l.href.match(/[?&]category=(\d+)/); if (m && m[1] !== '0') cats.set(m[1], l.text.replace(/[\d,]+$/, '').trim()); });
    const grab = (html, cat) => {
      let n = 0;
      pageLinks(html, origin + '/').forEach((l) => {
        const m = l.href.match(/player\.php\?[^#]*play=(\d+)/);
        if (!m || items.has(m[1])) return;
        const title = l.alt || l.text;
        if (!title) return;
        items.set(m[1], { ref: m[1], title, year: (title.match(/\b(19|20)\d{2}\b/) || [])[0] || '', type: /S\d{1,2}E\d|season|serial|tv show|wwe|award/i.test(title + ' ' + cat) ? 'series' : 'movie', cat });
        n++;
      });
      return n;
    };
    grab((r0 && r0.txt) || '', 'Latest');
    for (const [c, cat] of cats) {
      if (/software|games?|e-?books?|anti ?virus|browser|developer|office|utility|^os$/i.test(cat)) continue;
      for (let p = 1; p <= 400 && Date.now() < until; p++) { const r = await peekUrl(dash(c, p), 10000); opened++; if (!r || !grab(r.txt, cat)) break; }
    }
  }
  console.log('  ' + srv.label + ' (' + kind + '): ' + items.size + ' titles listed');
  // ---- 2. files for each title (titles known from last time are not opened again)
  const todo = [];
  items.forEach((it) => { if (!reuse(it)) todo.push(it); });
  const work = todo.slice(0, maxNew);
  let i = 0;
  await Promise.all(Array.from({ length: full ? 8 : 6 }, async () => {
    while (i < work.length && Date.now() < until) {
      const it = work[i++];
      let files = [], eps = [];
      try {
        if (kind === 'flixhub' && it.type === 'movie') {
          files = [{ file: it.title + '.mp4', url: origin + '/stream/movie/' + it.slug }];
        } else if (kind === 'flixhub') {
          const r = await peekUrl(it.ref, 10000); opened++;
          const vids = new Set(videosIn((r && r.txt) || '', it.ref));
          (((r && r.txt) || '').match(/["'](\/stream\/[^"']+)["']/g) || []).forEach((s) => vids.add(new URL(s.slice(1, -1), it.ref).href));
          const html0 = (r && r.txt) || '';
          const addEp = (v, season, en) => { const f = safeDecode(v.split('?')[0].split('/').pop()); const pe = parseEpisode(f, v); const e2 = en || pe.episode; if (e2 != null && !eps.some((x) => x.url === v)) eps.push({ file: f, url: v, season: season || pe.season || 1, episode: e2 }); };
          vids.forEach((v) => addEp(v));
          // the page's episode list (seen 2026-12-19 on Prison Break): blocks with data-season-number="N", a link
          // /watch/episode/<slug> and alt="Episode K"; the file is /stream/episode/<slug>
          const side = [];
          const sre = /data-season-number=["'](\d+)["'][\s\S]{0,600}?href=["']([^"']*\/watch\/episode\/([^"'?#\/]+))["'][\s\S]{0,800}?alt=["']Episode\s*0*(\d+)["']/gi;
          let sm;
          while ((sm = sre.exec(html0))) side.push({ file: safeDecode(sm[3]), url: origin + '/stream/episode/' + sm[3], season: Number(sm[1]), episode: Number(sm[4]) });
          if (side.length) { const seen = new Set(); eps = side.filter((x) => { const k = x.season + ':' + x.episode; if (seen.has(k)) return false; seen.add(k); return true; }); }
          // more titles: series / movies linked from this page that the lists did not show (the TV list is not paged)
          pageLinks(html0, it.ref).forEach((l) => {
            const m2 = l.href.match(/\/watch\/(movie|series)\/([^/?#]+)/i);
            if (!m2 || items.has(l.href) || l.href.indexOf(origin) !== 0) return;
            const t2 = (l.alt || l.text || '').trim();
            const n2 = { ref: l.href, slug: m2[2], title: t2 && !/^(watch( now)?|play( now)?|details|more)$/i.test(t2) ? t2 : safeDecode(m2[2]).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), year: '', type: m2[1].toLowerCase() === 'movie' ? 'movie' : 'series', cat: '' };
            items.set(l.href, n2);
            if (!reuse(n2) && work.length < maxNew) work.push(n2);
          });
          // other episodes / seasons: links on the page to episode pages (/watch/episode/.., ?episode=, ?season=)
          const epPages = new Map();
          if (side.length) epPages.set = () => epPages;   // the list above already has every episode
          pageLinks(html0, it.ref).forEach((l) => { const h = l.href; if (h.indexOf(origin) === 0 && h !== it.ref && /\/(watch\/)?episodes?\/|[?&](episode|ep|season|s)=|\/season[-/]?\d/i.test(h)) epPages.set(h, l.text); });
          for (const [h, text] of Array.from(epPages).slice(0, 150)) {
            if (Date.now() > until) break;
            const pr = await peekUrl(h, 10000); opened++;
            const t = (pr && pr.txt) || '';
            const q = new URL(h).searchParams;
            const sn = Number(q.get('season') || q.get('s') || (String(text + ' ' + h).match(/season[ _-]*0*(\d+)/i) || [])[1]) || 0;
            const en = Number(q.get('episode') || q.get('ep') || (String(text).match(/(?:E|Ep|Episode)\s*-?\s*0*(\d+)/i) || [])[1]) || 0;
            const pv = new Set(videosIn(t, h)); (t.match(/["'](\/stream\/[^"']+)["']/g) || []).forEach((x) => pv.add(new URL(x.slice(1, -1), h).href));
            pv.forEach((v) => addEp(v, sn, pv.size === 1 ? en : 0));
          }
          // numbered episode files (/stream/episode/episode-1-78): try episode-2-78, -3-78 ... while they answer
          const one = !side.length && eps.length <= 1 && eps[0] && eps[0].url.match(/^(.*\/episode-)(\d+)(-\d+)$/);
          if (one) {
            let miss = 0;
            for (let n = Number(one[2]) + 1; n < 400 && miss < 2 && Date.now() < until; n++) {
              const u = one[1] + n + one[3];
              let ok = false;
              try { const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 6000); const hr = await fetch(u, { method: 'HEAD', redirect: 'follow', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } }); clearTimeout(tm);
                ok = (hr.status === 200 || hr.status === 206) && !/text\/html/i.test(hr.headers.get('content-type') || ''); } catch (e) {}
              opened++;
              if (ok) { miss = 0; eps.push({ file: 'episode-' + n + one[3], url: u, season: eps[0].season || 1, episode: n }); } else miss++;
            }
          }
        } else if (kind === 'oxoo') {
          const r = await peekUrl(it.ref, 10000); opened++;
          const html = (r && r.txt) || '';
          const ovoo = (t, b) => { const out = []; const re = /"(?:source|src|file)"\s*:\s*"((?:[^"\\]|\\.)*)"/g; let m; while ((m = re.exec(t))) { try { const v = JSON.parse('"' + m[1] + '"'); if (/^https?:\/\/|^\//.test(v) && /\.(m3u8|mp4|mkv|webm|m4v)(\?|$)|\/download\//i.test(v)) out.push(new URL(v.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29'), b).href); } catch (e) {} } return out; };
          const both = (t, b) => Array.from(new Set(ovoo(t, b).concat(videosIn(t, b))));
          const vids = both(html, it.ref);
          // series: episode links on the page (same page with a key / episode in its address, or episode pages)
          const epLinks = new Map();
          pageLinks(html, it.ref).forEach((l) => {
            const h = l.href.split('#')[0];
            if (h.indexOf(origin) !== 0 || h === it.ref) return;
            if (/^server\s*#?\s*\d+$/i.test(String(l.text).trim()) && it.type === 'movie') return;   // other servers of the same movie
            if (h.indexOf(it.ref + '?') === 0 || (/\/watch\//i.test(h) && h.indexOf('/watch/' + it.slug) >= 0 && h !== it.ref) || /episode/i.test(l.text) && /\/watch\//.test(h)) epLinks.set(h, l.text);
          });
          if (epLinks.size) {
            let season = 1;
            for (const [h, text] of Array.from(epLinks).slice(0, 120)) {
              const q = new URL(h).searchParams;
              const se = (text.match(/S(?:eason)?\s*0*(\d+)/i) || [])[1];
              const en = Number((text.match(/(?:E|Ep|Episode)\s*-?\s*0*(\d+)/i) || [])[1] || q.get('ep') || q.get('episode')) || 0;
              if (se) season = Number(se);
              const pr = await peekUrl(h, 10000); opened++;
              const pv = both((pr && pr.txt) || '', h);
              if (!pv[0]) continue;
              const f = hlsName(pv[0]);
              const pe = parseEpisode(f, pv[0]);
              const e2 = en || pe.episode;
              if (e2 != null) eps.push({ file: f, url: pv[0], season: Number(q.get('season')) || pe.season || season, episode: e2 });
            }
          }
          if (!eps.length && vids.length > 1 && it.type === 'series') vids.forEach((v) => { const f = hlsName(v); const pe = parseEpisode(f, v); if (pe.episode != null) eps.push({ file: f, url: v, season: pe.season || 1, episode: pe.episode }); });
          if (!eps.length) files = vids.filter((v) => !/trailer|youtube/i.test(v)).map((v) => ({ file: hlsName(v), url: v }));
        } else if (kind === 'cms') {
          const r = await peekUrl(it.ref, 10000); opened++;
          const html = (r && r.txt) || '';
          let vids = videosIn(html, it.ref);
          // player / episode links of THIS title only (cineplexbd pages also link other films' watch.php?id=…: those
          // were opened and their videos added to this film until 2026-12-24)
          // a "movie" whose video is an episode (cineplexbd web series: Shree-S1E1.mp4) is a series: open its episode links
          if (it.type === 'movie' && vids.some((v) => /S\d{1,2}[ ._-]*E\d{1,3}/i.test(safeDecode(v.split('?')[0])))) it.type = 'series';
          const idOf = (h) => { const m = h.match(/(?:t?view|t?watch)\.php\?(?:[^#]*&)?id=([\w-]+)/i); return m ? m[1] : null; };
          const ownId = idOf(it.ref);
          const players = it.type === 'movie' && vids.length ? [] : pageLinks(html, it.ref).map((l) => l.href.split('#')[0]).filter((h) => /player\.php|play\.php|watch|stream/i.test(h) && h.indexOf(origin) === 0 && h !== it.ref && (!idOf(h) || idOf(h) === ownId));
          for (const pl of Array.from(new Set(players)).slice(0, it.type === 'series' ? 60 : 4)) {
            const pr = await peekUrl(pl, 10000); opened++;
            const pv = videosIn((pr && pr.txt) || '', pl);
            const q = new URL(pl).searchParams, ep = Number(q.get('ep') || q.get('episode'));
            if (it.type === 'series' && ep && pv[0]) eps.push({ file: (() => { const sg = pv[0].split('?')[0].split('/'); const k = sg.findIndex((x) => /\.(mp4|mkv|avi)$/i.test(safeDecode(x))); return safeDecode(k >= 0 ? sg[k] : sg.pop()); })(), url: pv[0], season: Number(q.get('season')) || 1, episode: ep });
            else vids = vids.concat(pv);
          }
          // the title's own page is an episode too (khulnaplex: watch.php?id=…&type=series&season=1&episode=1)
          { const q0 = new URL(it.ref).searchParams, e0 = Number(q0.get('ep') || q0.get('episode')), own = videosIn(html, it.ref)[0];
            if (it.type === 'series' && eps.length && e0 && own && !eps.some((x) => x.episode === e0 && x.season === (Number(q0.get('season')) || 1))) eps.push({ file: safeDecode(own.split('?')[0].split('/').pop()), url: own, season: Number(q0.get('season')) || 1, episode: e0 }); }
          if (it.type === 'series' && eps.length) videosIn(html, it.ref).forEach((v) => { const f = safeDecode(v.split('?')[0].split('/').filter((x) => /\.(mp4|mkv|avi)$/i.test(safeDecode(x))).pop() || v.split('?')[0].split('/').pop()); const pe = parseEpisode(f, v);
            if (pe.episode != null && !eps.some((x) => x.episode === pe.episode && x.season === (pe.season || 1))) eps.push({ file: f, url: v, season: pe.season || 1, episode: pe.episode }); });
          vids = Array.from(new Set(vids));
          if (it.type === 'series' && !eps.length) vids.forEach((v) => { const f = safeDecode(v.split('?')[0].split('/').pop()); const pe = parseEpisode(f, v); if (pe.episode != null) eps.push({ file: f, url: v, season: pe.season || 1, episode: pe.episode }); });
          // HLS made from a file (cineplexbd: /hls/tr4/<folder>/<name>.mp4/master.m3u8): the file name is the .mp4 part
          const nameOf = (v) => { const segs = v.split('?')[0].split('/'); const k = segs.findIndex((x) => /\.(mp4|mkv|avi)$/i.test(safeDecode(x))); return safeDecode(k >= 0 ? segs[k] : segs.pop()); };
          if (!eps.length) files = vids.map((v) => ({ file: nameOf(v), url: v }));
        } else if (kind === 'softin') {
          const r = await peekUrl(origin + '/player.php?session=' + srv.session + '&play=' + it.ref, 10000); opened++;
          const vids = videosIn((r && r.txt) || '', origin + '/');
          if (it.type === 'series' && vids.length > 1) vids.forEach((v, k) => { const f = safeDecode(v.split('?')[0].split('/').pop()); const pe = parseEpisode(f, v); eps.push({ file: f, url: v, season: pe.season || 1, episode: pe.episode != null ? pe.episode : k + 1 }); });
          else files = vids.map((v) => ({ file: safeDecode(v.split('?')[0].split('/').pop()), url: v }));
        }
      } catch (e) {}
      if (eps.length) { it.type = 'series'; putTitle(it, null, eps); fresh++; }
      else if (files.length) { putTitle(it, files.slice(0, 12), null); fresh++; }
    }
  }));
  if (full && i >= work.length) { try { fs.writeFileSync(jpMark, jpFlag || '1'); } catch (e) {} }
  console.log(srv.label + ': ' + items.size + ' titles on the site, ' + fresh + ' new read, ' + reused + ' from last time' +
    (todo.length > work.length ? ', ' + (todo.length - work.length) + ' left for next time' : '') + ' (' + opened + ' pages)');
  return true;
}

// ---------- JSON API sites (CircleFTP / CyberFTP / DhakaFlix style: /api/v2/movies, /api/v2/stream/<id>) ----------
// The exact answers of these servers are not known yet, so the reader is careful: it reads whatever list it gets,
// and keeps a short sample of each answer in ~/dhaka-api-samples.txt (copied to status/ for Claude to check).
const API_SAMPLES = path.join(path.dirname(CFG.indexFile), 'dhaka-api-samples.txt');
function apiSample(label, url, txt) {
  try { fs.appendFileSync(API_SAMPLES, '===== ' + new Date().toISOString() + ' ' + label + ' ' + url.replace(/(api_key|token|session)=[^&]+/ig, '$1=HIDDEN') + '\n' + String(txt || '').slice(0, 1500).replace(/(api_key|token|session)["'=:]+\s*["']?[A-Za-z0-9._-]{8,}/ig, '$1=HIDDEN') + '\n\n'); } catch (e) {}
}
const listOf = (j) => (Array.isArray(j) ? j : (j && (j.data || j.results || j.items || j.movies || j.posts || j.content || (j.data && j.data.items))) || []);
async function crawlApiV2(srv, add, origin) {
  const probe = await peekUrl(origin + '/api/v2/movies?page=1', 10000);
  apiSample(srv.label, origin + '/api/v2/movies?page=1', probe && probe.txt);
  let j0; try { j0 = probe && probe.status === 200 ? JSON.parse(probe.txt) : null; } catch (e) { j0 = null; }
  if (!listOf(j0).length) return false;
  console.log('  ' + srv.label + ': reading its /api/v2 list');
  const extra = { src: srv.key, srcLabel: srv.label };
  const until = Date.now() + 20 * 60000;
  let n = 0, pages = 0;
  for (const kind of ['movies', 'series']) {
    for (let p = 1; p <= 400 && Date.now() < until; p++) {
      const r = p === 1 && kind === 'movies' ? probe : await peekUrl(origin + '/api/v2/' + kind + '?page=' + p, 10000);
      pages++;
      let j; try { j = r && r.status === 200 ? JSON.parse(r.txt) : null; } catch (e) { j = null; }
      if (p === 1 && kind === 'series') apiSample(srv.label, origin + '/api/v2/series?page=1', r && r.txt);
      const items = listOf(j);
      if (!items.length) break;
      items.forEach((it) => {
        const id = it.id || it._id || it.slug;
        const title = it.title || it.name;
        if (!id || !title) return;
        const year = String(it.year || it.release_year || it.releaseYear || it.release_date || '').slice(0, 4);
        const named = jsonVideos(JSON.stringify(it), origin + '/');
        const isTv = kind === 'series' || /series|tv/i.test(String(it.type || it.category || ''));
        const files = named.length ? named.map((x) => ({ file: safeDecode(x.url.split('?')[0].split('/').pop()), url: x.url }))
          : [{ file: title + (year ? ' ' + year : '') + '.mkv', url: origin + '/api/v2/stream/' + id }];
        const tmdb = parseInt(it.tmdb_id || it.tmdbId || it.tmdb, 10) || 0;
        if (isTv) {
          const eps = [];
          files.forEach((f, k) => { const pe = parseEpisode(f.file, f.url); if (pe.episode != null) eps.push({ file: f.file, url: f.url, season: pe.season || 1, episode: pe.episode }); });
          if (!eps.length) return;      // episodes of this kind of list are not known yet: see the samples
          add('series', origin + '/#api=' + encodeURIComponent(id), catFor('series', title + ' ' + (it.category || '')), false, null, (e) => { if (tmdb && !e.tid) e.tid = tmdb; return Object.assign({}, extra, { name: title, year, eps, tmdbHint: tmdb || undefined }); });
        } else {
          add('movie', origin + '/#api=' + encodeURIComponent(id), catFor('movie', title + ' ' + (it.category || '')), false, null, (e) => { if (tmdb && !e.tid) e.tid = tmdb; return Object.assign({}, extra, { name: title, year, files, tmdbHint: tmdb || undefined }); });
        }
        n++;
      });
    }
  }
  console.log(srv.label + ': ' + n + ' titles from its API (' + pages + ' pages)');
  return true;
}

// owner-sent sites that read badly (see addon/sample-sites.txt); also runs alone: node dhaka-addon.js samples repo
async function ownerSamples(repo) {
    // owner-sent sites that read badly: addon/sample-sites.txt (one address per line) -> status/site-samples2.txt,
    // once per change of the file: each page + up to 4 inner pages that look like a title / player / list
    try {
      const lst = fs.readFileSync(path.join(repo, 'addon', 'sample-sites.txt'), 'utf8');
      const mark = path.join(os.homedir(), '.dhaka-samples2'), sig = require('crypto').createHash('md5').update(lst).digest('hex');
      let had = ''; try { had = fs.readFileSync(mark, 'utf8').trim(); } catch (e) {}
      if (had !== sig) {
        const get2 = async (u) => { try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile' }, redirect: 'follow', signal: AbortSignal.timeout(15000) }); return { s: r.status + ' ' + (r.headers.get('content-type') || '') + ' -> ' + r.url, t: await r.text() }; } catch (e) { return { s: 'failed ' + e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : ''), t: '' }; } };
        const slim = (t) => t.replace(/<(style|svg)[\s\S]*?<\/\1>/gi, '').replace(/<script[^>]*>([\s\S]*?)<\/script>/gi, (x, b) => /fetch|ajax|api|\.php|\.json|m3u8|mp4|mkv|video|source|player/i.test(b) ? '<script>' + b.slice(0, 3000) + '</script>' : '').replace(/\s+/g, ' ');
        let out = 'Samples2 ' + new Date().toISOString() + ' on ' + (process.env.DHAKA_NET || '?') + '\n';
        for (const line of lst.split('\n')) {
          const u = line.replace(/#.*/, '').trim(); if (!/^https?:\/\//.test(u)) continue;
          const r = await get2(u); const t = slim(r.t);
          // the start of the page + the parts around players / video files / api calls (v2: pages were cut at 6000)
          const around = (txt) => { const re = /\.mp4|\.mkv|\.m3u8|<video|<source|<iframe|player\(|fluidPlayer|jwplayer|file["']?\s*:|sources?["']?\s*:|\/api\/|fetch\(|axios|baseURL|embed|watch\.php|\/hls\//gi; let m, last = -1e9, outA = []; while ((m = re.exec(txt)) && outA.length < 16) { if (m.index - last < 500) continue; last = m.index; outA.push('… ' + txt.slice(Math.max(0, m.index - 250), m.index + 1200)); } return outA.join('\n'); };
          out += '\n===== ' + u + ' -> ' + r.s + ' (' + r.t.length + ' chars)\n' + t.slice(0, 1500) + '\n' + around(t) + '\n';
          // scripts of the same site (sites drawn by JavaScript keep their api addresses there)
          const jsl = Array.from(new Set((r.t.match(/src=["']([^"']+\.js[^"']*)["']/gi) || []).map((x) => x.replace(/^src=["']|["']$/g, '')))).filter((x) => !/^https?:/i.test(x) || x.indexOf(new URL(u).host) > 0).filter((x) => !/jquery|bootstrap|wp-includes|emoji|swiper|select2|fontawesome/i.test(x)).slice(0, 3);
          for (const j of jsl) { let a; try { a = new URL(j, u).href; } catch (e) { continue; } const rj = await get2(a); out += '\n----- script ' + a + ' -> ' + rj.s + ' (' + rj.t.length + ' chars)\n' + around(rj.t) + '\n----- quoted words in it about series / api\n' + Array.from(new Set(rj.t.match(/["'`][^"'`\s]{2,80}["'`]/g) || [])).filter((q) => /series|tvshow|tv_show|tv-show|shows|\/movies|movies\/|\/api|api\/|endpoint|baseurl/i.test(q) && q.length < 60).slice(0, 150).join(' ') + '\n'; }
          const inner = Array.from(new Set((r.t.match(/href=["']([^"'#]+)["']/gi) || []).map((x) => x.replace(/^href=["']|["']$/g, '').replace(/&amp;/g, '&'))))
            .filter((h) => /view|watch|movie|play|details|stream|video|category|genre|page|list|\.php\?/i.test(h) && !/\.(css|js|png|jpe?g|ico|svg)(\?|$)/i.test(h)).slice(0, 4);
          for (const h of inner) { let a; try { a = new URL(h, r.s.split(' -> ').pop() || u).href; } catch (e) { continue; }
            const r2 = await get2(a); const t2 = slim(r2.t); out += '\n----- ' + a + ' -> ' + r2.s + ' (' + r2.t.length + ' chars)\n' + t2.slice(0, 800) + '\n' + around(t2) + '\n'; }
        }
        fs.mkdirSync(path.join(repo, 'status'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'status', 'site-samples2.txt'), out);
        fs.writeFileSync(mark, sig);
        console.log('Samples of owner-sent sites saved (status/site-samples2.txt).');
      }
    } catch (e) {}
}

// ---------- fmftp-style sites (React page; list at /api/movies?page=N&limit=M: {total,pages,data:[{title,year,
// tmdb_id,imdb_id,url:"/data/disk-1/movies/.../file.mp4",Library:{name,type}}]}) — seen on fmftp.net 2026-12-19 ----------
async function crawlFmApi(srv, add, origin, known) {
  const lim = 100;
  // whole answers (peekUrl keeps only 300 kB; a page of 100 movies with their overviews can be bigger)
  let last = '';
  const getJ = async (u) => {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
      const t = await r.text(); last = r.status + ', ' + t.length + ' chars';
      return r.status === 200 ? JSON.parse(t) : null;
    } catch (e) { last = (last ? last + ', ' : '') + (e.name === 'SyntaxError' ? 'not JSON' : e.message + (e.cause ? ' (' + (e.cause.code || '') + ')' : '')); return null; }
  };
  const get = (p) => getJ(origin + '/api/movies?page=' + p + '&limit=' + lim);
  const j0 = await get(1);
  if (!j0 || !Array.isArray(j0.data) || !j0.data.length || !j0.data.some((x) => x && (x.url || x.file_path))) { console.log(srv.label + ': its movie list did not load (' + last + '); titles from last time are kept.'); return false; }
  const per = j0.data.length, pages = Math.ceil((j0.total || per) / per);
  console.log('  ' + srv.label + ': reading its movie list (' + (j0.total || '?') + ' titles, ' + pages + ' pages of ' + per + ')');
  const extra = { src: srv.key, srcLabel: srv.label };
  KEEP_SRC.add(srv.key);
  const until = capEnd(Date.now() + 12 * 60000);
  let n = 0, got = 0, p = 1, jx = j0;
  const take = (j) => (j.data || []).forEach((it) => {
    const u = it.url || String(it.file_path || '').replace(/^\/var\/www\/html/, '');
    if (!u || !it.title || it.status === 'HIDDEN') return;
    const lib = (it.Library && it.Library.name) || '';
    const isTv = it.Library && /SERIES|TV|SHOW/i.test(String(it.Library.type || ''));
    if (isTv) return;                      // series come from another list (not known yet: see status/site-samples2.txt)
    const url = origin + encodeURI(u).replace(/\[/g, '%5B').replace(/\]/g, '%5D').replace(/#/g, '%23');
    const file = safeDecode(u.split('/').pop());
    const year = it.year ? String(it.year) : '';
    const tmdb = parseInt(it.tmdb_id, 10) || 0;
    add('movie', origin + '/#fm=' + (it.id || encodeURIComponent(u)), catFor('movie', lib + ' ' + u), false, null,
      () => Object.assign({}, extra, { name: it.title, year, files: [{ file, url, size: (it.file && it.file.size) || undefined }], tmdbHint: tmdb || undefined }));
    n++;
  });
  for (;;) {
    take(jx); got++;
    if (++p > pages || Date.now() > until) break;
    jx = await get(p);
    if (!jx || !Array.isArray(jx.data) || !jx.data.length) break;
  }
  console.log(srv.label + ': ' + n + ' movies from its list (' + got + ' of ' + pages + ' pages)');
  // series: /api/tv-shows?page=N&limit=M (same shape, url = show folder), episodes from /api/tv-shows/<id>
  // (any object in the answer with a video url; season/episode from its fields or the file name). Shows already
  // known with episodes are kept as they are; at most 300 shows opened per run.
  const getS = (p) => getJ(origin + '/api/tv-shows?page=' + p + '&limit=' + lim);
  const s0 = await getS(1);
  if (s0 && Array.isArray(s0.data)) {
    const shows = []; let sp = 1, sj = s0; const spages = Math.ceil((s0.total || 1) / (s0.data.length || 1));
    for (;;) { (sj.data || []).forEach((x) => { if (x && x.id && x.title && x.status !== 'HIDDEN') shows.push(x); }); if (++sp > spages || Date.now() > until) break; sj = await getS(sp); if (!sj || !Array.isArray(sj.data) || !sj.data.length) break; }
    let opened = 0, sn = 0, epUrl = null, refreshed = 0, discoverMiss = 0;
    const epsOf = (j, defSeason) => {
      const out = [], seen = new Set();
      const walk = (o, season) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach((x) => walk(x, season)); return; }
        const sNo = Number(o.season_number != null ? o.season_number : (o.season != null && typeof o.season !== 'object' ? o.season : NaN));
        const se = isFinite(sNo) && sNo >= 0 ? sNo : season;
        const u = typeof o.url === 'string' ? o.url : (typeof o.file_path === 'string' ? o.file_path.replace(/^\/var\/www\/html/, '') : '');
        if (u && /\.(mp4|mkv|avi|m4v|webm|ts)$/i.test(u)) {
          const file = safeDecode(u.split('/').pop()), pe = parseEpisode(file, u);
          const ep = Number(o.episode_number != null ? o.episode_number : (o.episode != null && typeof o.episode !== 'object' ? o.episode : NaN));
          const e2 = isFinite(ep) && ep > 0 ? ep : pe.episode, s2 = se != null ? se : (pe.season || 1);
          const full = origin + encodeURI(u).replace(/\[/g, '%5B').replace(/\]/g, '%5D').replace(/#/g, '%23');
          if (e2 != null && !seen.has(full)) { seen.add(full); out.push({ file, url: full, season: s2, episode: e2 }); }
        }
        Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === 'object') walk(o[k], se); });
      };
      walk(j, defSeason != null ? defSeason : null);
      return out.sort((a, b) => a.season - b.season || a.episode - b.episode);
    };
    for (const sh of shows) {
      const id = origin + '/#fmtv=' + sh.id;
      const k = known && known[enc(id)];
      // a known show is opened again once a week (or when the list says it changed): new episodes of running series
      const upd = Date.parse(sh.updatedAt || sh.updated_at || '') || 0;
      const stale = k && k.eps && k.eps.length && (Date.now() - (k.listedAt || 0) > 7 * 864e5 || upd > (k.listedAt || 0));
      const useOld = () => { add('series', id, k.cat, false, null, () => k); sn++; };
      if (k && k.eps && k.eps.length && srcOf(k) === srv.key && (!stale || refreshed >= 100)) { useOld(); continue; }
      if (opened >= 300 || Date.now() > until || epUrl === false) { if (k && k.eps && k.eps.length) useOld(); continue; }
      if (stale) refreshed++;
      // the episode list's address is found on the first show (the show's own answer has no episodes: 2026-12-21)
      // /api/tv-shows/<id>/episodes answers 500 "Unknown column 'NaN'" without a season (2026-12-23): {s} = season number
      const tries = epUrl ? [epUrl] : ['/api/tv-shows/{id}/episodes?season={s}', '/api/tv-shows/{id}/episodes?season_number={s}',
        '/api/tv-shows/{id}/episodes?seasonNumber={s}', '/api/tv-shows/{id}/seasons/{s}/episodes', '/api/tv-shows/{id}/season/{s}',
        '/api/tv-shows/{id}/{s}/episodes', '/api/tv-shows/{id}/episodes', '/api/tv-shows/{id}/seasons', '/api/episodes?tv_show_id={id}',
        '/api/episodes?tvShowId={id}', '/api/episodes?show_id={id}', '/api/seasons?tv_show_id={id}', '/api/tv-shows/{id}?include=episodes', '/api/tv-shows/{id}'];
      const one = async (t, sNo) => {
        const r = await peekUrl(origin + t.replace('{id}', sh.id).replace('{s}', sNo), 15000); opened++;
        let j = null; try { j = r && r.status === 200 ? JSON.parse(r.txt) : null; } catch (e) {}
        return j ? epsOf(j, /\{s\}/.test(t) ? sNo : null) : [];
      };
      let eps = [];
      for (const t of tries) {
        eps = await one(t, 1);
        if (!eps.length) continue;
        if (!epUrl) { epUrl = t; console.log('  ' + srv.label + ': episodes found at ' + t); }
        if (/\{s\}/.test(t)) for (let sNo = 2, miss = 0; sNo <= 40 && miss < 1; sNo++) { const more = await one(t, sNo); if (more.length) eps = eps.concat(more); else miss++; }
        break;
      }
      { const seen = new Set(); eps = eps.filter((x) => { const k = x.season + ':' + x.episode; if (seen.has(k)) return false; seen.add(k); return true; }); }
      // one show without episodes must not stop the others: the address is looked for on up to 5 shows
      if (!epUrl && ++discoverMiss >= 5) { epUrl = false; console.log('  ' + srv.label + ': no episode list found for its series (tried ' + tries.length + ' addresses on 5 shows)'); }
      if (!eps.length) { if (k && k.eps && k.eps.length) useOld(); continue; }
      if (k && k.eps && eps.length > k.eps.length) console.log('  ' + srv.label + ': ' + sh.title + ': ' + (eps.length - k.eps.length) + ' new episodes');
      const lib = (sh.Library && sh.Library.name) || '';
      add('series', id, catFor('series', lib + ' ' + (sh.url || '')), false, null,
        () => Object.assign({}, extra, { name: sh.title, year: sh.year ? String(sh.year) : '', eps, listedAt: Date.now(), tmdbHint: parseInt(sh.tmdb_id, 10) || undefined }));
      sn++;
    }
    console.log(srv.label + ': ' + sn + ' series of ' + shows.length + ' (' + opened + ' opened this run, ' + refreshed + ' known series checked for new episodes)');
  }
  return true;
}

// CircleFTP's public JSON list (new.circleftp.net:5000, no login; the Marza Stream app and our plugin read it too):
// GET /api/posts?limit=N&page=P = {posts:[{id,name|title,type:"singleVideo"|"series",quality,year}]},
// GET /api/posts/<id> = {content: "<file link>" | [{seasonName,episodes:[{title,link}]}]}. Read once per run (several
// Circle hosts are in the list); titles known with files/episodes are kept, ≤1500 new details per run, 10 minutes.
let circleDone = false;
// readers that do not list a whole site every run (Flixhub search hits, cms lists resumed across runs, API lists cut by
// time): their titles are not removed by the "missing 3 runs" rule (2026-12-30 review: found-once titles were deleted
// after 3 runs). EXTRA_DONE = source keys of titles a reader stored under another key (CircleFTP api) that were read.
const KEEP_SRC = new Set(), EXTRA_DONE = new Set();
// phone battery (2027-01-02: runs had grown to 90 min and Termux used 79% of the battery): RUN_MIN = minutes for the
// whole reading part of a run (0 = no limit); every reader stops at RUN_END, what is left waits for the next run
const RUN_MIN = parseInt(process.env.RUN_MIN || '0', 10);
const RUN_END = RUN_MIN > 0 ? Date.now() + RUN_MIN * 60000 : Infinity;
const capEnd = (t) => Math.min(t, RUN_END);
async function crawlCircleApi(srv, add, known) {
  if (circleDone) return true;
  const api = process.env.CIRCLE_API || 'http://new.circleftp.net:5000/api';
  let origin; try { origin = new URL(api).origin; } catch (e) { return false; }
  const getJ = async (u, ms) => {
    try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(ms || 20000) }); return r.status === 200 ? JSON.parse(await r.text()) : null; } catch (e) { return null; }
  };
  const lim = 50, listOf = (j) => (j && (Array.isArray(j.posts) ? j.posts : Array.isArray(j.data) ? j.data : Array.isArray(j) ? j : null));
  const j0 = await getJ(api + '/posts?limit=' + lim + '&page=1&order=desc');
  if (!listOf(j0) || !listOf(j0).length) return false;
  circleDone = true;
  const label = 'CircleFTP', extra = { src: keyOf(origin + '/'), srcLabel: label };
  KEEP_SRC.add(extra.src); EXTRA_DONE.add(extra.src);
  const until = capEnd(Date.now() + 10 * 60000), posts = [];
  for (let p = 1, j = j0; p <= 2000 && Date.now() < until; ) {
    const l = listOf(j); if (!l || !l.length) break;
    l.forEach((x) => { if (x && x.id != null) posts.push(x); });
    if (l.length < lim / 2) break;
    j = await getJ(api + '/posts?limit=' + lim + '&page=' + (++p) + '&order=desc');
  }
  const seen = new Set(), todo = [], recheck = [];
  let reused = 0, fresh = 0, newEps = 0;
  const idFor = (x) => origin + '/#circle=' + x.id;
  const put = (x, tv, files, eps, epAt) => add(tv ? 'series' : 'movie', idFor(x), catFor(tv ? 'series' : 'movie', String(x.categories || x.category || '') + ' ' + (x.name || x.title)), false, null,
    () => Object.assign({}, extra, { name: cleanName(tidyName(String(x.name || x.title))) || String(x.name || x.title), year: x.year ? String(x.year) : yearOf(String(x.name || x.title)), files, eps, epAt: tv ? (epAt || Date.now()) : undefined,
      tmdbHint: parseInt(x.tmdbId || x.tmdb_id || x.tmdb, 10) || undefined }));
  posts.forEach((x) => {
    if (seen.has(String(x.id))) return; seen.add(String(x.id));
    const tv = /series/i.test(String(x.type || '')), mv = /single|movie|video/i.test(String(x.type || ''));
    if (!tv && !mv) return;
    const k = known && known[enc(idFor(x))];
    // a known series is asked again once a week (or when the list says it changed) for new episodes
    const upd = Date.parse(x.updatedAt || x.updated_at || '') || 0;
    const stale = tv && k && k.eps && k.eps.length && (Date.now() - (k.epAt || 0) > 7 * 864e5 || upd > (k.epAt || 0));
    if (k && ((k.files && k.files.length) || (k.eps && k.eps.length)) && !(stale && recheck.length < 200)) { put(x, tv, k.files, k.eps, k.epAt); reused++; return; }
    (stale ? recheck : todo).push({ x, tv, k });
  });
  let i = 0;
  const maxNew = parseInt(process.env.SITE_NEW || '1500', 10) + recheck.length;
  todo.unshift(...recheck);
  const one = async () => {
    while (i < Math.min(todo.length, maxNew) && Date.now() < until) {
      const { x, tv, k } = todo[i++];
      const d = await getJ(api + '/posts/' + x.id, 15000);
      const keepOld = () => { if (k) { put(x, tv, k.files, k.eps, k.epAt); reused++; } };
      if (!d) { keepOld(); continue; }
      const c = d.content != null ? d.content : d.post && d.post.content;
      if (!tv && typeof c === 'string' && /^https?:/i.test(c)) { put(x, false, [{ file: safeDecode(c.split('?')[0].split('/').pop()), url: c }], undefined); fresh++; continue; }
      if (tv && Array.isArray(c)) {
        const eps = [];
        c.forEach((sn, si) => {
          const sNo = parseInt(String(sn.seasonName || sn.season || '').replace(/\D/g, ''), 10) || si + 1;
          (sn.episodes || []).forEach((ep, ei) => {
            if (!ep || !ep.link || !/^https?:/i.test(ep.link)) return;
            const f = safeDecode(String(ep.link).split('?')[0].split('/').pop());
            const se = (String(ep.title || '') + ' ' + f).match(/S(\d{1,2})\s*E(\d{1,3})/i) || (String(ep.title || '') + ' ' + f).match(/\b(?:E|EP|Ep(?:isode)?)[ ._-]*(\d{1,3})\b()/i);
            const isSE = se && /^S/i.test(se[0]);
            const e = se ? parseInt(isSE ? se[2] : se[1], 10) : ei + 1;
            eps.push({ file: f, url: ep.link, season: isSE ? parseInt(se[1], 10) : sNo, episode: e });
          });
        });
        if (eps.length) { if (k && k.eps && eps.length > k.eps.length) newEps += eps.length - k.eps.length; put(x, true, undefined, eps, Date.now()); fresh++; } else keepOld();
        continue;
      }
      keepOld();
    }
  };
  await Promise.all([one(), one(), one(), one()]);
  for (let r = i; r < todo.length; r++) if (todo[r].k) { const { x, tv, k } = todo[r]; put(x, tv, k.files, k.eps, k.epAt); reused++; }
  console.log(label + ': ' + posts.length + ' titles in its list, ' + fresh + ' read now (' + recheck.length + ' series checked again, ' + newEps + ' new episodes), ' + reused + ' from last time' + (todo.length > i ? ' (' + (todo.length - i) + ' left for next runs)' : ''));
  return true;
}

async function crawlWebsite(srv, add, rememberRoot, known) {
  const start = srv.url;
  let origin;
  try { origin = new URL(start).origin; } catch (e) { return false; }
  const first = await peekUrl(start, 10000);
  if (!first || first.status >= 400) { console.log(srv.label + ': no answer now, its titles from last time are kept.'); return false; }
  console.log('Reading website ' + srv.label + ' ...');
  if (/<div id=["']root["']>\s*<\/div>/i.test(first.txt) || /fmftp/i.test(srv.url)) {
    if (await crawlFmApi(srv, add, origin, known)) return true;
    if (/fmftp/i.test(srv.url)) return false;   // its pages hold nothing without the list; keep last titles
  }
  if (/circleftp/i.test(srv.url) && await crawlCircleApi(srv, add, known)) return true;
  if (/circleftp|cyberftp|dflix|dhakaflix/i.test(srv.url + ' ' + srv.label) || /\/api\/v2\//.test(first.txt)) {
    if (await crawlApiV2(srv, add, origin)) return true;
  }
  const kind = siteKind(first.txt, first.url || start);
  if (kind) return crawlSiteKind(kind, srv, add, known, first);
  // limits, so one big or useless site cannot hold up the whole update:
  // at most 600 pages / 8 minutes per site; give up after 120 pages without a single video link
  const maxPages = parseInt(process.env.WEB_MAX_PAGES || '600', 10);
  const until = Date.now() + parseInt(process.env.WEB_MAX_MIN || '3', 10) * 60000;
  let stopWhy = '';
  const more = () => {
    if (pages >= maxPages) { stopWhy = 'page limit'; return false; }
    if (Date.now() > until) { stopWhy = 'time limit'; return false; }
    if (pages >= 120 && videos.size === 0) { stopWhy = 'no videos on the first 120 pages'; return false; }
    return true;
  };
  const seen = new Set([start]);
  const seenJs = new Set();
  const queue = [start];
  const videos = new Map();       // video url -> { url, file, pageTitle, pageVideos }
  let pages = 0;
  const pageTitleOf = (t) => {
    const og = (t.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || [])[1];
    const h1 = (t.match(/<h1[^>]*>([\s\S]{1,200}?)<\/h1>/i) || [])[1];
    const ti = (t.match(/<title[^>]*>([^<]*)/i) || [])[1];
    return String(og || (h1 && h1.replace(/<[^>]*>/g, ' ')) || ti || '').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
  };
  async function worker() {
    while (queue.length && more()) {
      const url = queue.shift();
      const r = url === start ? first : await peekUrl(url, 8000);
      pages++;
      if (pages % 100 === 0) console.log('  ' + srv.label + ': ' + pages + ' pages, ' + videos.size + ' video links');
      if (!r || r.status >= 400 || !r.txt) continue;
      const t = r.txt;
      const found = [];
      (t.match(VIDEO_URL) || []).forEach((v) => found.push(v.replace(/\\\//g, '/').replace(/\\u0026/g, '&')));
      let m;
      REL_VIDEO.lastIndex = 0;
      while ((m = REL_VIDEO.exec(t))) { try { found.push(new URL(m[1].replace(/&amp;/g, '&'), r.url || url).href); } catch (e) {} }
      // data answers (JSON) from sites that draw their pages with JavaScript: pair each video with its own title
      const named = jsonVideos(t, r.url || url);
      named.forEach((x) => { if (!videos.has(x.url)) videos.set(x.url, { url: x.url, file: safeDecode(x.url.split('?')[0].split('/').pop()), pageTitle: x.title, pageVideos: 1 }); });
      const uniq = Array.from(new Set(found));
      const pt = pageTitleOf(t);
      uniq.forEach((v) => { if (!videos.has(v)) videos.set(v, { url: v, file: safeDecode(v.split('?')[0].split('/').pop()), pageTitle: pt, pageVideos: uniq.length }); });
      // the site's own scripts name the data addresses it loads (api/..., .json, ...php?...): read those too
      const scripts = [];
      const sre = /<script[^>]+src\s*=\s*["']([^"']+)["']/gi;
      while ((m = sre.exec(t))) { try { const su = new URL(m[1], r.url || url).href; if (su.indexOf(origin) === 0 && !seenJs.has(su) && seenJs.size < 15) { seenJs.add(su); scripts.push(su); } } catch (e) {} }
      for (const su of scripts) {
        const js = await peekUrl(su, 15000);
        if (js && js.txt) apiPaths(js.txt).forEach((ap) => { try { const au = new URL(ap, origin + '/').href; if (au.indexOf(origin) === 0 && !seen.has(au)) { seen.add(au); queue.push(au); } } catch (e) {} });
      }
      apiPaths(t).forEach((ap) => { try { const au = new URL(ap, origin + '/').href; if (au.indexOf(origin) === 0 && !seen.has(au)) { seen.add(au); queue.push(au); } } catch (e) {} });
      // more pages of the same site
      const re = /href\s*=\s*["']([^"'#]+)["']/gi;
      while ((m = re.exec(t))) {
        let u;
        try { u = new URL(m[1].replace(/&amp;/g, '&'), r.url || url).href.split('#')[0]; } catch (e) { continue; }
        if (u.indexOf(origin) !== 0 || seen.has(u) || SKIP_PAGE.test(u) || /\.(?:mkv|mp4|avi|m4v|webm|m3u8)(\?|$)/i.test(u)) continue;
        seen.add(u);
        queue.push(u);
      }
    }
  }
  while (queue.length && more()) await Promise.all(Array.from({ length: 8 }, worker));
  // group the files into titles
  const extra = { src: srv.key, srcLabel: srv.label };
  const shows = new Map(), films = new Map();
  videos.forEach((v) => {
    try { const vu = new URL(v.url); const seg = vu.pathname.split('/').filter(Boolean); if (seg.length > 1) rememberRoot(vu.origin + '/' + seg[0] + '/', srv.url); } catch (e) {}
    if (/\bsam?a?ple\b|trailer/i.test(v.file)) return;
    const ep = EP_FILE.test(v.file);
    if (ep) {
      const pe = parseEpisode(v.file, v.url);
      const show = cleanName(v.file.replace(/[ ._-]*(s\d{1,2}[ ._-]?e\d{1,3}|\d{1,2}x\d{2}|episode[ ._-]*\d+|ep[ ._-]?\d{1,3})[\s\S]*$/i, '')) ||
        cleanName(v.pageTitle);
      if (!show || pe.episode == null) return;
      const k = show.toLowerCase();
      if (!shows.has(k)) shows.set(k, { name: show, year: yearOf(v.file) || yearOf(v.pageTitle), eps: [], words: v.pageTitle });
      shows.get(k).eps.push({ file: v.file, url: v.url, season: pe.season || 1, episode: pe.episode });
    } else {
      // a page with only a few files is that movie's own page: its heading is the best name
      const base = v.pageVideos <= 4 && v.pageTitle && !PARKED.test(v.pageTitle) ? v.pageTitle : v.file;
      const name = cleanName(tidyName(base.replace(/\s*[|–-]\s*[^|–-]*$/, ''))) || cleanName(v.file);
      const year = yearOf(base) || yearOf(v.file);
      if (!name) return;
      const k = name.toLowerCase() + '|' + year;
      if (!films.has(k)) films.set(k, { name, year, files: [], words: v.pageTitle + ' ' + v.url });
      films.get(k).files.push({ file: v.file, url: v.url });
    }
  });
  let n = 0;
  films.forEach((f, k) => {
    add('movie', origin + '/#' + encodeURIComponent(k), catFor('movie', f.words), false, null, () => Object.assign({}, extra, { name: f.name, year: f.year, files: f.files.slice(0, 12) }));
    n++;
  });
  shows.forEach((s, k) => {
    add('series', origin + '/#tv-' + encodeURIComponent(k), catFor('series', s.words), false, null, () => Object.assign({}, extra, { name: s.name, year: s.year, eps: s.eps }));
    n++;
  });
  console.log(srv.label + ': ' + pages + ' pages, ' + videos.size + ' video links, ' + n + ' titles' + (stopWhy ? ' (stopped: ' + stopWhy + ')' : ''));
  return true;
}

// is this an Emby or Jellyfin server? does it offer a public user with no password?
async function findEmby(u) {
  let origin;
  try { origin = new URL(u).origin; } catch (e) { return null; }
  for (const base of [origin + '/emby', origin, u.replace(/\/$/, '')]) {
    const r = await peekUrl(base + '/System/Info/Public', 5000);
    let j = null;
    try { j = r && r.status === 200 ? JSON.parse(r.txt) : null; } catch (e) {}
    if (!j || !(j.Version || j.ServerName)) continue;
    const pu = await peekUrl(base + '/Users/Public', 5000);
    let users = [];
    try { users = pu && pu.status === 200 ? JSON.parse(pu.txt) : []; } catch (e) {}
    const open = (Array.isArray(users) ? users : []).find((x) => x && x.Name && x.HasPassword === false);
    return open ? { kind: 'emby', embyBase: base, embyUser: open.Name, name: (j.ServerName || '').trim() || hostLabel(base) }
                : { kind: 'emby-login', embyBase: base, name: (j.ServerName || '').trim() };
  }
  return null;
}
async function crawlEmbyGeneric(srv, add) {
  const auth = 'MediaBrowser Client="DhakaAddon", Device="Termux", DeviceId="dhaka-addon-termux", Version="1.0.0"';
  async function call(p, token, body) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
    try {
      const r = await fetch(srv.base + p, { method: body ? 'POST' : 'GET', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': auth + (token ? ', Token="' + token + '"' : ''), 'Authorization': auth + (token ? ', Token="' + token + '"' : '') },
        body: body ? JSON.stringify(body) : undefined });
      return r.ok ? await r.json() : null;
    } catch (e) { return null; } finally { clearTimeout(t); }
  }
  const login = await call('/Users/AuthenticateByName', '', { Username: srv.user, Pw: '' });
  if (!login || !login.AccessToken) { console.log(srv.label + ': no answer now, its titles from last time are kept.'); return false; }
  const token = login.AccessToken, uid = login.User.Id;
  async function all(type, fields) {
    const out = [];
    for (let start = 0; ; start += 1000) {
      const j = await call('/Users/' + uid + '/Items?Recursive=true&IncludeItemTypes=' + type + '&Fields=' + fields + '&StartIndex=' + start + '&Limit=1000', token);
      if (!j || !j.Items || !j.Items.length) break;
      j.Items.forEach((x) => out.push(x));
      if (out.length >= (j.TotalRecordCount || 0)) break;
    }
    return out;
  }
  console.log('Reading ' + srv.label + ' (Emby / Jellyfin) ...');
  const extra0 = { src: srv.key, srcLabel: srv.label };
  const play = (id) => srv.base + '/Videos/' + id + '/stream?static=true&api_key=' + token;
  const fileOf = (x) => (String(x.Path || '').split(/[\\/]/).pop() || (x.Name + '.mkv'));
  const sizeOfItem = (x) => ((x.MediaSources && x.MediaSources[0]) || {}).Size || 0;
  let found = 0;
  for (const x of await all('Movie', 'Path,ProviderIds,ProductionYear,MediaSources')) {
    const tid = parseInt((x.ProviderIds || {}).Tmdb, 10) || 0;
    add('movie', srv.base + '/Items/' + x.Id, catFor('movie', x.Path || ''), true, null, (e) => { if (tid && !e.tid) e.tid = tid; return Object.assign({}, extra0, {
      name: x.Name, year: x.ProductionYear ? String(x.ProductionYear) : '', tmdbHint: tid || undefined,
      files: [{ file: fileOf(x), url: play(x.Id), size: sizeOfItem(x) }]
    }); });
    found++;
  }
  const shows = await all('Series', 'Path,ProviderIds,ProductionYear');
  if (shows.length) {
    const eps = await all('Episode', 'Path,MediaSources,ParentIndexNumber,IndexNumber,SeriesId');
    const bySeries = {};
    eps.forEach((x) => { if (x.SeriesId && x.IndexNumber != null) (bySeries[x.SeriesId] = bySeries[x.SeriesId] || []).push(x); });
    for (const sh of shows) {
      const list = bySeries[sh.Id] || [];
      if (!list.length) continue;
      const tid = parseInt((sh.ProviderIds || {}).Tmdb, 10) || 0;
      add('series', srv.base + '/Items/' + sh.Id, catFor('series', sh.Path || ''), false, null, (e) => { if (tid && !e.tid) e.tid = tid; return Object.assign({}, extra0, {
        name: sh.Name, year: sh.ProductionYear ? String(sh.ProductionYear) : '', tmdbHint: tid || undefined,
        eps: list.map((x) => ({ file: fileOf(x), url: play(x.Id), season: x.ParentIndexNumber || 1, episode: x.IndexNumber, size: sizeOfItem(x) }))
      }); });
      found++;
    }
  }
  console.log(srv.label + ': ' + found + ' titles');
  return true;
}

// folder words -> row
function catFor(type, words) {
  const w = String(words).toLowerCase();
  if (type === 'series') {
    if (/anim|cartoon/.test(w)) return 'Animes';
    if (/korean|k-?drama/.test(w)) return 'Korean';
    if (/turkish/.test(w)) return 'Turkish';
    if (/bangla|bengali|kolkata/.test(w)) return 'Indian_Bangla';
    if (/hindi|bollywood|indian/.test(w)) return 'Hindi';
    return 'English';
  }
  if (/anim|cartoon/.test(w)) return 'Animation';
  if (/bangla|bengali|kolkata|dhallywood/.test(w)) return 'Indian_Bangla';
  if (/tamil|telugu|malayalam|kannada|south/.test(w)) return 'South_Indian';
  if (/hindi|bollywood/.test(w)) return 'Bollywood';
  if (/english|hollywood/.test(w)) return 'Hollywood';
  return 'Others_Language';
}
const CONTAINER_NAME = /^\(?(19|20)\d\d\)?$|^\(?(19|20)\d\d\)?\s*(&|-|and|to)|^(19|20)\d\d\s*-\s*(19|20)\d\d|movies?$|series$|shows?$|collection|dual audio|dubbed|^(4k|2160p|1080p|720p|480p)$|^[a-z0-9]$|^[a-z]\s*-\s*[a-z]$|^(english|hindi|bangla|bengali|tamil|telugu|korean|chinese|japanese|anime|animation|hollywood|bollywood|tollywood|kolkata|foreign|others?|new|latest|ftp-?\d*|hdd\d*|disk\d*|d\d+|data\d*|media\d*|server\d*)$/i;
const EP_FILE = /s\d{1,2}[ ._-]?e\d{1,3}|(?:^|[^0-9])\d{1,2}x\d{2}(?![0-9])|\bepisode\b|\bep[ ._-]?\d{1,3}\b/i;
async function crawlGeneric(srv, add, known) {
  const root = await list(srv.url);
  if (!root.dirs.length && !root.files.length) { console.log(srv.label + ': no answer now, its titles from last time are kept.'); return false; }
  console.log('Reading ' + srv.label + ' ...');
  const extra = { src: srv.key, srcLabel: srv.label };
  const queue = [{ url: srv.url, depth: 0, name: '', words: '', parent: null }];
  let pages = 0, found = 0;
  const maxPages = parseInt(process.env.BDIX_MAX_PAGES || '30000', 10);
  async function worker() {
    while (queue.length && pages <= maxPages) {
      const job = queue.shift();
      pages++;
      const { dirs, files } = await list(job.url);
      const seasonDirs = dirs.filter((d) => SEASON_DIR.test(d.name));
      const epFiles = files.filter((f) => EP_FILE.test(f.name));
      // a "Season 1" folder: the show is its parent
      if (job.depth > 1 && SEASON_DIR.test(job.name) && files.length && job.parent) { add('series', job.parent.url, catFor('series', job.parent.words), false, null, extra); found++; continue; }
      if (job.depth > 0 && !CONTAINER_NAME.test(job.name) && (seasonDirs.length || epFiles.length >= 2)) { add('series', job.url, catFor('series', job.words), false, null, extra); found++; continue; }
      if (job.depth > 0 && files.length && files.length <= 8 && !CONTAINER_NAME.test(job.name)) { add('movie', job.url, catFor('movie', job.words), false, files, extra); found++; continue; }
      for (const f of files) if (!EP_FILE.test(f.name)) { add('movie', f.url, catFor('movie', job.words), true, null, extra); found++; }
      if (job.depth >= 7) continue;
      for (const d of dirs) {
        if (JUNK_DIR.test(d.name)) continue;
        const k = known && known[enc(d.url)];
        // a folder remembered as a title is not opened again, unless its name is a section ("English", "Hindi",
        // "2024", "Movies"): an old rule once kept ftp.ctgfun.com/English/ as ONE series and its films were never read
        if (k && !k.isFile && srcOf(k) === srv.key && !CONTAINER_NAME.test(safeDecode(d.name).trim())) { add(k.type, d.url, k.cat, false, k.files && k.files.map((f) => ({ name: f.file, url: f.url, size: f.size })), extra); continue; }
        queue.push({ url: d.url, depth: job.depth + 1, name: d.name, words: job.words + ' ' + d.name, parent: { url: job.url, words: job.words } });
      }
    }
  }
  while (true) {
    await Promise.all(Array.from({ length: CFG.parallel }, worker));
    if (!queue.length || pages > maxPages) break;
  }
  console.log(srv.label + ': ' + found + ' titles' + (pages > maxPages ? ' (stopped at ' + maxPages + ' folder pages)' : ''));
  return true;
}

// the same title on more than one server: one card in Nuvio, all links on its page
function linkMirrors() {
  const groups = new Map();
  index.forEach((e) => { delete e.dup; delete e.mirrors; delete e.hide; });
  // corrections win over every other match (server metadata, name search): the title joins the right card
  index.forEach((e) => {
    const fx = fixFor(e);
    if (!fx || !fx.tmdb || e.tid === fx.tmdb) return;
    const right = index.find((x) => x !== e && x.tid === fx.tmdb && x.type === e.type);
    e.tid = fx.tmdb;
    if (right) { e.poster = right.poster; e.background = right.background; e.description = right.description; e.det = right.det; }
    else e.posterTried = false;
  });
  index.forEach((e) => {
    const k = e.tid ? e.type + ':' + e.tid : '';
    if (!k) return;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  });
  let n = 0;
  groups.forEach((g) => {
    if (g.length < 2) return;
    // Dhaka Movie first, then the one with a poster and details
    const rank = (x) => (srcOf(x) === 'dm' ? 0 : srcOf(x) === 'fs10' ? 1 : 2);
    g.sort((a, b) => rank(a) - rank(b) || (b.det ? 1 : 0) - (a.det ? 1 : 0) || (b.poster ? 1 : 0) - (a.poster ? 1 : 0));
    const p = g[0];
    p.mirrors = g.slice(1).map((x) => x.id);
    g.slice(1).forEach((x) => { x.dup = p.id; n++; });
  });
  // titles TMDB does not know: same type + name + year as another card → one card (no duplicate cards)
  const nk = (e) => (e.year ? e.type + '|' + String(e.name || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ').trim() + '|' + e.year : '');
  const byName = new Map();
  index.forEach((e) => { if (e.dup || !e.tid) return; const k = nk(e); if (!k) return; const v = byName.get(k); if (!v) byName.set(k, e); else if (v.tid !== e.tid) byName.set(k, null); });
  index.forEach((e) => {
    if (e.dup || e.tid) return;
    const k = nk(e); if (!k || k.split('|')[1].length < 2) return;
    const p = byName.get(k);
    if (p === null) return;                      // two different films share the name: leave it
    if (!p) { byName.set(k, e); return; }        // first of its name: it is the card
    (p.mirrors = p.mirrors || []).push(e.id); e.dup = p.id; n++;
  });
  // titles from auto-found servers that TMDB does not know stay off the rows (their names are often junk)
  index.forEach((e) => { if (!e.dup && !e.tid && /^bx/.test(srcOf(e))) e.hide = 1; });
  tidMap = null;
  return n;
}

// posters and details for titles that have none yet, then the weekly second try
async function postersPhase() {
    // posters, a few at a time
  // a correction changed: match that title again
  index.forEach((e) => { const fx = fixFor(e); if (fx && fx.tmdb && e.tid !== fx.tmdb) e.posterTried = false; });
  const todo = index.filter((e) => !e.posterTried && !e.dup);
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < todo.length) { const e = todo[i++]; await tmdbPoster(e); e.retryAt = Date.now(); if (i % 200 === 0) { save(); console.log('  posters: ' + i + ' / ' + todo.length); } }
  }));
  // one more try for every title still without a poster (new name cleaning, 2026-12-13)
  const again3 = index.filter((e) => !e.poster && !e.dup && e.posterTried && !e.prefixRetry).slice(0, 3000);
  if (again3.length) {
    let j = 0, got = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (j < again3.length) { const e = again3[j++]; e.posterTried = false; await tmdbPoster(e); if (e.posterTried) e.prefixRetry = 1; if (e.poster) got++; }
    }));
    console.log('Titles without a poster tried again with cleaned names: ' + again3.length + ', poster now: ' + got + '.');
  }
  if (NET.retryLater) console.log('TMDB did not answer for ' + NET.retryLater + ' titles: they are asked again next run.');
  // site titles that found no TMDB match on a busy run (Jatrapala, 2026-12-11): one more try
  const once = index.filter((e) => !e.tid && !e.dup && /#oxoo=/.test(e.url || '') && e.posterTried && !e.oxooRetry).slice(0, 2000);
  if (once.length) {
    let j = 0, got = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (j < once.length) { const e = once[j++]; e.posterTried = false; await tmdbPoster(e); if (e.posterTried) e.oxooRetry = 1; if (e.tid) got++; }
    }));
    console.log('Jatrapala titles without a match tried again: ' + once.length + ', matched now: ' + got + '.');
    index.filter((e) => /#oxoo=/.test(e.url || '') && !e.tid && !e.dup).slice(0, 15).forEach((e) => console.log('  still no match: ' + e.type + ' | ' + e.year + ' | ' + e.name));
  }
  // titles still without a poster: try again once a week (new films reach TMDB / IMDb later), 300 per run
  const week = 7 * 24 * 3600 * 1000;
  const again = index.filter((e) => !e.poster && !e.dup && e.posterTried && Date.now() - (e.retryAt || 0) > week).slice(0, 300);
  if (again.length) {
    console.log('Looking again for posters and details of ' + again.length + ' titles...');
    let j = 0, got = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (j < again.length) { const e = again[j++]; await tmdbPoster(e); e.retryAt = Date.now(); if (e.poster) got++; }
    }));
    console.log('Found ' + got + ' more.');
  }
}

async function buildIndex(incremental, skipPosters) {
  if (state.crawling) return;
  state.crawling = true; state.started = Date.now(); state.error = '';
  const fresh = {};
  const hadAny = Object.keys(byId).length > 0;     // counted once: doing it for every title was very slow
  const tick = setInterval(() => console.log('  ...still working: ' + state.pages + ' folder pages read, ' + Object.keys(fresh).length + ' titles so far' + (state.cur ? ' (now: ' + state.cur + ')' : '')), 30000);
  const add = (type, url, cat, isFile, files, extra) => {
    const id = enc(url);
    if (fresh[id]) return;
    const seg = lastSeg(url);
    const old = byId[id];
    fresh[id] = Object.assign({}, old || {}, {
      id, type, url, cat: cat || 'Other', name: cleanName(seg), year: yearOf(seg), isFile: !!isFile
    });
    delete fresh[id].missing;
    // when a title is first seen it gets a date (used by the "Recently Added" row); the very first build leaves it empty
    if (!old) { fresh[id].added = hadAny ? Date.now() : 0; state.newCount = (state.newCount || 0) + 1; }
    if (type === 'movie' && files && files.length) fresh[id].files = files.map((f) => Object.assign({ file: f.name, url: f.url }, f.size ? { size: f.size } : {}));
    if (extra) {
      const x = typeof extra === 'function' ? extra(fresh[id], !old) : extra;
      if (x) Object.assign(fresh[id], x);
      const sk = fresh[id].src;
      if (sk === 'fs10') fresh[id].cat = FS10.catMap[fresh[id].cat] || fresh[id].cat;
      // the first time a server is read its titles do not flood the Recently Added row
      if (sk && sk !== 'dm' && !old && !state.srcSeen.has(sk)) fresh[id].added = 0;
    }
    if (old && !old.poster && old.posterTried && old.name !== fresh[id].name) fresh[id].posterTried = false;   // cleaner name: try TMDB again
  };
  try {
    state.newCount = 0;
    state.srcSeen = new Set(index.map(srcOf));
    const done = new Set();          // servers read this time; the others keep their titles from last time
    // Dhaka Movie
    state.cur = 'Dhaka Movie';
    if (await getText(new URL(CFG.movies, CFG.base).href) !== null) {
      await crawlRoot('movie', CFG.movies, add, incremental ? byId : null);
      await crawlRoot('series', CFG.series, add, incremental ? byId : null);
      done.add('dm');
    } else console.log('Dhaka Movie: not reachable on this network. Its titles from last time are kept.');
    // Taltola FTP
    if (FS10.on) {
      state.cur = 'Taltola FTP';
      try { if (await crawlFs10(add, incremental ? byId : null)) done.add('fs10'); } catch (err) { console.log('Taltola FTP: ' + (err.message || err)); }
    }
    // other BDIX servers (open folder listings that answer on this network)
    if (process.env.BDIX !== '0') {
      const list = await scanBdix();
      state.bdixRoots = {};
      const rememberRoot = (root, from) => { state.bdixRoots[root] = from; };
      // fast servers (folder listings, Emby/Jellyfin) first; movie websites get at most SITES_MIN minutes per run
      // in total, taking turns: next run starts where this one stopped. Websites not read keep last time's titles.
      const fast = list.filter((x) => x.kind !== 'site'), sites = list.filter((x) => x.kind === 'site');
      const turnFile = path.join(path.dirname(CFG.indexFile), 'dhaka-site-turn.txt');
      let turn = 0; try { turn = parseInt(fs.readFileSync(turnFile, 'utf8'), 10) || 0; } catch (e) {}
      let ordered = sites.length ? sites.slice(turn % sites.length).concat(sites.slice(0, turn % sites.length)) : [];
      // the owner's favourite sites are read every run, before the others take turns
      const FIRST_SITES = /jatrapala\.com|flixhub\.net|fmftp\.net|cineplexbd\.net|circleftp\.net|khulnaplex\.net|127\.0\.0\.8/i;
      ordered = ordered.filter((x) => FIRST_SITES.test(x.url)).concat(ordered.filter((x) => !FIRST_SITES.test(x.url)));
      // read even when the scan missed it this time (it was unreachable before the local DNS fix)
      (process.env.FIRST_SITE_URLS || 'http://jatrapala.com/,https://flixhub.net/,https://fmftp.net/,http://cineplexbd.net/').split(',').map((x) => x.trim()).filter(Boolean).forEach((u) => {
        let o; try { o = new URL(u).origin; } catch (e) { return; }
        // always from the front page (the scan may have found an inner page, e.g. /live-tv/ptv.html)
        const bare = (h) => h.replace(/^www\./, '');   // www.flixhub.net is the same site: read once
        // the www copy's titles end like any missing title (3 runs) once the main copy was read
        const same = [keyOf('https://www.' + bare(new URL(o).host) + '/'), keyOf('http://www.' + bare(new URL(o).host) + '/')];
        ordered = ordered.filter((x) => { try { const d = bare(new URL(x.url).host) === bare(new URL(o).host); if (d && new URL(x.url).host !== new URL(o).host) same.push(x.key); return !d; } catch (e) { return true; } });
        // Flixhub keeps the key its titles already have (https://flixhub.net/), Jatrapala keeps its own
        const key = /flixhub/i.test(o) ? keyOf(o + '/') : keyOf(o);
        ordered.unshift({ kind: 'site', url: o + '/', key, label: hostLabel(o + '/'), aliases: same });
      });
      // live TV pages are not movie sites (live TV is in the owner's own app)
      ordered = ordered.filter((x) => x.kind !== 'site' || !/\/live-?tv\//i.test(x.url));
      // FIRST_PER_RUN: only that many of the favourite sites per run, taking turns (each takes 5-12 minutes)
      const perRun = parseInt(process.env.FIRST_PER_RUN || '0', 10);
      if (perRun > 0) {
        const firsts = ordered.filter((x) => FIRST_SITES.test(x.url));
        const ftFile = path.join(path.dirname(CFG.indexFile), 'dhaka-first-turn.txt');
        let ft = 0; try { ft = parseInt(fs.readFileSync(ftFile, 'utf8'), 10) || 0; } catch (e) {}
        const pick = new Set(Array.from({ length: Math.min(perRun, firsts.length) }, (_, k) => firsts[(ft + k) % firsts.length]));
        try { fs.writeFileSync(ftFile, String(ft + pick.size)); } catch (e) {}
        ordered = ordered.filter((x) => !FIRST_SITES.test(x.url) || pick.has(x));
        console.log('Favourite sites this run: ' + Array.from(pick).map((x) => x.label).join(', ') + ' (the others in the next runs)');
      }
      let sitesUntil = Infinity;
      let readSites = 0;
      for (const srv of fast.concat(ordered)) {
        if (srv.kind === 'site') {
          if (sitesUntil === Infinity && !FIRST_SITES.test(srv.url)) sitesUntil = Date.now() + parseInt(process.env.SITES_MIN || '4', 10) * 60000;
          if (Date.now() > Math.min(sitesUntil, RUN_END)) { console.log('Websites: time for this run used up; ' + (ordered.length - readSites) + ' left for the next runs.'); break; }
          readSites++;
          try { fs.writeFileSync(turnFile, String(turn + readSites)); } catch (e) {}
        }
        state.cur = srv.label;
        try {
          const ok = srv.kind === 'emby' ? await crawlEmbyGeneric(srv, add)
            : srv.kind === 'site' ? await crawlWebsite(srv, add, rememberRoot, incremental ? byId : null)
            : await crawlGeneric(srv, add, incremental ? byId : null);
          if (ok) { done.add(srv.key); (srv.aliases || []).forEach((k) => done.add(k)); }
        } catch (err) { console.log(srv.label + ': ' + (err.message || err)); }
      }
    }
    EXTRA_DONE.forEach((k) => done.add(k));
    index.forEach((e) => { if (!done.has(srcOf(e)) && !fresh[e.id]) fresh[e.id] = e; });
    // a title not seen on a server that WAS read is kept until it is missing 3 runs in a row (a folder that did not
    // load, a site read only part way, a server busy for a moment must not wipe titles)
    let kept = 0, gone = 0;
    index.forEach((e) => {
      if (fresh[e.id] || !done.has(srcOf(e))) return;
      if (KEEP_SRC.has(srcOf(e))) { fresh[e.id] = e; return; }
      e.missing = (e.missing || 0) + 1;
      if (e.missing < 3) { fresh[e.id] = e; kept++; } else gone++;
    });
    if (kept || gone) console.log('Titles not seen this time: ' + kept + ' kept for now, ' + gone + ' removed (missing 3 runs in a row).');
    state.doneSrc = done;
    if (typeof state.bdixRoots === 'object' && state.bdixRoots) {
      // file servers seen behind movie websites: checked as servers of their own next time
      const kb = loadBdix(); let nr = 0;
      Object.keys(state.bdixRoots).forEach((r) => { if (!kb[r]) { kb[r] = { from: state.bdixRoots[r] }; nr++; } });
      if (nr) { fs.writeFileSync(BDIX_FILE, JSON.stringify(kb, null, 1)); console.log('File servers found behind websites (checked next time): ' + nr); }
    }
    const items = Object.values(fresh);
    if (items.length) { index = items; byId = fresh; linkMirrors(); save(); }
    if (!skipPosters) await postersPhase();
    linkMirrors();
    save();
  } catch (e) { state.error = String(e.message || e); }
  clearInterval(tick);
  state.crawling = false; state.finished = Date.now();
}

// real audio languages found by "probe": url -> ['Hindi','English'] (series: one entry per folder, key 'dir:<folder url>')
const AUDIO_FILE = process.env.AUDIO_FILE || path.join(__dirname, 'dhaka-audio.json');
let audioMap = {};
function loadAudio() { try { audioMap = JSON.parse(fs.readFileSync(AUDIO_FILE, 'utf8')); } catch (e) { audioMap = {}; } }
function saveAudio() { try { fs.writeFileSync(AUDIO_FILE, JSON.stringify(audioMap)); } catch (e) {} }
const audioFor = (url) => audioMap[url] || audioMap['dir:' + String(url).replace(/[^\/]*$/, '')] || null;

function loadIndex() {
  loadAudio();
  try {
    let j;
    try { j = JSON.parse(fs.readFileSync(CFG.indexFile, 'utf8')); }
    catch (e1) {
      if (fs.existsSync(CFG.indexFile)) console.log('The title list could not be read (' + e1.message + '); using the copy before it.');
      j = JSON.parse(fs.readFileSync(CFG.indexFile + '.bak', 'utf8'));
    }
    index = (j.items || []).filter((e) => !deniedHost(e.url)); byId = {};
    const moved = {};
    index.forEach((e) => { const nid = enc(e.url); if (nid !== e.id) moved[e.id] = nid; e.id = nid; byId[e.id] = e; });
    if (Object.keys(moved).length) index.forEach((e) => {
      if (e.dup && moved[e.dup]) e.dup = moved[e.dup];
      if (e.mirrors) e.mirrors = e.mirrors.map((m) => moved[m] || m);
    });
    return j.at || 0;
  } catch (e) { return 0; }
}

// ---------- series episodes ----------
function parseEpisode(file, url) {
  const p = safeDecode(url.split('?')[0]);
  let s = null, e = null, m;
  if ((m = file.match(/s0*(\d+)[ ._-]*e0*(\d+)/i))) { s = +m[1]; e = +m[2]; }
  else if ((m = file.match(/(?:^|[^0-9])0*(\d+)x0*(\d+)(?![0-9])/i))) { s = +m[1]; e = +m[2]; }
  if (s === null) {
    const sm = p.match(/(?:^|[\/ ._-])(?:season|s)[ ._-]*0*(\d+)(?=[\/ ._-]|$)/i);
    s = sm ? +sm[1] : 1;
    const em = file.match(/(?:^|[^a-z0-9])(?:e|ep|episode)[ ._-]*0*(\d+)(?![0-9])/i) || file.match(/^0*(\d{1,3})(?=[ ._-])/);
    e = em ? +em[1] : null;
  }
  return { season: s, episode: e };
}

// ---------- subtitles (.srt / .vtt found next to the videos) ----------
function subLang(name) {
  const n = ' ' + safeDecode(name).toLowerCase().replace(/[._()\[\]-]+/g, ' ') + ' ';
  if (/ (bn|ben|bangla|bengali) /.test(n)) return 'ben';
  if (/ (hi|hin|hindi) /.test(n)) return 'hin';
  if (/ (ar|ara|arabic) /.test(n)) return 'ara';
  if (/ (ko|kor|korean) /.test(n)) return 'kor';
  if (/ (tr|tur|turkish) /.test(n)) return 'tur';
  return 'eng';
}
const baseOf = (n) => safeDecode(n).toLowerCase().replace(/\.(mkv|mp4|avi|webm|m3u8|ts|mov|srt|vtt)$/, '').replace(/[^a-z0-9]+/g, '');
function pickSubs(subs, file, season, episode, isSeries, videoCount) {
  if (!subs.length) return [];
  const vb = baseOf(file);
  let hit = subs.filter((x) => { const sb = baseOf(x.name); return sb === vb || sb.indexOf(vb) === 0 || (vb.length > 8 && vb.indexOf(sb) === 0); });
  if (!hit.length && isSeries && episode !== null) {
    hit = subs.filter((x) => { const pe = parseEpisode(x.name, x.url); return pe.episode === episode && pe.season === season; });
  }
  if (!hit.length && !isSeries && videoCount <= 1) hit = subs;
  return hit.slice(0, 8).map((x, i) => ({ id: 'dm-' + i + '-' + safeDecode(x.name), url: x.url, lang: subLang(x.name) }));
}

async function showEpisodes(entry) {
  if (showCache.has(entry.id)) return showCache.get(entry.id);
  if (Array.isArray(entry.eps)) {
    const l = entry.eps.map((x) => ({ file: x.file, url: x.url, season: x.season, episode: x.episode, size: x.size, subs: x.subs || [] }));
    showCache.set(entry.id, l);
    return l;
  }
  if (CLOUD) return [];
  const eps = [];
  const allSubs = [];
  async function walk(url, depth) {
    const { dirs, files, subs } = await list(url);
    subs.forEach((x) => allSubs.push(x));
    for (const f of files) {
      const pe = parseEpisode(f.name, f.url);
      eps.push({ file: f.name, url: f.url, season: pe.season, episode: pe.episode });
    }
    if (depth < 3) await Promise.all(dirs.map((d) => walk(d.url, depth + 1)));
  }
  if (entry.isFile) {
    const pe = parseEpisode(entry.name, entry.url);
    eps.push({ file: lastSeg(entry.url), url: entry.url, season: pe.season, episode: pe.episode });
  } else await walk(entry.url, 0);
  // files without an episode number get numbered in order inside their season
  const bySeason = {};
  eps.sort((a, b) => a.url.localeCompare(b.url, undefined, { numeric: true }));
  eps.forEach((x) => { (bySeason[x.season] = bySeason[x.season] || []).push(x); });
  Object.keys(bySeason).forEach((k) => {
    let n = 0;
    bySeason[k].forEach((x) => { n++; if (x.episode === null) x.episode = n; });
  });
  eps.forEach((x) => { x.subs = pickSubs(allSubs, x.file, x.season, x.episode, true, 0); });
  showCache.set(entry.id, eps);
  return eps;
}

async function movieSubs(entry) {
  const found = [];
  try {
    const top = await list(entry.url);
    top.subs.forEach((x) => found.push(x));
    for (const d of top.dirs.filter((d) => /sub|srt|caption/i.test(d.name)).slice(0, 3)) (await list(d.url)).subs.forEach((x) => found.push(x));
  } catch (e) {}
  return found;
}

async function movieFiles(entry) {
  if (entry.isFile) return [entry.files && entry.files[0] ? Object.assign({}, entry.files[0]) : { file: lastSeg(entry.url), url: entry.url }];
  if (CLOUD && !(entry.files && entry.files.length)) return [];
  if (entry.files && entry.files.length) {
    const subs = CLOUD ? (entry.subs || []) : String(entry.url).indexOf('/#') > 0 ? [] : await movieSubs(entry);
    return entry.files.map((f) => Object.assign({}, f, { subs: pickSubs(subs, f.file, null, null, false, entry.files.length) }));
  }
  const out = [];
  async function walk(url, depth) {
    const { dirs, files } = await list(url);
    files.forEach((f) => out.push({ file: f.name, url: f.url }));
    if (depth < 2) await Promise.all(dirs.map((d) => walk(d.url, depth + 1)));
  }
  await walk(entry.url, 0);
  const subs = await movieSubs(entry);
  out.forEach((f) => { f.subs = pickSubs(subs, f.file, null, null, false, out.length); });
  return out;
}

// ---------- probe: real audio tracks with ffprobe ----------
const { execFile } = require('child_process');
const ISO3 = { hin: 'Hindi', eng: 'English', ben: 'Bengali', bng: 'Bengali', tam: 'Tamil', tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada', kor: 'Korean', tur: 'Turkish', jpn: 'Japanese', zho: 'Chinese', chi: 'Chinese', urd: 'Urdu', pan: 'Punjabi', mar: 'Marathi', spa: 'Spanish', fre: 'French', fra: 'French', ger: 'German', deu: 'German', ita: 'Italian', rus: 'Russian', tha: 'Thai', ara: 'Arabic', ind: 'Indonesian', por: 'Portuguese' };
function haveFfprobe() { return new Promise((r) => execFile('ffprobe', ['-version'], { timeout: 10000 }, (err) => r(!err))); }
const probeFail = { n: 0, last: '' };
function probeFile(url) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-rw_timeout', '20000000', '-select_streams', 'a', '-show_entries', 'stream=index:stream_tags=language,title', '-of', 'json', url],
      { timeout: 60000, maxBuffer: 2000000 }, (err, out, stderr) => {
        if (err) { probeFail.n++; probeFail.last = String((stderr || err.message || err)).split('\n')[0].slice(0, 160); return resolve(null); }
        try {
          const langs = [];
          (JSON.parse(out).streams || []).forEach((st) => {
            const t = st.tags || {};
            let name = ISO3[String(t.language || '').toLowerCase()];
            if (!name && t.title) { const w = safeDecode(t.title).toLowerCase(); const hit = AUDIO_WORDS.find(([, re]) => new RegExp('\\b(?:' + re + ')\\b').test(w)); if (hit) name = hit[0]; }
            if (name && langs.indexOf(name) < 0) langs.push(name);
          });
          resolve(langs);
        } catch (e) { resolve(null); }
      });
  });
}
async function probeTitles(titles) {
  // 1. collect the video links (movies: every file; series: two episodes of each folder)
  const jobs = [];   // { url, dir }
  let ti = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (ti < titles.length) {
      const e = titles[ti++];
      try {
        if (e.type === 'movie') (await movieFiles(e)).forEach((f) => { if (!(f.url in audioMap)) jobs.push({ url: f.url }); });
        else {
          const byDir = {};
          (await showEpisodes(e)).forEach((x) => { const d = x.url.replace(/[^\/]*$/, ''); (byDir[d] = byDir[d] || []).push(x.url); });
          Object.keys(byDir).forEach((d) => { if (!(('dir:' + d) in audioMap)) jobs.push({ dir: d, urls: byDir[d].sort() }); });
        }
      } catch (err) {}
    }
  }));
  console.log('Files to check: ' + jobs.length);
  let i = 0, done = 0; const t0 = Date.now();
  await Promise.all(Array.from({ length: parseInt(process.env.PROBE_PARALLEL || '4', 10) }, async () => {
    while (i < jobs.length) {
      const j = jobs[i++];
      if (j.dir) {
        // one folder of episodes: check the first and the last; if they agree, the folder gets one answer, otherwise every episode is checked
        const a = await probeFile(j.urls[0]);
        const b = j.urls.length > 1 ? await probeFile(j.urls[j.urls.length - 1]) : a;
        if (a && b && a.join() === b.join()) audioMap['dir:' + j.dir] = a;
        else for (const u of j.urls) { const r = await probeFile(u); if (r) audioMap[u] = r; }
      } else {
        const r = await probeFile(j.url);
        if (r) audioMap[j.url] = r;
      }
      done++;
      if (done % 20 === 0) {
        saveAudio();
        const el = (Date.now() - t0) / 1000;
        console.log(done + ' / ' + jobs.length + ' checked, about ' + Math.round((jobs.length - done) * el / done / 60) + ' minutes left');
      }
    }
  }));
  saveAudio();
  console.log('Saved audio info for ' + Object.keys(audioMap).length + ' entries in ' + AUDIO_FILE);
  if (probeFail.n) console.log('Could not read ' + probeFail.n + ' files. Last problem: ' + probeFail.last);
}

// ---------- Stremio endpoints ----------
const CAT_ORDER = ['Hollywood', 'Bollywood', 'Korean', 'Indian_Bangla', 'South_Indian', 'English', 'Hindi', 'Animation', 'Animes', 'Turkish', 'IMDB_TOP_250', 'Others_Language'];
const CAT_LABEL = { Indian_Bangla: 'Bengali', Others_Language: 'Others', IMDB_TOP_250: 'IMDb Top 250', South_Indian: 'South Indian', TV_Shows: 'TV Shows', Bangla_Web_Series: 'Bengali Web Series' };
const catLabel = (c) => CAT_LABEL[c] || String(c).replace(/_/g, ' ');
const catalogId = (type, c) => 'dm-' + type + '-' + c;

function manifest() {
  // one catalog (one row in Nuvio) per folder, for movies and for series
  const cats = (type) => {
    const set = {};
    index.filter((e) => e.type === type && shown(e)).forEach((e) => { set[e.cat] = 1; });
    const all = Object.keys(set);
    const first = CAT_ORDER.filter((c) => set[c]);
    return first.concat(all.filter((c) => first.indexOf(c) < 0).sort());
  };
  const catalogs = [];
  [['movie', 'Movies'], ['series', 'Series']].forEach(([type, word]) => {
    if (index.some((e) => e.type === type && e.added > 0 && shown(e))) catalogs.push({ type, id: catalogId(type, '_new'), name: 'Dhaka Recently Added', extra: [] });
    cats(type).forEach((c) => {
      catalogs.push({ type, id: catalogId(type, c), name: 'Dhaka ' + catLabel(c), extra: [{ name: 'skip', isRequired: false }] });
    });
  });
  return {
    id: 'org.ispserver.dhakamovie',
    version: '1.5.0',
    name: 'Dhaka Movie (ISP)',
    description: 'Every movie and series on server1.dhakamovie.com and Taltola FTP, straight from your ISP network.',
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series'],
    idPrefixes: ['dm.'],
    catalogs
  };
}

function parseExtra(s) {
  const o = {};
  String(s || '').split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) o[safeDecode(kv.slice(0, i))] = safeDecode(kv.slice(i + 1).replace(/\+/g, ' '));
  });
  return o;
}

let tidMap = null;
function similarOf(e) {
  if (!e.det || !e.det.rec || !e.det.rec.length) return [];
  if (!tidMap) { tidMap = new Map(); index.forEach((x) => { if (x.tid && shown(x)) tidMap.set(x.type + ':' + x.tid, x); }); }
  const out = [];
  e.det.rec.forEach((t) => { const x = tidMap.get(e.type + ':' + t); if (x && x.id !== e.id && out.length < 8) out.push(x); });
  return out;
}
const fmtDate = (d) => { const t = new Date(d); return isNaN(t) ? d : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
const srch = (q) => 'stremio:///search?search=' + encodeURIComponent(q);

function toMeta(e, full) {
  const d = e.det || null;
  const junk = d && d.title && searchName(e) !== e.name;      // the folder name has tags like HDCAM: show the real title instead
  const m = {
    id: e.id, type: e.type, name: junk ? d.title : e.name,
    poster: e.poster || undefined, background: e.background || undefined,
    description: e.description || ('Folder: ' + e.cat), releaseInfo: e.year || undefined,
    genres: (d && d.genres.length ? d.genres : []).concat([catLabel(e.cat)]),
    imdbRating: d && d.rating ? d.rating : undefined
  };
  // lets Nuvio tie this title to TMDB / IMDb and use its own rich page (certification, networks, more like this...)
  if (full && d && d.imdb) m.imdb_id = d.imdb;
  if (full && e.tid) { m.moviedb_id = e.tid; m.tmdbId = e.tid; }
  if (full && d) {
    if (d.runtime) m.runtime = d.runtime + ' min';
    if (d.cast.length) m.cast = d.cast;
    if (d.director.length) m.director = d.director;
    if (d.writers && d.writers.length) m.writer = d.writers;
    if (d.released) m.released = new Date(d.released).toISOString();
    if (d.tagline) m.slogan = d.tagline;
    if (d.countries && d.countries.length) m.country = d.countries.join(', ');
    const langName = ISO_LANG[d.lang] || '';
    if (langName) m.language = langName;
    const om = d.omdb || {};
    if (om.awards) m.awards = om.awards;
    // facts line (always visible in the description)
    const cert = d.cert || om.rated || '';
    const f = [];
    if (cert) f.push('Rated ' + cert);
    if (d.status && d.status !== 'Released') f.push(d.status);
    if (d.released) f.push((e.type === 'series' ? 'First aired ' : 'Released ') + fmtDate(d.released));
    if (d.countries && d.countries.length) f.push(d.countries.slice(0, 2).join(', '));
    if (langName) f.push('Language: ' + langName);
    if (d.runtime) f.push(d.runtime + ' min');
    if (om.rt) f.push('Rotten Tomatoes ' + om.rt);
    if (om.mc) f.push('Metacritic ' + om.mc);
    const extra = [];
    if (f.length) extra.push(f.join(' · '));
    if (om.awards) extra.push('Awards: ' + om.awards);
    if (d.studios && d.studios.length) extra.push('Studio: ' + d.studios.join(', ') + (d.networks && d.networks.length ? ' · Network: ' + d.networks.join(', ') : ''));
    if (extra.length) m.description = (m.description || '') + '\n\n' + extra.join('\n');
    // cast row: the director comes first
    const castRow = [];
    (d.directorFull || []).slice(0, 1).forEach((c) => castRow.push({ name: c[0], character: 'Director', photo: c[1] ? 'https://image.tmdb.org/t/p/w185' + c[1] : undefined }));
    (d.castFull || []).forEach((c) => castRow.push({ name: c[0], character: c[1] || undefined, photo: c[2] ? 'https://image.tmdb.org/t/p/w185' + c[2] : undefined }));
    if (castRow.length) m.app_extras = { cast: castRow };
    // trailers, teasers, clips, featurettes
    if (d.videos && d.videos.length) {
      m.trailers = d.videos.map((v) => ({ source: v[0], type: v[1] === 'Trailer' ? 'Trailer' : 'Clip' }));
      m.trailerStreams = d.videos.map((v) => ({ title: v[1] + (v[2] ? ': ' + v[2] : ''), ytId: v[0] }));
    } else if (d.trailers && d.trailers.length) {
      m.trailers = d.trailers.map((k) => ({ source: k, type: 'Trailer' }));
      m.trailerStreams = d.trailers.map((k) => ({ title: 'Trailer', ytId: k }));
    }
    // clickable tags: each opens a search in your library
    const links = [];
    d.cast.slice(0, 8).forEach((n) => links.push({ name: n, category: 'Cast', url: srch(n) }));
    d.director.forEach((n) => links.push({ name: n, category: 'Director', url: srch(n) }));
    (d.writers || []).forEach((n) => links.push({ name: n, category: 'Writer', url: srch(n) }));
    d.genres.forEach((n) => links.push({ name: n, category: 'Genres', url: srch(n) }));
    (d.studios || []).forEach((n) => links.push({ name: n, category: 'Studio', url: srch(n) }));
    if (d.collection) links.push({ name: d.collection.name, category: 'Collection', url: srch(d.collection.name) });
    similarOf(e).forEach((x) => links.push({ name: x.name, category: 'More like this', url: 'stremio:///detail/' + x.type + '/' + x.id }));
    if (links.length) m.links = links;
  }
  return m;
}

// titles of one row; "_new" is the Recently Added row
function catItems(type, cat) {
  if (cat === '_new') return index.filter((e) => e.type === type && e.added > 0 && shown(e)).sort((a, b) => b.added - a.added).slice(0, CFG.pageSize);
  return index.filter((e) => e.type === type && e.cat === cat && shown(e))
    .sort((a, b) => (b.year || '0').localeCompare(a.year || '0') || a.name.localeCompare(b.name));
}

function catalog(type, id, extra) {
  const cat = String(id).replace('dm-' + type + '-', '');
  const items = catItems(type, cat);
  const skip = parseInt(extra.skip || '0', 10) || 0;
  return { metas: items.slice(skip, skip + CFG.pageSize).map((e) => toMeta(e)) };
}

// which episodes of each season are on the server, compared with TMDB
function availability(e, videos) {
  const want = e && e.det && e.det.seasons;
  if (!want || !videos || !videos.length) return null;
  const have = {};
  videos.forEach((v) => { (have[v.season] = have[v.season] || {})[v.episode] = 1; });
  const parts = []; let complete = true;
  Object.keys(want).map(Number).sort((a, b) => a - b).forEach((sn) => {
    const n = want[sn], h = have[sn] || {};
    const miss = [];
    for (let k = 1; k <= Math.min(n, 300); k++) if (!h[k]) miss.push(k);
    if (miss.length) complete = false;
    const got = n - miss.length;
    let t = 'S' + sn + ' ' + got + '/' + n;
    if (miss.length && miss.length < n) {
      const r = []; let a = miss[0], b = a;
      for (let q = 1; q <= miss.length; q++) { if (miss[q] === b + 1) { b = miss[q]; continue; } r.push(a === b ? 'E' + a : 'E' + a + '-' + b); a = miss[q]; b = a; }
      t += ' (missing ' + r.slice(0, 4).join(', ') + (r.length > 4 ? '...' : '') + ')';
    } else if (miss.length === n) t = 'S' + sn + ' not on server';
    parts.push(t);
  });
  if (!parts.length) return null;
  return { complete, text: (complete ? 'Complete series. ' : 'Not complete. ') + 'On your server: ' + parts.slice(0, 8).join(' | ') + (parts.length > 8 ? ' ...' : '') };
}

// episode names, descriptions and pictures from TMDB
const seasonCache = new Map();
// which audio languages and subtitle files exist on the server for this title (read from the stream files already exported)
function serverSummary(outDir, e, videos) {
  try {
    const files = [];
    if (e.type === 'movie') files.push(path.join(outDir, 'stream', 'movie', e.id + '.json'));
    else {
      const seen = {};
      (videos || []).forEach((v) => { if (!seen[v.season] && Object.keys(seen).length < 4) { seen[v.season] = 1; files.push(path.join(outDir, 'stream', 'series', v.id + '.json')); } });
    }
    const aud = [], subs = []; let named = false;
    files.forEach((f) => {
      if (!fs.existsSync(f)) return;
      (JSON.parse(fs.readFileSync(f, 'utf8')).streams || []).forEach((st) => {
        const lines = String(st.name || '').split('\n');
        const a = lines[lines.length - 1];
        if (a && a !== 'Original audio' && lines.length > 1) {
          if (/\(per name\)/.test(a)) named = true;
          a.replace(/\((?:dub|per name)\)/g, '').split('+').map((x) => x.trim()).filter(Boolean).forEach((l) => { if (aud.indexOf(l) < 0) aud.push(l); });
        }
        (st.subtitles || []).forEach((sb) => { const n = ISO3[sb.lang] || sb.lang; if (subs.indexOf(n) < 0) subs.push(n); });
      });
    });
    const parts = [];
    if (aud.length) parts.push('Audio: ' + aud.join(', ') + (named ? ' (from file names)' : ''));
    if (subs.length) parts.push('Subtitle files: ' + subs.join(', '));
    return parts.length ? 'On your server — ' + parts.join(' · ') : '';
  } catch (err) { return ''; }
}

async function enrichVideos(m, e) {
  if (!e.tid || !CFG.tmdbKey || !m.videos || !m.videos.length) return;
  const seasons = Array.from(new Set(m.videos.map((v) => v.season)));
  for (const sn of seasons) {
    const k = e.tid + ':' + sn;
    if (!seasonCache.has(k)) {
      const j = await getJson('https://api.themoviedb.org/3/tv/' + e.tid + '/season/' + sn + '?api_key=' + CFG.tmdbKey);
      seasonCache.set(k, j && j.episodes ? j.episodes : []);
      if (seasonCache.size > 500) seasonCache.delete(seasonCache.keys().next().value);
    }
    const eps = seasonCache.get(k);
    m.videos.forEach((v) => {
      if (v.season !== sn) return;
      const x = eps.find((y) => y.episode_number === v.episode);
      if (!x) return;
      if (x.name) v.title = x.name;
      if (x.overview) v.overview = x.overview;
      if (x.still_path) v.thumbnail = 'https://image.tmdb.org/t/p/w300' + x.still_path;
      if (x.air_date) v.released = new Date(x.air_date).toISOString();
    });
  }
}

async function meta(type, id) {
  const e = byId[id] || (dec(id).indexOf(CFG.base) === 0 ? { id, type, url: dec(id), name: cleanName(lastSeg(dec(id))), cat: '' } : null);
  if (!e) return { meta: null };
  const m = toMeta(e, true);
  if (type === 'series') {
    let eps = await showEpisodes(e);
    for (const mid of (e.mirrors || [])) if (byId[mid]) eps = eps.concat(await showEpisodes(byId[mid]));
    const seen = {};
    m.videos = [];
    eps.forEach((x) => {
      const k = x.season + ':' + x.episode;
      if (seen[k]) return;
      seen[k] = 1;
      m.videos.push({
        id: id + '.' + x.season + '.' + x.episode, title: 'Episode ' + x.episode, season: x.season, episode: x.episode,
        released: new Date(Date.UTC(2000, 0, 1) + (x.season * 1000 + x.episode) * 86400000).toISOString()
      });
    });
    m.videos.sort((a, b) => a.season - b.season || a.episode - b.episode);
    await enrichVideos(m, e);
    const av = availability(e, m.videos);
    if (av) { e.complete = av.complete ? 1 : 0; m.description = (m.description || '') + '\n\n' + av.text; }
  }
  return { meta: m };
}

function fmtSize(b) {
  if (!b) return '';
  return b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB';
}
function fileInfo(file) {
  const f = safeDecode(file);
  const res = (f.match(/2160p|4k|1080p|720p|480p/i) || [''])[0].toLowerCase().replace('4k', '2160p');
  let src = '';
  if (/blu[ ._-]?ray|brrip|bdrip/i.test(f)) src = 'BluRay';
  else if (/web[ ._-]?dl/i.test(f)) src = 'WEB-DL';
  else if (/webrip/i.test(f)) src = 'WEBRip';
  else if (/hdrip/i.test(f)) src = 'HDRip';
  else if (/hdtv/i.test(f)) src = 'HDTV';
  else if (/dvdrip/i.test(f)) src = 'DVDRip';
  else if (/hdcam|(^|[^a-z])cam([^a-z]|$)/i.test(f)) src = 'CAM';
  const codec = /x265|hevc|h[ .]?265/i.test(f) ? 'HEVC' : /x264|h[ .]?264|avc/i.test(f) ? 'x264' : '';
  const hdrList = [];
  if (/dolby[ ._-]?vision|(^|[^a-z])dv([^a-z]|$)|dovi/i.test(f)) hdrList.push('Dolby Vision');
  if (/hdr10\+|hdr10plus/i.test(f)) hdrList.push('HDR10+'); else if (/hdr/i.test(f)) hdrList.push('HDR');
  if (/atmos/i.test(f)) hdrList.push('Atmos');
  if (/imax/i.test(f)) hdrList.push('IMAX');
  const hdr = hdrList.join(' · ');
  return { res, src, codec, hdr, rank: { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1 }[res] || 0 };
}

// ---------- audio language of each file ----------
const ISO_LANG = { en: 'English', hi: 'Hindi', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Kannada', ko: 'Korean', tr: 'Turkish', ja: 'Japanese', zh: 'Chinese', ur: 'Urdu', pa: 'Punjabi', mr: 'Marathi', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', ru: 'Russian', th: 'Thai', ar: 'Arabic', id: 'Indonesian', pt: 'Portuguese' };
const FOLDER_LANG = { Hollywood: 'English', English: 'English', Animation: 'English', Bollywood: 'Hindi', Hindi: 'Hindi', Indian_Bangla: 'Bengali', Korean: 'Korean', Turkish: 'Turkish', Animes: 'Japanese' };
const AUDIO_WORDS = [['Hindi', 'hindi|hin'], ['English', 'english|eng'], ['Bengali', 'bengali|bangla|bangali'], ['Tamil', 'tamil'], ['Telugu', 'telugu'], ['Malayalam', 'malayalam'], ['Kannada', 'kannada'], ['Korean', 'korean'], ['Urdu', 'urdu'], ['Turkish', 'turkish'], ['Japanese', 'japanese'], ['Chinese', 'chinese|mandarin'], ['Spanish', 'spanish'], ['French', 'french'], ['Punjabi', 'punjabi']];
function originLang(e) {
  const l = e && e.det && e.det.lang;
  return (l && ISO_LANG[l]) || (e && FOLDER_LANG[e.cat]) || '';
}
function audioInfo(file, e, known) {
  let f = ' ' + safeDecode(file).replace(/\.(mkv|mp4|avi|webm|ts|mov)$/i, '').replace(/[._\-+,&()\[\]{}]+/g, ' ').toLowerCase() + ' ';
  // words of the title itself are not audio tags ("Bhooth Bangla", "Hindi Medium")
  [e && e.name, e && e.det && e.det.title].forEach((t) => {
    const w = String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (w.length > 2) f = f.replace(' ' + w + ' ', ' ');
  });
  f = f.replace(/\b(?:(?:english|eng|hindi|hin|bangla|bengali|arabic|multi)\s+)?(?:e\s?)?subs?(?:titles?)?\b/g, ' ');   // "English ESubs" are subtitles, not audio
  const tags = [];
  AUDIO_WORDS.forEach(([n, re]) => { if (new RegExp('\\b(?:' + re + ')\\b').test(f)) tags.push(n); });
  const origin = originLang(e);
  const audio = tags.slice();
  if (/\b(?:dual|multi)\b/.test(f)) [origin, 'Hindi'].forEach((l) => { if (l && audio.indexOf(l) < 0) audio.push(l); });
  const named = audio.length > 0;                            // the file name claims a language
  if (known && known.length) { audio.length = 0; known.forEach((l) => audio.push(l)); }   // real tracks found by "probe" win
  else if (!audio.length && origin) audio.push(origin);     // no language in the name: the original audio
  const dub = /\bdub(?:bed)?\b/.test(f) || (!!origin && audio.length > 0 && audio.indexOf(origin) < 0);
  return { audio, origin, dub, named: named && !(known && known.length) };
}
function labelStream(file, sizeText, e, url, src) {
  const i = fileInfo(file), a = audioInfo(file, e, url ? audioFor(url) : null);
  const top = [i.res || (/\.m3u8(\?|$)/i.test(url || file) ? 'Stream' : ''), sizeText].filter(Boolean).join(' \u00b7 ');
  const au = a.audio.length ? a.audio.join(' + ') + (a.dub ? ' (dub)' : '') + (a.named ? ' (per name)' : '') : 'Original audio';
  const note = [a.origin && a.audio.length && a.audio.indexOf(a.origin) < 0 ? 'Original: ' + a.origin : '', i.src, i.codec, i.hdr].filter(Boolean).join(' \u00b7 ');
  const om = (e && e.det && e.det.omdb) || {};
  const score = [om.rt ? 'Rotten Tomatoes ' + om.rt : '', om.mc ? 'Metacritic ' + om.mc : ''].filter(Boolean).join(' \u00b7 ');
  const award = om.awards ? String(om.awards).slice(0, 70) : '';
  const extra = [score, award].filter(Boolean).join('\n');
  return { name: (SRC_LABEL[src || 'dm'] || SRC_NAMES[src] || 'BDIX Server') + (top ? '\n' + top : '') + '\n' + au, title: file + (note ? '\n' + note : '') + (extra ? '\n' + extra : '') };
}

async function streams(type, rawId) {
  const parts = String(rawId).split('.');   // dm.<code>[.season.episode]
  const id = parts[0] + '.' + parts[1];
  const e = byId[id] || (dec(id).indexOf(CFG.base) === 0 ? { id, type, url: dec(id), isFile: VIDEO_RE.test(dec(id)), name: '' } : null);
  if (!e) return { streams: [] };
  let list2 = [];
  for (const one of [e].concat((e.mirrors || []).map((k) => byId[k]).filter(Boolean))) {
    let l;
    if (type === 'series' && parts.length >= 4) {
      const s = parseInt(parts[2], 10), ep = parseInt(parts[3], 10);
      l = (await showEpisodes(one)).filter((x) => x.season === s && x.episode === ep);
    } else l = await movieFiles(one);
      l.forEach((x) => { x.src = srcOf(one); if (one.srcLabel) SRC_NAMES[x.src] = one.srcLabel; list2.push(x); });
  }
  let rows = list2.map((x) => ({ x, i: fileInfo(x.file), size: sizeOf.get(x.url) || x.size || 0 }));
  // short clips are not the film: "sample" / "trailer" / "teaser" files, and files under 15 MB (3 MB for an episode)
  const nameW = ' ' + String(e.name || '').toLowerCase() + ' ';
  const clip = (r) => { const w = (safeDecode(r.x.file).toLowerCase().match(/(?:^|[^a-z])(sample|trailer|teaser)(?=[^a-z]|$)/) || [])[1];
    return (w && nameW.indexOf(w) < 0) || (r.size > 0 && r.size < (type === 'series' ? 3 : 15) * 1048576); };
  const full = rows.filter((r) => !clip(r)); if (full.length) rows = full;
  // Dhaka Movie first, then the other servers; best quality first inside each
  const rk = (x) => (x.src === 'dm' ? 0 : x.src === 'fs10' ? 1 : 2);
  rows.sort((a, b) => rk(a.x) - rk(b.x) || b.i.rank - a.i.rank || b.size - a.size);
  return {
    streams: rows.slice(0, 20).map(({ x, i, size }) => {
      const st = Object.assign({}, labelStream(x.file, fmtSize(size), e, x.url, x.src), { url: x.url });
      if (x.subs && x.subs.length) st.subtitles = x.subs;
      return st;
    })
  };
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj, type) => {
    res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
    res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  try {
    if (req.method === 'OPTIONS') return send(204, '');
    const u = safeDecode(req.url.split('?')[0]).replace(/\.json$/, '');
    if (u === '/' || u === '') {
      return send(200, 'Dhaka Movie addon is running.\nTitles in list: ' + index.length + '\nBuilding the list: ' + (state.crawling ? 'yes (pages read: ' + state.pages + ')' : 'no') +
        (state.error ? '\nLast error: ' + state.error : '') + '\n\nAdd this in Nuvio:  http://<this address>/manifest', 'text/plain; charset=utf-8');
    }
    if (u === '/manifest') return send(200, manifest());
    const seg = u.split('/').filter(Boolean);
    if (seg[0] === 'catalog') return send(200, catalog(seg[1], seg[2], parseExtra(seg[3])));
    if (seg[0] === 'meta') return send(200, await meta(seg[1], seg.slice(2).join('/')));
    if (seg[0] === 'stream') return send(200, await streams(seg[1], seg.slice(2).join('/')));
    send(404, { error: 'not found' });
  } catch (e) { send(500, { error: String(e.message || e) }); }
});

// links/<movie|tv>/<TMDB id>.json: every link of a title from every server, for the Nuvio plugin.
// The plugin runs on your TV / phone, checks which servers answer on the network you are on, and shows only those.
function writeLinks(outDir, all) {
  let n = 0, changed = 0;
  const put = (rel, obj) => {
    const f = path.join(outDir, rel), txt = JSON.stringify(obj);
    try { if (fs.readFileSync(f, 'utf8') === txt) return; } catch (e) {}
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, txt); changed++;
  };
  const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(outDir, rel), 'utf8')); } catch (e) { return null; } };
  all.forEach((e) => {
    if (!e.tid || !shown(e)) return;
    if (e.type === 'movie') {
      const j = read('stream/movie/' + e.id + '.json');
      if (j && j.streams && j.streams.length) { put('links/movie/' + e.tid + '.json', { streams: j.streams }); n++; }
    } else {
      const m = read('meta/series/' + e.id + '.json');
      const eps = {};
      ((m && m.meta && m.meta.videos) || []).forEach((v) => {
        const j = read('stream/series/' + v.id + '.json');
        if (j && j.streams && j.streams.length) eps[v.season + ':' + v.episode] = j.streams;
      });
      if (Object.keys(eps).length) { put('links/tv/' + e.tid + '.json', { episodes: eps }); n++; }
    }
  });
  console.log('Links for the Nuvio plugin: ' + n + ' titles (' + changed + ' changed).');
}

// ---------- Live TV (like Janala): channels of ISP live TV servers and BDIX IPTV playlists ----------
// 172.17.50.112 (the owner's ISP Live TV) plus any live TV / .m3u server the BDIX scan finds on this network.
// Channels from servers not reachable now are kept from last time (dhaka-live.json).
const LIVE_FILE = path.join(path.dirname(CFG.indexFile), 'dhaka-live.json');
const LIVE_SOURCES = (process.env.LIVE_SOURCES || 'http://172.17.50.112/,http://jatrapala.com/live-tv.html').split(',').map((x) => x.trim()).filter(Boolean);
async function readChannels(src) {
  const base = src.replace(/[^/]*$/, '');
  const abs = (u) => { try { return new URL(String(u), base).href; } catch (e) { return ''; } };
  const out = [];
  const j = await getJson(base + 'api/channels');
  const arr = Array.isArray(j) ? j : ((j && (j.channels || j.data)) || []);
  if (Array.isArray(arr) && arr.length) {
    arr.slice(0, 2000).forEach((o) => {
      const url = o && (o.url || o.stream || o.link);
      const name = o && (o.name || o.title);
      if (url && name) out.push({ name: String(name).trim(), url: abs(url), logo: o.logo ? abs(o.logo) : '', cat: String(o.category || o.group || 'Live TV').trim() });
    });
    if (out.length) return out;
  }
  const txt = await getText(src);
  // a channel list page (like jatrapala.com/live-tv.html): links to one page per channel, each with a player
  if (txt && !txt.trimStart().startsWith('#EXTM3U')) {
    const groups = {};
    pageLinks(txt, src).forEach((l) => {
      let u; try { u = new URL(l.href); } catch (e) { return; }
      if (u.host !== new URL(src).host || u.href.split('#')[0] === src) return;
      const dir = u.pathname.replace(/\/+$/, '').replace(/[^\/]*$/, '');
      if (!/(live|channel|(^|[\/_-])tv([\/_-]|$))/i.test(dir) || /movie|series|categor|genre|country/i.test(dir)) return;
      const g = groups[dir] || (groups[dir] = new Map());
      if (!g.has(u.href.split('#')[0])) g.set(u.href.split('#')[0], (l.alt || l.text || '').slice(0, 60));
    });
    const best = Object.values(groups).sort((a, b) => b.size - a.size)[0];
    if (best && best.size >= 3) {
      const pages = Array.from(best.entries()).slice(0, 200);
      const out2 = [];
      let k = 0;
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (k < pages.length) {
          const [pu, nm] = pages[k++];
          const r = await peekUrl(pu, 8000);
          if (!r || !r.txt) continue;
          let vids = videosIn(r.txt, pu).filter((v) => /\.m3u8|\.mp4|\/live|\/hls/i.test(v));
          if (!vids.length) {                    // the player sits in an iframe: open it once
            const fr = (r.txt.match(/<iframe[^>]+src\s*=\s*["']([^"']+)["']/i) || [])[1];
            if (fr) { try { const fu = new URL(fr, pu).href; const f = await peekUrl(fu, 8000); if (f && f.txt) vids = videosIn(f.txt, fu).filter((v) => /\.m3u8|\.mp4|\/live|\/hls/i.test(v)); } catch (e) {} }
          }
          const title = nm || ((r.txt.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim();
          if (vids[0] && title) out2.push({ name: title.replace(/\s*[|\-–].*$/, '').trim() || title, url: vids[0], logo: '', cat: 'Live TV' });
        }
      }));
      if (out2.length) return out2;
      apiSample('Live TV channel page ' + hostLabel(src), pages[0][0], '');
    }
  }
  if (txt && !txt.trimStart().startsWith('#EXTM3U')) {
    // a player page whose channel list is written inside its own scripts (video.js playlist: name + src .m3u8)
    const scriptTexts = [txt];
    { const sre0 = /<script[^>]+src\s*=\s*["']([^"']+)["']/gi; let s0; const got = new Set();
      while ((s0 = sre0.exec(txt)) && got.size < 10) { try { const su = new URL(s0[1], base).href; if (!got.has(su)) { got.add(su); const js = await getText(su); if (js) scriptTexts.push(js); } } catch (e) {} } }
    const fromJs = [];
    scriptTexts.forEach((js) => {
      // objects with up to one level of nested objects ({name:'..', sources:[{src:'..m3u8'}], thumbnail:[{..}]})
      const re = /\{(?:[^{}]|\{[^{}]*\})*\}/g;
      let m;
      while ((m = re.exec(js)) && fromJs.length < 3000) {
        const block = m[0];
        if (block.length > 4000 || !/\.m3u8/.test(block)) continue;
        const url = (block.match(/["'`]([^"'`\s]+\.m3u8[^"'`\s]*)["'`]/) || [])[1];
        const name = (block.match(/(?:name|title|label|channel(?:_?name)?)\s*[:=]\s*["'`]([^"'`]{1,80})["'`]/i) || [])[1];
        const logo = (block.match(/(?:thumbnail|poster|logo|image|img)[^"'`]{0,40}["'`]([^"'`\s]+\.(?:png|jpe?g|webp|gif|svg))["'`]/i) || [])[1];
        const cat = (block.match(/(?:category|group|genre)\s*[:=]\s*["'`]([^"'`]{1,40})["'`]/i) || [])[1];
        if (url && name) fromJs.push({ name: name.trim(), url: abs(url), logo: logo ? abs(logo) : '', cat: (cat || 'Live TV').trim() });
      }
    });
    if (fromJs.length >= 2) return fromJs;
    // a live TV page drawn by JavaScript: look in its scripts for the data address that lists the channels
    const seen = new Set();
    const cands = apiPaths(txt);
    const sre = /<script[^>]+src\s*=\s*["']([^"']+)["']/gi; let sm;
    while ((sm = sre.exec(txt)) && seen.size < 10) { try { const su = new URL(sm[1], base).href; if (!seen.has(su)) { seen.add(su); const js = await getText(su); if (js) apiPaths(js).forEach((x) => cands.push(x)); } } catch (e) {} }
    for (const c of Array.from(new Set(cands)).slice(0, 25)) {
      let cu; try { cu = new URL(c, base).href; } catch (e) { continue; }
      const r = await peekUrl(cu, 8000);
      if (!r || !r.txt) continue;
      let j; try { j = JSON.parse(r.txt); } catch (e) { continue; }
      const found = [];
      (function walk(o, d) {
        if (!o || d > 8 || found.length > 3000) return;
        if (Array.isArray(o)) return o.forEach((x) => walk(x, d + 1));
        if (typeof o !== 'object') return;
        const url = Object.values(o).find((v) => typeof v === 'string' && /\.m3u8|\/live\/|\/hls\/|\.ts(\?|$)|rtmp:|\/stream/i.test(v));
        const name = o.name || o.title || o.channel_name || o.channelName;
        if (url && name) found.push({ name: String(name).trim(), url: abs(url), logo: o.logo || o.image || o.icon ? abs(o.logo || o.image || o.icon) : '', cat: String(o.category || o.group || o.genre || 'Live TV').trim() });
        else Object.values(o).forEach((v) => { if (v && typeof v === 'object') walk(v, d + 1); });
      })(j, 0);
      if (found.length) { apiSample('Live TV ' + hostLabel(src), cu, r.txt); return found.slice(0, 3000); }
    }
    apiSample('Live TV page ' + hostLabel(src), src, txt);
  }
  if (txt && txt.trimStart().startsWith('#EXTM3U')) {
    let cur = null;
    txt.split(/\r?\n/).forEach((line) => {
      const l = line.trim();
      if (l.startsWith('#EXTINF')) cur = { name: l.slice(l.lastIndexOf(',') + 1).trim(), logo: (l.match(/tvg-logo="([^"]*)"/) || [])[1] || '', cat: (l.match(/group-title="([^"]*)"/) || [])[1] || 'Live TV' };
      else if (l && !l.startsWith('#') && cur) { out.push({ name: cur.name, url: abs(l), logo: cur.logo ? abs(cur.logo) : '', cat: cur.cat }); cur = null; }
    });
  }
  return out.slice(0, 3000);
}
async function writeLive(outDir, w) {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8')); } catch (e) {}
  const kb = loadBdix();
  const srcs = LIVE_SOURCES.concat(Object.keys(kb).filter((u) => kb[u].live && !kb[u].dead));
  for (const src of Array.from(new Set(srcs))) {
    const ch = await readChannels(src);
    if (ch.length) { saved[src] = { at: Date.now(), label: /172\.17\.50\.112/.test(src) ? 'ISP Live TV' : /jatrapala/i.test(src) ? 'Jatrapala' : hostLabel(src), channels: ch }; console.log('Live TV: ' + ch.length + ' channels from ' + hostLabel(src)); }
  }
  fs.writeFileSync(LIVE_FILE, JSON.stringify(saved));
  const all = [];
  Object.keys(saved).forEach((src) => (saved[src].channels || []).forEach((c) => all.push(Object.assign({ src, label: saved[src].label }, c))));
  if (!all.length) return null;
  // one card per channel name; the same channel from several servers = several links
  const byName = new Map();
  all.forEach((c) => { const k = c.name.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, ''); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(c); });
  const metas = [];
  const cats = new Set();
  byName.forEach((list, k) => {
    const c = list[0];
    const id = 'dmtv.' + Buffer.from(k || c.name).toString('base64url').slice(0, 120);
    const meta = { id, type: 'tv', name: c.name, poster: c.logo || undefined, posterShape: 'square', logo: c.logo || undefined, genres: [c.cat], description: c.cat + ' · ' + list.map((x) => x.label).join(', ') };
    cats.add(c.cat);
    metas.push(meta);
    w('meta/tv/' + id + '.json', { meta });
    w('stream/tv/' + id + '.json', { streams: list.map((x) => ({ name: x.label, title: x.name + (x.cat ? '\n' + x.cat : ''), url: x.url, behaviorHints: { notWebReady: true } })) });
  });
  metas.sort((a, b) => a.name.localeCompare(b.name));
  w('catalog/tv/dm-live.json', { metas });
  Array.from(cats).forEach((g) => w('catalog/tv/dm-live/genre=' + g.replace(/[\/]/g, '-') + '.json', { metas: metas.filter((m) => m.genres[0] === g) }));
  // a separate Sports row: sports / cricket / football channels from every live server
  const SPORT = /sport|cricket|football|soccer|\bt ?sports\b|\bgtv\b|gazi tv|ptv sports|star sports|sony (ten|six|sports)|willow|bein|eurosport|ten sports|a ?sports|fifa|wwe|nba|ipl|bpl|\bespn\b|sky sports|fox sports|dazn|setanta/i;
  const sports = metas.filter((m) => SPORT.test(m.name + ' ' + (m.genres || []).join(' ')));
  w('catalog/tv/dm-sports.json', { metas: sports });
  return { type: 'tv', id: 'dm-live', name: 'Dhaka Live TV', extra: [{ name: 'genre', options: Array.from(cats).map((g) => g.replace(/[\\/]/g, '-')).sort(), isRequired: false }] };
}

// in the cloud a title can be written only when the phone sent its files (movies) or its episode list (series)
// Episode files that a server lists one by one as "movies" ("Hi.Bye.Mama.E01.mkv", "Show_episode10_x.ts") become
// ONE series card with all its episodes (like weekly-show folders). Needs 3+ episodes of the same show name in the
// same folder (a season folder like "S01" or "Episode-1-to-45" counts as its show folder). The single files are
// dropped from the list. A folder that already is a card is left alone.
const EP_MARK = /(?:^|[^a-z0-9])(?:s(\d{1,2})[ ._-]*e(\d{1,3})|e(\d{2,3})|ep\.?[ ._-]*(\d{1,3})|episode[ ._-]*(\d{1,3}))(?![0-9])/i;
const SEASONISH = /^(?:season|s)[ ._-]*\d+\b|\bS\d{1,2}\b|^episodes?[ ._-]*\d+[ ._-]*to[ ._-]*\d+|^\d+[ ._-]*to[ ._-]*\d+$/i;
function foldEpisodeFiles(items) {
  const have = new Set(items.map((e) => String(e.url).replace(/\/?$/, '/')));
  const groups = new Map();
  items.forEach((e, i) => {
    if (e.type !== 'movie' || !e.isFile) return;
    const u = String(e.url).split('?')[0], file = lastSeg(u);
    const m = file.match(EP_MARK);
    if (!m) return;
    const show = cleanName(file.slice(0, m.index).replace(/[ ._-]+$/, ''));
    if (show.length < 2) return;
    let dir = u.replace(/[^/]*$/, '');
    if (SEASONISH.test(lastSeg(dir))) dir = dir.replace(/[^/]*\/$/, '');
    const k = dir + '|' + show.toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ').trim();
    if (!groups.has(k)) groups.set(k, { dir, show, list: [] });
    groups.get(k).list.push(i);
  });
  const drop = new Set(), add = [];
  const perDir = {};
  groups.forEach((g) => { if (g.list.length >= 3) perDir[g.dir] = (perDir[g.dir] || 0) + 1; });
  groups.forEach((g) => {
    if (g.list.length < 3) return;
    const url = perDir[g.dir] > 1 ? g.dir + '#' + encodeURIComponent(g.show) : g.dir;
    if (have.has(url.replace(/\/?$/, '/'))) return;
    const first = items[g.list[0]];
    const ym = safeDecode(lastSeg(g.dir)).match(/\(\s*((?:19|20)\d\d)/);
    const eps = g.list.map((i) => {
      const e = items[i], f = lastSeg(e.url), pe = parseEpisode(f, e.url);
      const sz = (e.files && e.files[0] && e.files[0].size) || e.size;
      return { file: f, url: e.url, season: pe.season, episode: pe.episode, size: sz || undefined };
    }).sort((a, b) => a.season - b.season || (a.episode || 0) - (b.episode || 0));
    const seen = new Set();
    const uniq = eps.filter((x) => { const k = x.season + ':' + x.episode; if (x.episode === null || !seen.has(k)) { seen.add(k); return true; } return false; });
    g.list.forEach((i) => drop.add(i));
    add.push({ type: 'series', url, cat: first.cat, name: g.show, year: ym ? ym[1] : '', isFile: false,
      added: Math.min.apply(null, g.list.map((i) => items[i].added || 0)), src: first.src, srcLabel: first.srcLabel, eps: uniq, listedAt: Date.now() });
  });
  if (add.length) console.log('Episode files shown as one series card: ' + add.length + ' series from ' + drop.size + ' files.');
  return items.filter((e, i) => !drop.has(i)).concat(add);
}

function listedAll(e) {
  const ok = (x) => x && (x.type === 'movie' ? (x.isFile || (x.files && x.files.length)) : Array.isArray(x.eps));
  return ok(e) && (e.mirrors || []).every((m) => ok(byId[m]));
}

async function exportSite(outDir) {
  tidMap = null;
  const fullIndex = index;   // the whole list, even when only some folders or years are exported
  // optional: CATS="Hollywood,Korean" exports only those folders (smaller, faster)
  const only = (process.env.CATS || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (only.length) { index = index.filter((e) => only.indexOf(e.cat) >= 0); console.log('Only these folders: ' + only.join(', ') + ' (' + index.length + ' titles)'); }
  // optional: MIN_YEAR=2018 handles only titles from that year on (much faster)
  const minYear = parseInt(process.env.MIN_YEAR || '0', 10);
  const allIndex = index;
  const maxYear = parseInt(process.env.MAX_YEAR || '0', 10);   // optional: MAX_YEAR=2024 stops at that year
  const inRange = (e) => { const y = parseInt(e.year, 10) || 0; return y >= minYear && (!maxYear || y <= maxYear); };
  const todoSet = (minYear || maxYear) ? new Set(index.filter(inRange).map((e) => e.id)) : null;
  if (todoSet) console.log('Only titles from ' + (minYear || 'the start') + (maxYear ? ' to ' + maxYear : ' on') + ': ' + todoSet.size + ' of ' + index.length);
  const w = (rel, obj) => {
    const f = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(obj));
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  const man = manifest();
  man.catalogs.forEach((c) => { c.extra = c.extra.filter((x) => x.name !== 'search'); });   // a static site cannot search
  // Live TV rows are off: the owner runs live TV in his own ISP TV app (LIVE=1 turns them back on)
  const live = process.env.LIVE === '1' ? await writeLive(outDir, w) : null;
  if (live) {
    man.catalogs.unshift(live);
    if (fs.existsSync(path.join(outDir, 'catalog/tv/dm-sports.json')) && JSON.parse(fs.readFileSync(path.join(outDir, 'catalog/tv/dm-sports.json'), 'utf8')).metas.length) man.catalogs.unshift({ type: 'tv', id: 'dm-sports', name: 'Dhaka Sports', extra: [] });
    man.types = man.types.concat(['tv']); man.idPrefixes = man.idPrefixes.concat(['dmtv.']);
  }
  w('manifest.json', man);
  // catalog pages
  for (const c of man.catalogs) {
    if (c.type === 'tv') continue;
    const cat = c.id.replace('dm-' + c.type + '-', '');
    const items = catItems(c.type, cat);
    const pages = Math.max(1, Math.ceil(items.length / CFG.pageSize));
    for (let n = 0; n < pages; n++) {
      const metas = items.slice(n * CFG.pageSize, (n + 1) * CFG.pageSize).map((e) => toMeta(e));
      const rel = n === 0 ? 'catalog/' + c.type + '/' + c.id + '.json' : 'catalog/' + c.type + '/' + c.id + '/skip=' + (n * CFG.pageSize) + '.json';
      w(rel, { metas });
    }
  }
  // list of every title, for the search service on Vercel
  const writeSearch = () => w('search-index.json', fullIndex.filter(shown).map((e) => [
    e.id, e.type, e.name, e.year || '', String(e.poster || '').replace('https://image.tmdb.org/t/p/w342', ''), e.cat,
    e.det && e.det.rating ? +e.det.rating : 0, e.det ? e.det.genres.join('|') : '', e.tid || 0, e.added || 0,
    e.det ? (e.det.alt || []).concat(e.det.title && searchName(e) !== e.name ? [e.det.title] : []).join(' | ') : '', e.det && e.det.collection ? e.det.collection.name : '', e.det ? e.det.runtime || 0 : 0,
    e.complete === undefined ? '' : e.complete,
    e.det ? (e.det.directorFull || []).map((c) => c[0]).concat((e.det.castFull || []).slice(0, 5).map((c) => c[0])).join(' | ') : '',
    e.det && e.det.imdb ? e.det.imdb : ''
  ]));
  writeSearch();
  console.log('Catalog pages written. Now reading every title for episodes and files...');
  let i = 0, done = 0;
  const total = todoSet ? todoSet.size : index.length, t0 = Date.now();
  async function one() {
    while (i < index.length) {
      const e = index[i++];
      if (!shown(e)) continue;                               // shown on the page of the same title from Dhaka Movie
      const keepAsIs = CLOUD && !listedAll(e);              // cloud: no file list for it -> keep its pages as they are
      if (keepAsIs && !fs.existsSync(path.join(outDir, 'meta', e.type, e.id + '.json'))) continue;
      if (todoSet && !todoSet.has(e.id)) continue;
      const mf = path.join(outDir, 'meta', e.type, e.id + '.json');
      const mirSig = (e.mirrors || []).join(',');
      const mirChanged = mirSig !== (e.mirDone || '');
      if (process.env.SUBS && fs.existsSync(mf)) {
        // streams-only pass: rewrite the stream files (subtitles, quality, size)
        try {
          const wr = (rel, o) => { if (o.streams.length) w(rel, o); };
          if (e.type === 'movie') wr('stream/movie/' + e.id + '.json', await streams('movie', e.id));
          else {
            const j = JSON.parse(fs.readFileSync(mf, 'utf8'));
            for (const v of ((j.meta && j.meta.videos) || [])) wr('stream/series/' + v.id + '.json', await streams('series', v.id));
            showCache.delete(e.id);
          }
        } catch (err) {}
        done++;
        if (done % 25 === 0) { const el = (Date.now() - t0) / 1000; console.log(done + ' / ' + total + ' titles done, about ' + Math.round((total - done) * el / done / 60) + ' minutes left'); }
        continue;
      }
      if (keepAsIs && mirChanged && fs.existsSync(mf)) {
        // cloud, the main card's files were not sent this time but a new server has the same title (e.g. Jatrapala):
        // add the new server's links to the pages already written, keep the old links
        try {
          const merge = (rel, fresh) => {
            let old = null; try { old = JSON.parse(fs.readFileSync(path.join(outDir, rel), 'utf8')); } catch (err) {}
            const seen = new Set(), out = [];
            ((old && old.streams) || []).concat((fresh && fresh.streams) || []).forEach((x) => { if (x && x.url && !seen.has(x.url)) { seen.add(x.url); out.push(x); } });
            if (out.length) w(rel, Object.assign({}, old || {}, { streams: out }));
          };
          if (e.type === 'movie') merge('stream/movie/' + e.id + '.json', await streams('movie', e.id));
          else {
            const j = JSON.parse(fs.readFileSync(mf, 'utf8'));
            for (const v of ((j.meta && j.meta.videos) || [])) merge('stream/series/' + v.id + '.json', await streams('series', v.id));
            showCache.delete(e.id);
          }
          e.mirDone = mirSig;
        } catch (err) {}
      }
      if (keepAsIs || (!process.env.REFRESH && !mirChanged && fs.existsSync(mf))) {
        // already exported: only refresh the picture and description
        try {
          const j = JSON.parse(fs.readFileSync(mf, 'utf8'));
          if (j && j.meta) {
            Object.assign(j.meta, toMeta(e, true));
            if (e.type === 'series' && e.tid && j.meta.videos && !j.meta.videos.some((v) => v.thumbnail || v.overview)) await enrichVideos(j.meta, e);
            if (e.type === 'series') {
              const av = availability(e, j.meta.videos);
              if (av) { e.complete = av.complete ? 1 : 0; j.meta.description = (j.meta.description || '') + '\n\n' + av.text; }
            }
            const ss = serverSummary(outDir, e, j.meta.videos);
            if (ss) j.meta.description = (j.meta.description || '') + '\n\n' + ss;
            fs.writeFileSync(mf, JSON.stringify(j));
          }
        } catch (err) {}
        done++; continue;
      }
      try {
        const m = await meta(e.type, e.id);
        w('meta/' + e.type + '/' + e.id + '.json', m);
        if (e.type === 'movie') w('stream/movie/' + e.id + '.json', await streams('movie', e.id));
        else {
          for (const v of (m.meta.videos || [])) w('stream/series/' + v.id + '.json', await streams('series', v.id));
          showCache.delete(e.id);
        }
        const ss2 = serverSummary(outDir, e, m.meta.videos);
        if (ss2) { m.meta.description = (m.meta.description || '') + '\n\n' + ss2; w('meta/' + e.type + '/' + e.id + '.json', m); }
        e.mirDone = mirSig;
      } catch (err) { console.log('skipped ' + e.name + ': ' + (err.message || err)); }
      done++;
      if (done % 25 === 0) { const el = (Date.now() - t0) / 1000; console.log(done + ' / ' + total + ' titles done, about ' + Math.round((total - done) * el / done / 60) + ' minutes left'); }
    }
  }
  await Promise.all(Array.from({ length: CFG.parallel }, one));
  writeSearch();
  writeLinks(outDir, fullIndex);
  // Emby / Jellyfin servers with a public no-password user: the plugin searches them live on your network
  try {
    const kb = loadBdix(), list = {};
    Object.keys(kb).forEach((u) => { const k = kb[u]; if (k.kind === 'emby' && k.embyBase && k.embyUser !== undefined) list[k.embyBase] = { base: k.embyBase, user: k.embyUser, name: k.name || hostLabel(k.embyBase) }; });
    w('servers.json', { emby: Object.values(list) });
  } catch (e) {}
  index = fullIndex; save();
  console.log('Finished. ' + total + ' titles written to ' + outDir);
}

// ---------- phone + cloud split ----------
// crawl (phone): read the BDIX servers only, store file / episode lists, send a small packed file to GitHub.
// cloud (GitHub Actions): posters, details and the 100,000+ page files, so the phone stays light.
const TMDB_FIELDS = ['tid', 'poster', 'background', 'description', 'det', 'posterTried', 'retryAt', 'matchedBy', 'complete', 'mirDone', 'mv', 'omdbTried2', 'omdbPoster', 'wdTried3', 'wdPoster', 'kmTried', 'kmPoster', 'bigTried2', 'bigPoster', 'tvmTried', 'aniTried', 'jikTried', 'oxooRetry', 'prefixRetry'];
// ---------- daily phone job (owner 2027-01-02: Termux took 79% of the battery; now once a day, 5 minutes) ----------
// The cloud writes data/daily-plan.json: the folders where new films land (year folders and the like, with a short
// fingerprint of every name already known there) and the running series (show folders). The phone reads only those,
// only on servers that answer on its network, and sends the new part as a small file in data/delta/. The cloud
// merges it into data/crawl.json.gz. The phone never loads the 278,000-title list for this.
const h8 = (s) => require('crypto').createHash('md5').update(String(s).toLowerCase()).digest('hex').slice(0, 8);
const folderLike = (u) => /^https?:\/\//i.test(u) && u.indexOf('/#') < 0 && !/\/Items\/|\/Videos\/|[?&]|\.html?$|\.php|\/watch\//i.test(u);
const parentOf = (u) => String(u).split('?')[0].replace(/\/$/, '').replace(/[^\/]+$/, '');
function writeDailyPlan(file) {
  const Y = new Date().getFullYear(), par = new Map();
  index.forEach((e) => {
    if (!e || !folderLike(e.url) || deniedHost(e.url) || !(/\/$/.test(e.url) || e.isFile)) return;   // copies (dup) too: their names are known
    const p = parentOf(e.url);
    if (!/^https?:\/\/[^\/]+\/.+/.test(p)) return;          // never a whole server's front folder
    let r = par.get(p); if (!r) { r = { u: p, s: srcOf(e), l: e.srcLabel || '', cats: {}, recent: 0, h: [] }; par.set(p, r); }
    r.h.push(h8(lastSeg(e.url))); r.cats[e.cat || 'Other'] = (r.cats[e.cat || 'Other'] || 0) + 1;
    if (!e.dup && (parseInt(e.year, 10) || 0) >= Y - 2) r.recent++;   // this year and the two before (late uploads)
  });
  const folders = Array.from(par.values()).filter((r) => r.recent >= 2 && r.h.length <= 6000)
    .sort((a, b) => b.recent - a.recent).slice(0, 1500)
    .map((r) => ({ u: r.u, s: r.s, l: r.l, c: Object.keys(r.cats).sort((a, b) => r.cats[b] - r.cats[a])[0], h: r.h }));
  const running = (e) => { const st = (e.det && e.det.status) || ''; return st ? /returning|production|planned|pilot/i.test(st) : (parseInt(e.year, 10) || 0) >= Y - 2; };
  const shows = index.filter((e) => e && e.type === 'series' && !e.dup && folderLike(e.url) && /\/$/.test(e.url) && !deniedHost(e.url) && Array.isArray(e.eps) && e.eps.length && running(e))
    .sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0)).slice(0, 3000)
    .map((e) => ({ u: e.url, s: srcOf(e), l: e.srcLabel || '', n: e.eps.length }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), folders, shows }));
  console.log('Daily plan for the phone: ' + folders.length + ' folders where new titles land, ' + shows.length + ' running series.');
}
// the phone's small files (data/delta/*.json) into the big pack; returns the merged file names
function mergeDeltas(pack, dir) {
  let files = []; try { files = fs.readdirSync(dir).filter((f) => /\.json$/.test(f)).sort(); } catch (e) { return []; }
  if (!files.length) return [];
  const map = new Map(); (pack.items = pack.items || []).forEach((e) => { if (e && e.url) map.set(enc(e.url), e); });
  let added = 0, grew = 0, bad = 0;
  files.forEach((f) => {
    let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { bad++; return; }
    (d.items || []).forEach((x) => {
      if (!x || !x.url || deniedHost(x.url)) return;
      const id = enc(x.url), o = map.get(id);
      if (!o) { x.id = id; pack.items.push(x); map.set(id, x); added++; return; }
      delete o.missing;
      if (x.files && x.files.length && !(o.files && o.files.length)) o.files = x.files;
      if (Array.isArray(x.eps) && x.eps.length > (o.eps || []).length) { o.eps = x.eps; o.listedAt = x.listedAt; grew++; }
    });
    (d.shows || []).forEach((x) => {
      const o = x && x.url && map.get(enc(x.url));
      if (o && Array.isArray(x.eps) && x.eps.length > (o.eps || []).length) { o.eps = x.eps; o.listedAt = x.listedAt || d.at; o.epAt = d.at; grew++; }
    });
  });
  console.log('Phone daily updates merged: ' + files.length + ' file(s), ' + added + ' new titles, ' + grew + ' series with new episodes' + (bad ? ', ' + bad + ' file(s) could not be read' : '') + '.');
  return files;
}

if (process.argv[2] === 'crawl') {
  const zlib = require('zlib');
  const { execSync } = require('child_process');
  const repo = path.resolve(process.argv[3] || 'repo');
  fs.mkdirSync(path.dirname(CFG.indexFile), { recursive: true });
  loadIndex();
  // titles GitHub has (the last pack sent) but the phone's own list lacks are taken back from that pack, so a lost or
  // half-written list on the phone cannot shrink the site (2027-01-01: 143k sent of 277k; the cloud stopped at its 60% check)
  try {
    const pk = path.join(repo, 'data', 'crawl.json.gz');
    if (fs.existsSync(pk)) {
      const items = (JSON.parse(zlib.gunzipSync(fs.readFileSync(pk))).items || []);
      let back = 0;
      items.forEach((e) => {
        if (!e || !e.url || deniedHost(e.url)) return; const id = enc(e.url);
        // a series the daily job found new episodes for keeps the longer list
        if (byId[id]) { const o = byId[id]; if (Array.isArray(e.eps) && e.eps.length > (o.eps || []).length) { o.eps = e.eps; o.listedAt = e.listedAt; } return; }
        e.id = id; index.push(e); byId[id] = e; back++;
      });
      if (back) console.log('Took back ' + back + ' titles from the last pack on GitHub (the phone\'s list had ' + (index.length - back) + ').');
    }
  } catch (e) { console.log('Last pack not read: ' + e.message); }
  // memory watch: the highest use during the run goes into the report (the phone ran out of memory on 2026-12-16)
  const v8 = require('v8');
  let peakMem = 0;
  const memTimer = setInterval(() => { const u = process.memoryUsage().heapUsed; if (u > peakMem) peakMem = u; }, 2000);
  memTimer.unref();
  process.on('exit', () => { const lim = v8.getHeapStatistics().heap_size_limit; console.log('Memory used at most: ' + Math.round(peakMem / 1048576) + ' MB of ' + Math.round(lim / 1048576) + ' MB (' + Math.round(peakMem / lim * 100) + '%)'); });
  (async () => {
    try { await installLocalDns(); } catch (e) { console.log('Local DNS fallback skipped: ' + e.message); }
    console.log('Looking for new titles on the servers (phone part)...');
    const before = new Set(Object.keys(byId));
    await buildIndex(true, true);
    if (state.error) console.log('Problem while reading: ' + state.error);
    console.log('Titles in list: ' + index.length + '. New since last time: ' + (state.newCount || 0));
    // file / episode lists the cloud cannot read itself: new titles first, then old ones a few at a time
    // one-time big catch-up (addon/lists-full.txt differs from ~/.dhaka-lists-full): up to 4000 lists, 20 minutes
    const lfFlag = (() => { try { return fs.readFileSync(path.join(repo, 'addon', 'lists-full.txt'), 'utf8').trim(); } catch (e) { return ''; } })();
    const lfMark = path.join(os.homedir(), '.dhaka-lists-full');
    const lfFull = !!lfFlag && lfFlag !== (() => { try { return fs.readFileSync(lfMark, 'utf8').trim(); } catch (e) { return ''; } })();
    const week = 7 * 24 * 3600 * 1000, max = lfFull ? 4000 : parseInt(process.env.LIST_MAX || '250', 10);
    const listUntil = Math.min(Date.now() + (lfFull ? 20 : 15) * 60000, RUN_END + 5 * 60000);
    const folder = (e) => String(e.url).indexOf('/#') < 0 && !/\/Items\/[^/]+$/.test(e.url);   // a folder on a file server
    const needs = index.filter((e) => !e.dup && folder(e) && (e.type === 'series'
        ? (!Array.isArray(e.eps) || Date.now() - (e.listedAt || 0) > week)
        : (!e.isFile && !e.subsAt)))
      // series never listed first (a card with no episodes is useless), then new titles, then the rest
      .sort((a, b) => ((a.type === 'series' && !Array.isArray(a.eps)) ? 0 : 1) - ((b.type === 'series' && !Array.isArray(b.eps)) ? 0 : 1)
        || (before.has(a.id) ? 1 : 0) - (before.has(b.id) ? 1 : 0)).slice(0, max);
    let i = 0;
    await Promise.all(Array.from({ length: lfFull ? 6 : 4 }, async () => {
      while (i < needs.length && Date.now() < listUntil) {
        const e = needs[i++];
        try {
          if (!e.poster && !e.folderPoster) {
            const l = await list(e.url);
            const im = (l.imgs || []).sort((a, b) => (/poster|folder|cover|thumb/i.test(b.name) ? 1 : 0) - (/poster|folder|cover|thumb/i.test(a.name) ? 1 : 0))[0];
            if (im) e.folderPoster = im.url;
          }
          if (e.type === 'series') {
            showCache.delete(e.id);
            const keep = e.eps; delete e.eps;
            const l = await showEpisodes(e);
            if (l.length) { e.eps = l.map((x) => ({ file: x.file, url: x.url, season: x.season, episode: x.episode, size: x.size || sizeOf.get(x.url) || undefined, subs: (x.subs || []).length ? x.subs : undefined })); e.listedAt = Date.now(); }
            else if (keep) e.eps = keep;
          } else {
            if (!(e.files && e.files.length)) { const f = await movieFiles(e); if (f.length) e.files = f.map((x) => ({ file: x.file, url: x.url, size: x.size || sizeOf.get(x.url) || undefined })); }
            const subs = await movieSubs(e);
            if (subs.length) e.subs = subs;
            e.subsAt = Date.now();
          }
        } catch (err) {}
      }
    }));
    console.log('File lists read for ' + Math.min(i, needs.length) + ' titles' + (lfFull ? ' (one-time catch-up)' : '') + '.');
    if (lfFull && i >= needs.length) { try { fs.writeFileSync(lfMark, lfFlag); } catch (e) {} }
    save();
    await ownerSamples(repo);
    // samples of sites to write a reader for (owner's request): first part of each page, at most once a day
    try {
      const sf = path.join(repo, 'status', 'site-samples.txt');
      const fresh1 = fs.existsSync(sf) && Date.now() - fs.statSync(sf).mtimeMs < 20 * 3600 * 1000 && /^Samples v5/.test(fs.readFileSync(sf, 'utf8'));
      if (!fresh1) {
        // v4: Flixhub (series pages show one episode only; series list stops at 86): list, page 2, a series page,
        // its episode links, and search pages
        const pickF = (txt) => txt.split('\n').filter((l) => /watch\/|episode|season|stream\/|page=|search|<source|\.m3u8|\.mp4|\.mkv|data-|onclick|fetch\(|ajax|api\//i.test(l) && !/<link|stylesheet|<meta/i.test(l)).slice(0, 200).map((l) => l.trim().slice(0, 500)).join('\n');
        const gotF = async (u) => { try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) }); return { s: r.status, t: await r.text() }; } catch (e) { return { s: 'failed ' + e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : ''), t: '' }; } };
        let outF = 'Samples v5 ' + new Date().toISOString() + ' on ' + (process.env.DHAKA_NET || '?') + '\n';
        // v5: how to list ALL series (the TV page is rails, not paged): sitemap, robots, category / genre pages,
        // and the script addresses the search box and "load more" use
        const fl = ['https://flixhub.net/sitemap.xml', 'https://flixhub.net/robots.txt', 'https://flixhub.net/sitemap_index.xml', 'https://flixhub.net/tv-shows?category=all', 'https://flixhub.net/tv-shows?sort=latest&page=2', 'https://flixhub.net/browse?type=series', 'https://flixhub.net/?s=prison'];
        try { const r = await gotF('https://flixhub.net/tv-shows'); outF += '\n===== scripts and api addresses on /tv-shows\n' + Array.from(new Set((r.t.match(/(?:src|href)=["'][^"']*(?:\.js|category|genre|page=)[^"']*["']|fetch\([^)]{0,200}\)|["'`]\/(?:api|ajax|search|load)[^"'`]{0,120}["'`]/gi) || []))).slice(0, 120).join('\n') + '\n';
          const js = Array.from(new Set((r.t.match(/src=["']([^"']+\.js[^"']*)["']/gi) || []).map((x) => x.replace(/^src=["']|["']$/g, '')))).filter((x) => !/cdn|jquery|bootstrap|swiper|fontawesome|google/i.test(x)).slice(0, 6);
          for (const j of js) { const u = new URL(j, 'https://flixhub.net/').href; const rj = await gotF(u); outF += '\n===== ' + u + ' -> ' + rj.s + ' (' + rj.t.length + ' chars)\n' + Array.from(new Set(rj.t.match(/fetch\([^)]{0,200}\)|["'`][^"'`]*(?:\/api\/|search|ajax|load|page=|offset)[^"'`]{0,120}["'`]/gi) || [])).slice(0, 80).join('\n') + '\n'; }
        } catch (e) {}
        let ser = '';
        for (const u of fl) { const r = await gotF(u); outF += '\n===== ' + u + ' -> ' + r.s + ' (' + r.t.length + ' chars)\n' + pickF(r.t) + '\n'; if (!ser) ser = ((r.t.match(/href=["']([^"']*\/watch\/series\/[^"']+)["']/i) || [])[1] || ''); }
        if (ser) {
          const su = new URL(ser.replace(/&amp;/g, '&'), 'https://flixhub.net/').href; const r = await gotF(su);
          outF += '\n===== ' + su + ' -> ' + r.s + ' (' + r.t.length + ' chars)\n' + pickF(r.t) + '\n';
          const body = r.t.replace(/<script[\s\S]*?<\/script>/gi, (x) => /episode|season|stream/i.test(x) ? x : '').replace(/<(svg|style|head)[\s\S]*?<\/\1>/gi, '');
          const at = body.search(/episode|season/i); if (at >= 0) outF += '\n----- around the episodes\n' + body.slice(Math.max(0, at - 1500), at + 5000).replace(/\s+/g, ' ') + '\n';
          const ep = (r.t.match(/href=["']([^"']*(?:episode|season)[^"']*)["']/i) || [])[1];
          if (ep) { const u2 = new URL(ep.replace(/&amp;/g, '&'), su).href; const r2 = await gotF(u2); outF += '\n===== ' + u2 + ' -> ' + r2.s + '\n' + pickF(r2.t) + '\n'; }
        }
        fs.mkdirSync(path.dirname(sf), { recursive: true });
        fs.writeFileSync(sf, outF);
        console.log('Site samples saved (status/site-samples.txt).');
      }
      if (false) {
        // v2: the parts that matter (item links, page numbers, player, episodes, paid marks) of list and watch pages
        const pick = (txt) => txt.split('\n').filter((l) => /watch\/|page|<source|\.m3u8|\.mp4|\.mkv|file\s*[:=]|sources|episode|season|prime|premium|subscri|player|<video|iframe|data-/i.test(l) && !/<link|stylesheet|<meta/i.test(l))
          .slice(0, 160).map((l) => l.trim().slice(0, 400)).join('\n');
        let out2 = 'Samples v3 ' + new Date().toISOString() + ' on ' + (process.env.DHAKA_NET || '?') + '\n';
        const got = async (u) => { try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) }); return { s: r.status, t: await r.text() }; } catch (e) { return { s: 'failed ' + e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : ''), t: '' }; } };
        const list2 = ['http://jatrapala.com/movies.html', 'http://jatrapala.com/tv-series.html', 'http://jatrapala.com/watch/garividi-lakshmi-2026-movie.html'];
        let tvList = '';
        try { const r = await fetch('http://jatrapala.com/filter_tvseries/1', { method: 'POST', headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: 'action=fetch_data&minimum_rating=0&maximum_rating=10&category=&country=&language=&sort=&page=1', signal: AbortSignal.timeout(12000) }); tvList = (await r.text()).replace(/\\\//g, '/'); } catch (e) {}
        const w = (tvList.match(/(http:\/\/jatrapala\.com\/watch\/[a-z0-9-]+\.html)/i) || [])[1];
        if (w) list2.push(w);
        for (const u of list2) { const r = await got(u); out2 += '\n===== ' + u + ' -> ' + r.s + ' (' + r.t.length + ' chars)\n' + pick(r.t) + '\n'; }
        if (w) {
          const r = await got(w);
          const ep = (r.t.match(/href=["']([^"']*(?:episode|[?&]ep=|key=)[^"']*)["']/i) || [])[1];
          if (ep) { const u2 = new URL(ep.replace(/&amp;/g, '&'), w).href; const r2 = await got(u2); out2 += '\n===== ' + u2 + ' -> ' + r2.s + '\n' + pick(r2.t) + '\n'; }
        }
        fs.mkdirSync(path.dirname(sf), { recursive: true });
        fs.writeFileSync(sf, out2);
        console.log('Site samples saved (status/site-samples.txt).');
      }
      if (false) {
        const pages = ['http://jatrapala.com/', 'http://jatrapala.com/watch/garividi-lakshmi-2026-movie.html', 'http://jatrapala.com/movies.html', 'http://jatrapala.com/tv-series.html', 'http://jatrapala.com/movies',
          'http://jatrapala.com/rest-api/v130/config', 'http://jatrapala.com/rest-api/v130/home_content_for_android', 'http://jatrapala.com/rest-api/v130/movies?page=1'];
        let out = 'Samples ' + new Date().toISOString() + ' on ' + (process.env.DHAKA_NET || '?') + '\n';
        for (const u of pages) {
          try {
            const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
            const r = await fetch(u, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const txt = await r.text(); clearTimeout(t);
            out += '\n===== ' + u + ' -> ' + r.status + ' ' + (r.headers.get('content-type') || '') + ' (' + txt.length + ' chars)\n' + txt.slice(0, 6000) + '\n';
          } catch (err) { out += '\n===== ' + u + ' -> failed: ' + err.message + ' ' + ((err.cause && (err.cause.code || err.cause.message)) || '') + '\n'; }
        }
        // what the phone's DNS says for the name, and the same pages over https
        try { const a = await require('dns').promises.lookup('jatrapala.com', { all: true }); out += '\nDNS jatrapala.com -> ' + JSON.stringify(a) + '\n'; } catch (err) { out += '\nDNS jatrapala.com -> failed: ' + (err.code || err.message) + '\n'; }
        // Termux asks 8.8.8.8 by default; Android apps ask the router / ISP DNS, which may know local names
        try { out += 'resolv.conf: ' + fs.readFileSync((process.env.PREFIX || '') + '/etc/resolv.conf', 'utf8').replace(/\n/g, ' | ') + '\n'; } catch (e) {}
        let gw = [];
        try { gw = (require('child_process').execSync('ip route 2>/dev/null; getprop net.dns1 2>/dev/null; getprop net.dns2 2>/dev/null', { timeout: 5000 }).toString().match(/\b\d+\.\d+\.\d+\.\d+\b/g) || []); } catch (e) {}
        const tryDns = Array.from(new Set(gw.concat(['192.168.0.1', '192.168.1.1', '192.168.10.1', '10.0.0.1', '1.1.1.1'])));
        for (const d of tryDns) {
          try {
            const R = new (require('dns').promises.Resolver)({ timeout: 3000, tries: 1 }); R.setServers([d]);
            out += 'DNS via ' + d + ' -> ' + JSON.stringify(await R.resolve4('jatrapala.com')) + '\n';
          } catch (err) { out += 'DNS via ' + d + ' -> ' + (err.code || err.message) + '\n'; }
        }
        for (const u of ['https://jatrapala.com/', 'http://www.jatrapala.com/']) {
          try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } }); const txt = await r.text(); out += '\n===== ' + u + ' -> ' + r.status + ' (' + txt.length + ' chars)\n' + txt.slice(0, 3000) + '\n'; }
          catch (err) { out += '\n===== ' + u + ' -> failed: ' + err.message + ' ' + ((err.cause && (err.cause.code || err.cause.message)) || '') + '\n'; }
        }
        fs.mkdirSync(path.dirname(sf), { recursive: true });
        fs.writeFileSync(sf, out);
        console.log('Site samples saved (status/site-samples.txt).');
      }
    } catch (e) {}
    // which servers answer on this network (for the addon: it shows each viewer only the servers of their network)
    if (process.env.DHAKA_NET) {
      const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch (e) { return ''; } };
      const hosts = new Set(), done = state.doneSrc || new Set();
      (state.aliveNow || []).forEach((u) => hosts.add(hostOf(u)));
      index.forEach((e) => {
        if (!done.has(srcOf(e))) return;
        [e.url].concat((e.files || []).map((f) => f.url), (e.eps || []).map((x) => x.url)).forEach((u) => hosts.add(hostOf(u)));
      });
      hosts.delete('');
      const nf = path.join(repo, 'data', 'networks.json');
      let nets = {}; try { nets = JSON.parse(fs.readFileSync(nf, 'utf8')); } catch (e) {}
      // hosts are saved as short fingerprints (sha256), so the public file does not list the servers' addresses;
      // the addon makes the same fingerprint from a link's host and compares
      const hash = (h) => require('crypto').createHash('sha256').update(h).digest('hex').slice(0, 16);
      nets[process.env.DHAKA_NET] = { at: Date.now(), hashed: true, hosts: Array.from(hosts).filter((h) => !deniedHost('http://' + h + '/')).map(hash).sort() };
      const keep = Object.keys(nets).sort((a, b) => nets[b].at - nets[a].at).slice(0, 20);
      const out = {}; keep.forEach((k) => { out[k] = nets[k]; });
      fs.mkdirSync(path.join(repo, 'data'), { recursive: true });
      fs.writeFileSync(nf, JSON.stringify(out));
      console.log('Servers answering on this network: ' + hosts.size + ' (saved for the addon).');
    }
    const items = index.map((e) => { const o = Object.assign({}, e); delete o.det; return o; });
    const pack = { at: Date.now(), items, audio: audioMap, bdix: loadBdix(), fixes: loadFixes() };
    fs.mkdirSync(path.join(repo, 'data'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'data', 'crawl.json.gz'), zlib.gzipSync(JSON.stringify(pack), { level: 6 }));
    console.log('Packed ' + items.length + ' titles (' + Math.round(fs.statSync(path.join(repo, 'data', 'crawl.json.gz')).size / 1048576) + ' MB). Uploading...');
    if (process.argv[4] !== 'nopush') {
      let lastErr = '';
      const run = (c) => { try { execSync(c, { cwd: repo, stdio: ['ignore', 'inherit', 'pipe'] }); return true; }
        catch (err) { const t = String((err.stderr || '') + '').trim().split('\n').filter((x) => x && !/^hint:/.test(x)).slice(-2).join(' | '); if (t) { lastErr = c.replace(/-c http\S+ /, '').split(' ').slice(0, 2).join(' ') + ': ' + t.slice(0, 200); console.error(t); } return false; } };
      ['status/site-samples.txt', 'status/site-samples2.txt'].forEach((f) => { try { if (!fs.existsSync(path.join(repo, f))) { fs.mkdirSync(path.join(repo, 'status'), { recursive: true }); fs.writeFileSync(path.join(repo, f), ''); } } catch (e) {} });
      run('git add data/crawl.json.gz data/networks.json status/site-samples.txt status/site-samples2.txt');
      run('git commit -q -m "phone crawl"');
      // right after a network change the internet (DNS) can take a minute to work: try a few times
      // some networks cannot look up the name github.com (DNS): then GitHub's address is asked over HTTPS
      // from 1.1.1.1 / 8.8.8.8 (no DNS needed), or a known GitHub address is used; the connection stays secure
      const ghIps = () => {
        const ips = [];
        ['https://1.1.1.1/dns-query?name=github.com&type=A', 'https://8.8.8.8/resolve?name=github.com&type=A'].forEach((u) => {
          try { (execSync("curl -s -m 10 -H 'accept: application/dns-json' '" + u + "'").toString().match(/"data":"\d+\.\d+\.\d+\.\d+"/g) || []).forEach((x) => ips.push(x.slice(8, -1))); } catch (e) {}
        });
        return ips.concat(['140.82.112.3', '140.82.113.3', '140.82.114.3', '20.205.243.166']);
      };
      let ok = false, alt = [];
      for (let t = 0; t < 8 && !ok; t++) {
        if (t) { console.log('GitHub not reachable yet, trying again in 30 s...'); execSync('sleep 30'); }
        if (t >= 2) { if (!alt.length) alt = ghIps(); }
        const via = t >= 2 ? '-c http.curloptResolve=github.com:443:' + alt[(t - 2) % alt.length] + ' ' : '';
        run('git ' + via + 'pull -q --no-rebase --no-edit');
        ok = run('git ' + via + 'push -q');
        // GitHub's history was made short (weekly, old pages removed): the pull cannot join the two histories.
        // Start again from GitHub's copy and put this run's files on top.
        if (!ok && run('git ' + via + 'fetch -q origin main')) {
          let joined = true; try { execSync('git merge-base HEAD FETCH_HEAD', { cwd: repo, stdio: 'ignore' }); } catch (e) { joined = false; }
          // also when the pull could not merge (a conflict or local changes left the repo half-merged: 2026-12-25/27
          // uploads failed 8 times in a row): start from GitHub's copy and put this run's files on top
          if (!joined || t >= 1) { try { execSync('git merge --abort', { cwd: repo, stdio: 'ignore' }); } catch (e) {} }
          if (!joined || t >= 1) {
            const mine = ['data/crawl.json.gz', 'data/networks.json', 'status/site-samples.txt', 'status/site-samples2.txt'], keepB = {};
            mine.forEach((f) => { try { keepB[f] = fs.readFileSync(path.join(repo, f)); } catch (e) {} });
            console.log(joined ? 'Upload: the pull could not join GitHub\'s copy; starting again from it and adding this run.' : 'GitHub history was made short: starting again from GitHub and adding this run.');
            if (run('git reset -q --hard FETCH_HEAD')) {
              Object.keys(keepB).forEach((f) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), keepB[f]); });
              run('git add ' + Object.keys(keepB).join(' '));
              run('git commit -q -m "phone crawl"');
              ok = run('git ' + via + 'push -q');
            }
          }
        }
      }
      console.log(ok ? 'Uploaded. GitHub now makes the posters and pages (about 10-30 minutes).' : 'Upload failed. It tries again in 15 minutes.' + (lastErr ? ' Upload error: ' + lastErr : ''));
      process.exit(ok ? 0 : 3);
    }
    process.exit(0);
  })();
} else if (process.argv[2] === 'daily') {
  // node dhaka-addon.js daily repo  -> repo/data/delta/<time>-<net>.json (nothing is uploaded here: auto.sh sends it
  // with the run report, one upload)
  const repo = path.resolve(process.argv[3] || 'repo');
  const MIN = parseFloat(process.env.DAILY_MIN || '5');
  const t0 = Date.now(), END = t0 + MIN * 60000 - 20000;
  const home = path.dirname(CFG.indexFile);
  let plan = null; try { plan = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'daily-plan.json'), 'utf8')); } catch (e) {}
  if (!plan) { console.log('Daily: no plan from the cloud yet (data/daily-plan.json). Nothing read; tried again at the next check.'); process.exit(5); }
  const net = process.env.DHAKA_NET || '';
  const netKey = net ? require('crypto').createHash('md5').update(net).digest('hex').slice(0, 10) : 'none';
  const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch (e) { return ''; } };
  // hosts that answered on this network: the full crawl's list, plus what this job learned before
  const known = new Set(), dead = new Set();
  try { (JSON.parse(fs.readFileSync(path.join(home, 'dhaka-net-' + netKey + '.json'), 'utf8')).alive || []).forEach((u) => known.add(hostOf(u))); } catch (e) {}
  const hf = path.join(home, '.dhaka-daily-hosts-' + netKey + '.json');
  let hmem = {}; try { hmem = JSON.parse(fs.readFileSync(hf, 'utf8')); } catch (e) {}
  const turnF = path.join(home, '.dhaka-daily-turn.json');
  let turn = { f: 0, s: 0 }; try { turn = Object.assign(turn, JSON.parse(fs.readFileSync(turnF, 'utf8'))); } catch (e) {}
  const rot = (a, k) => a.length ? a.slice(k % a.length).concat(a.slice(0, k % a.length)) : a;
  const items = [], shows = [];
  let foldersRead = 0, showsRead = 0, hostsUp = 0, newEps = 0;
  const alive = async (u) => {
    const h = hostOf(u); if (!h || dead.has(h)) return false;
    if (known.has(h) || hmem[h] === 1) return true;
    if (hmem[h] === 0 && known.size) return false;        // did not answer here before
    const r = await peekUrl(u, 3500);
    const ok = !!(r && r.status && r.status < 500);
    hmem[h] = ok ? 1 : 0; if (ok) { known.add(h); hostsUp++; } else dead.add(h);
    return ok;
  };
  (async () => {
    try { await installLocalDns(); } catch (e) {}
    const folders = rot((plan.folders || []).filter((f) => !deniedHost(f.u)), turn.f);
    const showL = rot((plan.shows || []).filter((s) => !deniedHost(s.u)), turn.s);
    // folders first (new films and new shows), at most half the time unless the series are done
    let fi = 0, si = 0;
    const half = t0 + (END - t0) / 2;
    const folderWork = async () => {
      while (fi < folders.length && Date.now() < (si >= showL.length ? END : half)) {
        const f = folders[fi++];
        if (!(await alive(f.u))) continue;
        const have = new Set(f.h || []);
        const l = await list(f.u); foldersRead++;
        if (!l.dirs.length && !l.files.length) continue;
        const extra = { src: f.s, srcLabel: f.l, added: Date.now() };
        const put = (type, url, isFile, files) => {
          if (deniedHost(url)) return;
          const seg = lastSeg(url);
          const x = Object.assign({ id: enc(url), type, url, cat: f.c || 'Other', name: cleanName(seg), year: yearOf(seg), isFile: !!isFile }, extra);
          if (files && files.length) x.files = files.map((v) => Object.assign({ file: v.name, url: v.url }, sizeOf.get(v.url) ? { size: sizeOf.get(v.url) } : {}));
          items.push(x); return x;
        };
        for (const v of l.files) if (!have.has(h8(v.name)) && !EP_FILE.test(v.name)) put('movie', v.url, true);
        for (const d of l.dirs) {
          if (Date.now() > END) break;
          const nm = safeDecode(d.name).trim();
          if (have.has(h8(d.name)) || JUNK_DIR.test(nm) || CONTAINER_NAME.test(nm)) continue;
          const c = await list(d.url);
          if (c.dirs.some((x) => SEASON_DIR.test(x.name)) || c.files.filter((x) => EP_FILE.test(x.name)).length >= 2) {
            const x = put('series', d.url, false);
            if (x) { const eps = await showEpisodes({ id: x.id, url: d.url, name: x.name }); if (eps.length) { x.eps = eps.map((v) => ({ file: v.file, url: v.url, season: v.season, episode: v.episode, size: sizeOf.get(v.url) || undefined })); x.listedAt = Date.now(); } }
          } else if (c.files.length && c.files.length <= 8) put('movie', d.url, false, c.files);
        }
      }
    };
    const showWork = async () => {
      while (si < showL.length && Date.now() < END) {
        const s = showL[si++];
        if (!(await alive(s.u))) continue;
        const id = enc(s.u); showCache.delete(id);
        const eps = await showEpisodes({ id, url: s.u, name: lastSeg(s.u) }); showsRead++;
        if (eps.length > (s.n || 0)) newEps += eps.length - (s.n || 0);
        if (eps.length > (s.n || 0)) shows.push({ url: s.u, listedAt: Date.now(), eps: eps.map((v) => ({ file: v.file, url: v.url, season: v.season, episode: v.episode, size: sizeOf.get(v.url) || undefined, subs: (v.subs || []).length ? v.subs : undefined })) });
      }
    };
    const par = parseInt(process.env.PARALLEL || '3', 10);
    await Promise.all(Array.from({ length: par }, folderWork));
    await Promise.all(Array.from({ length: par }, showWork));
    if (fi < folders.length && Date.now() < END) await Promise.all(Array.from({ length: par }, folderWork));   // series done early
    turn.f += fi; turn.s += si;
    try { fs.writeFileSync(turnF, JSON.stringify(turn)); fs.writeFileSync(hf, JSON.stringify(hmem)); } catch (e) {}
    console.log('Daily job on ' + (net || '?') + ': ' + foldersRead + ' of ' + folders.length + ' folders and ' + showsRead + ' of ' + showL.length + ' running series read in ' + Math.round((Date.now() - t0) / 1000) + ' s.');
    console.log('New since last time: ' + items.length);
    console.log('Series with new episodes: ' + shows.length + ' (' + newEps + ' new episodes)');
    if (items.length || shows.length) {
      const dd = path.join(repo, 'data', 'delta'); fs.mkdirSync(dd, { recursive: true });
      const name = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13) + '-' + netKey + '.json';
      fs.writeFileSync(path.join(dd, name), JSON.stringify({ at: Date.now(), net, items, shows }));
      console.log('Saved data/delta/' + name + ' (' + Math.round(fs.statSync(path.join(dd, name)).size / 1024) + ' KB) for GitHub.');
    }
    // the addon's list of servers answering on this network: hosts seen answering now are added (never removed here)
    if (net && hostsUp) {
      const nf = path.join(repo, 'data', 'networks.json');
      let nets = {}; try { nets = JSON.parse(fs.readFileSync(nf, 'utf8')); } catch (e) {}
      const hash = (h) => require('crypto').createHash('sha256').update(h).digest('hex').slice(0, 16);
      const cur = nets[net] || { at: Date.now(), hashed: true, hosts: [] };
      const set = new Set(cur.hosts || []); Object.keys(hmem).filter((h) => hmem[h] === 1).forEach((h) => set.add(hash(h)));
      nets[net] = { at: Date.now(), hashed: true, hosts: Array.from(set).sort() };
      fs.writeFileSync(nf, JSON.stringify(nets));
    }
    process.exit(0);
  })();
} else if (process.argv[2] === 'cloud') {
  const zlib = require('zlib');
  const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[3] || 'data/crawl.json.gz')).toString());
  // the phone's daily files go into the pack first (and the pack is saved, so they are kept)
  const deltaDir = path.join(path.dirname(process.argv[3] || 'data/crawl.json.gz'), 'delta');
  const merged = mergeDeltas(pack, deltaDir);
  if (merged.length) {
    fs.writeFileSync(process.argv[3] || 'data/crawl.json.gz', zlib.gzipSync(JSON.stringify(pack), { level: 6 }));
    merged.forEach((f) => { try { fs.unlinkSync(path.join(deltaDir, f)); } catch (e) {} });
  }
  const out = process.argv[4] || 'docs';
  const dir = path.dirname(CFG.indexFile);
  fs.mkdirSync(dir, { recursive: true });
  // what the cloud learned last time (posters, details), kept in GitHub's cache
  const old = {};
  try { (JSON.parse(fs.readFileSync(CFG.indexFile, 'utf8')).items || []).forEach((e) => { old[e.id] = e; }); } catch (e) {}
  fs.writeFileSync(path.join(dir, 'dhaka-bdix.json'), JSON.stringify(pack.bdix || {}));
  fs.writeFileSync(path.join(dir, 'dhaka-fixes.json'), JSON.stringify(pack.fixes || {}));
  audioMap = pack.audio || {};
  index = foldEpisodeFiles((pack.items || []).filter((e) => !deniedHost(e.url))); byId = {};
  index.forEach((e) => {
    e.id = enc(e.url);
    const o = old[e.id];
    if (o && (!e.tid || !o.tid || e.tid === o.tid)) TMDB_FIELDS.forEach((k) => { if (o[k] !== undefined && (e[k] === undefined || k === 'det' || (k === 'tid' && !e.tid) || (k === 'poster' && !e.poster))) e[k] = o[k]; });
    byId[e.id] = e;
  });
  console.log('Titles from the phone: ' + index.length + ', known from last time: ' + Object.keys(old).length);
  // safety: a phone upload that lost most titles (broken run) must not replace the pages people use
  const oldN = Object.keys(old).length;
  if (oldN > 2000 && index.length < oldN * 0.6 && process.env.FORCE !== '1') {
    console.log('STOPPED: only ' + index.length + ' titles vs ' + oldN + ' last time. The old pages stay. (FORCE=1 to accept.)');
    process.exit(4);
  }
  (async () => {
    // series whose folder year is the upload year (not the show's first year) were skipped before: try once more
    index.forEach((e) => { if (!e.tid && !e.dup && (e.mv || 0) < 4) { e.posterTried = false; e.mv = 4; } });
    await postersPhase();
    // OMDb (free key: GitHub secret OMDB_KEY or addon/omdb-key.txt): titles TMDB could not find, up to 700 a run
    const okey = process.env.OMDB_KEY || (() => { try { return fs.readFileSync(path.join(__dirname, 'omdb-key.txt'), 'utf8').trim(); } catch (e) { return ''; } })();
    console.log(process.env.OMDB_KEY ? 'OMDb key: from the GitHub secret.' : okey ? 'OMDb key: from addon/omdb-key.txt.' : 'OMDb key: none (add the OMDB_KEY secret).');
    if (okey) {
      const month = 30 * 24 * 3600 * 1000;
      const dayFile = path.join(path.dirname(CFG.indexFile), 'omdb-day.json'), today = new Date().toISOString().slice(0, 10);
      let day = { day: today, used: 0 }; try { const d = JSON.parse(fs.readFileSync(dayFile, 'utf8')); if (d.day === today) day = d; } catch (e) {}
      const left = Math.max(0, 900 - day.used);
      const list = index.filter((e) => !e.poster && !e.omdbPoster && !e.dup && Date.now() - (e.omdbTried2 || 0) > month).slice(0, Math.min(Math.floor(left / 2), parseInt(process.env.OMDB_MAX || '450', 10)));
      let omdbErr = '';
      let got = 0, k = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (k < list.length) {
          const e = list[k++];
          e.omdbTried2 = Date.now();
          const name = searchName(e), y = parseInt(e.year, 10) || 0, ty = e.type === 'series' ? 'series' : 'movie';
          if (!normT(name)) continue;   // nothing left of the name after cleaning
          const ask = (withYear) => fetch('https://www.omdbapi.com/?apikey=' + okey + '&type=' + ty + '&t=' + encodeURIComponent(name) + (withYear && y ? '&y=' + y : '')).then((r) => r.json()).catch(() => null);
          let j = await ask(true); day.used++;
          if ((!j || j.Response !== 'True') && y) { j = await ask(false); day.used++; }
          if (j && j.Error && !/not found/i.test(j.Error)) { omdbErr = j.Error; delete e.omdbTried2; if (/limit|invalid/i.test(j.Error)) { k = list.length; if (/limit/i.test(j.Error)) day.used = 900; } continue; }
          if (!j || j.Response !== 'True' || normT(j.Title) !== normT(name)) continue;
          const jy = parseInt(j.Year, 10) || 0;
          if (ty === 'movie' && y && jy && Math.abs(jy - y) > 1) continue;
          // the IMDb id leads to the full TMDB page when TMDB has it under another name
          if (j.imdbID) {
            const f = await getJson('https://api.themoviedb.org/3/find/' + j.imdbID + '?external_source=imdb_id&api_key=' + CFG.tmdbKey);
            const r = f && ((ty === 'series' ? f.tv_results : f.movie_results) || [])[0];
            if (r && r.poster_path) {
              e.tid = r.id; e.poster = 'https://image.tmdb.org/t/p/w342' + r.poster_path;
              e.background = r.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + r.backdrop_path : '';
              e.description = r.overview || ''; e.matchedBy = 'omdb';
              await fetchDetails(e, ty === 'series' ? 'tv' : 'movie', r.id); got++; continue;
            }
          }
          if (j.Poster && j.Poster !== 'N/A') { e.omdbPoster = j.Poster; if (!e.description && j.Plot && j.Plot !== 'N/A') e.description = j.Plot; got++; }
        }
      }));
      try { fs.writeFileSync(dayFile, JSON.stringify(day)); } catch (e) {}
      console.log('OMDb: looked for ' + list.length + ' titles without a poster, found ' + got + '.' + (omdbErr ? ' OMDb said: ' + omdbErr : '') + ' (used today: ' + day.used + ' of 1000)');
    }
    index.forEach((e) => { if (!e.poster && e.omdbPoster) e.poster = e.omdbPoster; });
    // Wikidata (free, no key): the world's film index from national archives; gives the TMDB / IMDb id under
    // another spelling, or a free picture. Up to 500 titles a run, each tried once a month.
    if (process.env.EXTRA_POSTERS !== '0') {
      const month = 30 * 24 * 3600 * 1000, UA = { 'User-Agent': 'DhakaMovieAddon/1.0 (github.com/majed6222/isp-nuvio)' };
      const codes = {};
      const wj = async (u) => {
        for (let t = 0; t < 3; t++) {
          await new Promise((x) => setTimeout(x, 250));
          try {
            const r = await fetch(u, { headers: Object.assign({ 'Api-User-Agent': UA['User-Agent'] }, UA) });
            codes[r.status] = (codes[r.status] || 0) + 1;
            if (r.status === 429 || r.status >= 500) { await new Promise((x) => setTimeout(x, 3000 * (t + 1))); continue; }
            return r.ok ? await r.json() : null;
          } catch (e) { codes.err = (codes.err || 0) + 1; }
        }
        return null;
      };
      const FILM = new Set(['Q11424', 'Q24862', 'Q506240', 'Q202866', 'Q17517379', 'Q229390', 'Q1054574', 'Q130232', 'Q24869', 'Q336144', 'Q93204']);
      const SHOW = new Set(['Q5398426', 'Q1259759', 'Q526877', 'Q63952888', 'Q21191270', 'Q117467246', 'Q581714', 'Q15416']);
      const val = (c, p) => ((c[p] || [])[0] || {}).mainsnak && c[p][0].mainsnak.datavalue ? c[p][0].mainsnak.datavalue.value : null;
      const list = index.filter((e) => !e.poster && !e.dup && Date.now() - (e.wdTried3 || 0) > month).slice(0, parseInt(process.env.WIKIDATA_MAX || '500', 10));
      let got = 0, k = 0, answered = 0, named = 0; const wdStart = Date.now();
      await Promise.all(Array.from({ length: 1 }, async () => {
        while (k < list.length) {
          if (Date.now() - wdStart > 5 * 60000) { console.log('Wikidata: 5-minute limit reached, the rest next run.'); k = list.length; break; }
          if (k >= 15 && answered === 0) { console.log('Wikidata is not answering GitHub now: skipped this run.'); k = list.length; break; }
          const e = list[k++];
          e.wdTried3 = Date.now();
          const name = searchName(e), y = parseInt(e.year, 10) || 0, tv = e.type === 'series';
          // Bengali-script names are searched in Bengali labels, other names in English, then Bengali labels too
          const bnName = /[\u0980-\u09FF]/.test(name);
          const same = (a) => bnName ? String(a || '').replace(/\s+/g, ' ').trim() === name.replace(/\s+/g, ' ').trim() : normT(a) === normT(name);
          let ids = [];
          for (const lang of bnName ? ['bn'] : ['en', 'bn']) {
            const sr = await wj('https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&type=item&limit=7&language=' + lang + '&uselang=' + lang + '&search=' + encodeURIComponent(name));
            if (sr) answered++;
            ids = ((sr && sr.search) || []).filter((x) => same(x.label) || same(x.match && x.match.text) || (x.aliases || []).some(same)).map((x) => x.id);
            if (ids.length) break;
          }
          if (!ids.length) continue;
          named++;
          const ent = await wj('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=' + ids.join('|'));
          let hit = null;
          for (const id of ids) {
            const c = (((ent || {}).entities || {})[id] || {}).claims || {};
            const kinds = (c.P31 || []).map((x) => x.mainsnak && x.mainsnak.datavalue && x.mainsnak.datavalue.value.id);
            if (!kinds.some((q) => (tv ? SHOW : FILM).has(q))) continue;
            const d = val(c, 'P577') || val(c, 'P580');
            const wy = d ? parseInt(String(d.time).slice(1, 5), 10) : 0;
            if (y && wy && (tv ? wy > y + 1 : Math.abs(wy - y) > 1)) continue;
            hit = { tmdb: val(c, tv ? 'P4983' : 'P4947'), imdb: val(c, 'P345'), img: val(c, 'P18') }; break;
          }
          if (!hit) continue;
          let r = null;
          if (hit.tmdb) r = await getJson('https://api.themoviedb.org/3/' + (tv ? 'tv/' : 'movie/') + hit.tmdb + '?api_key=' + CFG.tmdbKey);
          else if (hit.imdb) { const f = await getJson('https://api.themoviedb.org/3/find/' + hit.imdb + '?external_source=imdb_id&api_key=' + CFG.tmdbKey); r = f && ((tv ? f.tv_results : f.movie_results) || [])[0]; }
          if (r && r.poster_path) {
            e.tid = r.id; e.poster = 'https://image.tmdb.org/t/p/w342' + r.poster_path;
            e.background = r.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + r.backdrop_path : '';
            e.description = r.overview || ''; e.matchedBy = 'wikidata';
            await fetchDetails(e, tv ? 'tv' : 'movie', r.id); got++; continue;
          }
          if (hit.img) { e.wdPoster = 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(hit.img) + '?width=342'; got++; }
        }
      }));
      console.log('Wikidata: looked for ' + list.length + ' titles without a poster, found ' + got + ' (Wikidata answered ' + answered + ' searches, same name found for ' + named + '; answers: ' + JSON.stringify(codes) + ').');
      index.forEach((e) => { if (!e.poster && e.wdPoster) e.poster = e.wdPoster; });
    }
    // Big free sources with no key, for titles still without a poster (each title tried once a month):
    // TVmaze (TV shows), AniList (anime), Wikipedia (the poster in the film's own article)
    if (process.env.EXTRA_POSTERS !== '0') {
      const month = 30 * 24 * 3600 * 1000, UA = { 'User-Agent': 'DhakaMovieAddon/1.0 (github.com/majed6222/isp-nuvio)' };
      const bcodes = {};
      const ask = async (u, opt) => {
        for (let t = 0; t < 3; t++) {
          await new Promise((x) => setTimeout(x, (opt && opt.pause) || 350));
          try {
            const o2 = Object.assign({ headers: UA }, opt || {}); delete o2.pause;
            const r = await fetch(u, o2);
            const host = new URL(u).host.split('.').slice(-2, -1)[0];
            bcodes[host + r.status] = (bcodes[host + r.status] || 0) + 1;
            if (r.status === 429) { await new Promise((x) => setTimeout(x, 5000 * (t + 1))); continue; }
            return r.ok ? await r.json() : null;
          } catch (e) {}
        }
        return null;
      };
      const viaImdb = async (e, imdb, tv) => {
        if (!imdb) return false;
        const f = await getJson('https://api.themoviedb.org/3/find/' + imdb + '?external_source=imdb_id&api_key=' + CFG.tmdbKey);
        const r = f && ((tv ? f.tv_results : f.movie_results) || [])[0];
        if (!r || !r.poster_path) return false;
        e.tid = r.id; e.poster = 'https://image.tmdb.org/t/p/w342' + r.poster_path;
        e.background = r.backdrop_path ? 'https://image.tmdb.org/t/p/w780' + r.backdrop_path : '';
        e.description = r.overview || ''; e.matchedBy = 'imdb';
        await fetchDetails(e, tv ? 'tv' : 'movie', r.id); return true;
      };
      const todo = (f) => index.filter((e) => !e.poster && !e.dup && f(e) && Date.now() - (e.bigTried2 || 0) > month);
      const anime = (e) => /anim/i.test(e.cat || '') || /anime/i.test(e.url || '');
      let tvm = 0, ani = 0, wik = 0, wikName = 0; const wikSample = []; const bigStart = Date.now(), bigLeft = () => Date.now() - bigStart < 10 * 60000;
      // TVmaze: TV shows
      for (const e of todo((x) => x.type === 'series' && Date.now() - (x.tvmTried || 0) > month).slice(0, 400)) {
        if (!bigLeft()) break;
        e.tvmTried = Date.now();
        const name = searchName(e), y = parseInt(e.year, 10) || 0;
        const j = await ask('https://api.tvmaze.com/singlesearch/shows?q=' + encodeURIComponent(name));
        if (!j || normT(j.name) !== normT(name)) continue;
        const py = parseInt(String(j.premiered || ''), 10) || 0;
        if (y && py && py > y + 1) continue;
        if (await viaImdb(e, j.externals && j.externals.imdb, true)) { tvm++; continue; }
        if (j.image && (j.image.original || j.image.medium)) { e.bigPoster = j.image.medium || j.image.original; if (!e.description && j.summary) e.description = String(j.summary).replace(/<[^>]+>/g, ''); tvm++; }
      }
      // AniList: anime
      for (const e of todo((x) => anime(x) && Date.now() - (x.aniTried || 0) > month).slice(0, 300)) {
        if (!bigLeft()) break;
        e.aniTried = Date.now();
        const name = searchName(e), y = parseInt(e.year, 10) || 0;
        const j = await ask('https://graphql.anilist.co', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, UA),
          body: JSON.stringify({ query: 'query($s:String){Page(perPage:5){media(search:$s,type:ANIME){title{romaji english native} synonyms startDate{year} coverImage{large} description(asHtml:false) format}}}', variables: { s: name } }) });
        const list = (((j || {}).data || {}).Page || {}).media || [];
        const m = list.find((x) => [x.title.romaji, x.title.english].concat(x.synonyms || []).some((t) => normT(t) === normT(name)) && (!y || !x.startDate.year || Math.abs(x.startDate.year - y) <= 1));
        if (m && m.coverImage && m.coverImage.large) { e.bigPoster = m.coverImage.large; if (!e.description && m.description) e.description = String(m.description).replace(/<[^>]+>/g, ''); ani++; }
      }
      // Jikan (unofficial MyAnimeList, no key, ~3 requests/s): anime AniList did not find
      let jik = 0;
      for (const e of todo((x) => anime(x) && !x.bigPoster && Date.now() - (x.jikTried || 0) > month).slice(0, 150)) {
        if (!bigLeft()) break;
        const name = searchName(e), y = parseInt(e.year, 10) || 0;
        const j = await ask('https://api.jikan.moe/v4/anime?limit=5&q=' + encodeURIComponent(name), { pause: 1100 });   // Jikan: 60/min, 3/s
        if (!j) continue;                  // no answer / 429: asked again next run
        e.jikTried = Date.now();
        const list = (j && Array.isArray(j.data)) ? j.data : [];
        const m = list.find((x) => [x.title, x.title_english].concat((x.titles || []).map((t) => t.title), x.title_synonyms || []).some((t) => t && normT(t) === normT(name))
          && (!y || !x.year || Math.abs(x.year - y) <= 1));
        const pic = m && m.images && ((m.images.jpg && (m.images.jpg.large_image_url || m.images.jpg.image_url)) || (m.images.webp && m.images.webp.large_image_url));
        if (pic) { e.bigPoster = pic; if (!e.description && m.synopsis) e.description = String(m.synopsis); jik++; }
      }
      // Wikipedia: the poster shown at the top of the film's / show's own article
      for (const e of todo(() => true).filter((x) => !x.bigPoster).slice(0, 600)) {
        if (!bigLeft()) break;
        e.bigTried2 = Date.now();
        const name = searchName(e), y = parseInt(e.year, 10) || 0, tv = e.type === 'series';
        const q = name + (y ? ' ' + y : '') + (tv ? ' series' : ' film');
        const j = await ask('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrlimit=5&gsrsearch=' + encodeURIComponent(q) + '&prop=pageprops|description&ppprop=page_image|page_image_free', { pause: 900 });
        const pages = (((j || {}).query || {}).pages || []).sort((a, b) => a.index - b.index);
        if (pages.some((pg) => normT(String(pg.title).replace(/\s*\(.*\)\s*$/, '')) === normT(name))) wikName++;
        if (wikSample.length < 3 && pages.length) wikSample.push(name + ' -> ' + pages.slice(0, 2).map((pg) => pg.title + ' [' + (pg.description || '') + ']' + (pg.pageprops && (pg.pageprops.page_image || pg.pageprops.page_image_free) ? ' +pic' : '')).join(' ; '));
        const hit = pages.find((pg) => {
          const t = normT(String(pg.title).replace(/\s*\(.*\)\s*$/, ''));
          const d = String(pg.description || '').toLowerCase();
          const img = pg.pageprops && (pg.pageprops.page_image || pg.pageprops.page_image_free);
          if (!img) return false;
          if (!(tv ? /series|show|serial|drama|anime/.test(d) : /film|movie/.test(d))) return false;
          const dy = parseInt((d.match(/\b(19|20)\d\d\b/) || [])[0], 10) || 0;
          // a small spelling slip in the server's name ("Hotel Rawanda") is fine when the year matches too
          if (t !== normT(name) && !(y && dy && Math.abs(dy - y) <= 1 && normT(name).length >= 8 && 1 - lev(t, normT(name)) / Math.max(t.length, normT(name).length) >= 0.85)) return false;
          return !y || !dy || Math.abs(dy - y) <= (tv ? 30 : 1) && (!tv || dy <= y + 1);
        });
        if (hit) {
          // posters are kept on Wikipedia itself (not free pictures), so the picture address is asked separately
          const file = hit.pageprops.page_image || hit.pageprops.page_image_free;
          const ij = await ask('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url&iiurlwidth=342&titles=' + encodeURIComponent('File:' + file), { pause: 900 });
          const ii = ((((ij || {}).query || {}).pages || [])[0] || {}).imageinfo;
          const u = ii && ii[0] && (ii[0].thumburl || ii[0].url);
          if (u) { e.bigPoster = u; wik++; }
        }
      }
      index.forEach((e) => { if (!e.poster && e.bigPoster) e.poster = e.bigPoster; });
      console.log('More posters: TVmaze ' + tvm + ', AniList ' + ani + ', Jikan ' + jik + ', Wikipedia ' + wik + ' (Wikipedia same name ' + wikName + '; answers ' + JSON.stringify(bcodes) + ').');
      wikSample.forEach((x) => console.log('  Wikipedia search sample (candidates only; kept only when the page title is the same name and the page is a film/series): ' + x));
    }
    // KMDb (Korean Film Archive, key: secret KMDB_KEY or addon/kmdb-key.txt): Korean titles still without a poster
    const kkey = process.env.KMDB_KEY || (() => { try { return fs.readFileSync(path.join(__dirname, 'kmdb-key.txt'), 'utf8').trim(); } catch (e) { return ''; } })();
    if (kkey) {
      const month = 30 * 24 * 3600 * 1000;
      const list = index.filter((e) => !e.poster && !e.dup && /korea/i.test((e.cat || '') + ' ' + (e.url || '')) && Date.now() - (e.kmTried || 0) > month).slice(0, 300);
      let got = 0;
      for (const e of list) {
        e.kmTried = Date.now();
        const name = searchName(e), y = parseInt(e.year, 10) || 0;
        const j = await getJson('https://api.koreafilm.or.kr/openapi-data2/wisenut/search_api/search_json2.jsp?collection=kmdb_new2&detail=Y&listCount=5&ServiceKey=' + kkey + '&title=' + encodeURIComponent(name));
        const res = (((j && j.Data) || [])[0] || {}).Result || [];
        const clean = (t) => normT(String(t || '').replace(/!HS|!HE/g, ''));
        const r = res.find((x) => (clean(x.titleEng).indexOf(normT(name)) === 0 || clean(x.title) === normT(name)) && (!y || !x.prodYear || Math.abs(parseInt(x.prodYear, 10) - y) <= 1) && x.posters);
        if (r) { e.kmPoster = String(r.posters).split('|')[0].replace(/^http:/, 'https:'); got++; }
      }
      console.log('KMDb: looked for ' + list.length + ' Korean titles without a poster, found ' + got + '.');
      index.forEach((e) => { if (!e.poster && e.kmPoster) e.poster = e.kmPoster; });
    }
    // no poster on TMDB / IMDb (small OTT shows): the picture kept in the title's own folder on the server
    let fp = 0;
    index.forEach((e) => { if (!e.poster && e.folderPoster) { e.poster = e.folderPoster; fp++; } });
    if (fp) console.log('Posters from the server folders: ' + fp);
    const todo = index.filter((e) => e.tid && !e.dup && (!e.det || e.det.v !== 3));
    console.log('Details to fetch: ' + todo.length);
    let i = 0, n = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (i < todo.length) { const e = todo[i++]; await fetchDetails(e, e.type === 'series' ? 'tv' : 'movie', e.tid); if (++n % 1000 === 0) { console.log('  details ' + n + ' / ' + todo.length); save(); } }
    }));
    linkMirrors(); save();
    await exportSite(out);
    save();
    try { writeDailyPlan(path.join(path.dirname(process.argv[3] || 'data/crawl.json.gz'), 'daily-plan.json')); } catch (e) { console.log('Daily plan not written: ' + e.message); }
    process.exit(0);
  })();
} else if (process.argv[2] === 'why') {
  loadIndex();
  const key = String(process.argv[3] || '').toLowerCase();
  (async () => {
    const hits = index.filter((e) => String(e.name || '').toLowerCase().indexOf(key) >= 0).slice(0, 3);
    if (!hits.length) { console.log('No title in the list contains: ' + key); process.exit(0); }
    for (const e of hits) {
      console.log('--------');
      console.log('Folder name : ' + lastSeg(e.url));
      console.log('Name / year : ' + e.name + ' / ' + e.year + '   type: ' + e.type + '   cat: ' + e.cat);
      console.log('Search text : ' + searchName(e));
      console.log('Has poster  : ' + (e.poster ? 'yes' : 'NO') + '   TMDB id: ' + (e.tid || 'none'));
      const kind = e.type === 'series' ? 'tv' : 'movie';
      for (const withYear of [true, false]) {
        const yr = withYear && e.year ? '&' + (kind === 'tv' ? 'first_air_date_year=' : 'year=') + e.year : '';
        const j = await getJson('https://api.themoviedb.org/3/search/' + kind + '?api_key=' + CFG.tmdbKey + '&query=' + encodeURIComponent(searchName(e)) + yr);
        console.log('TMDB answer ' + (withYear ? 'with year' : 'without year') + ': ' + (j && j.results ? j.results.length + ' results' : 'NO ANSWER (' + NET.last + ')'));
        ((j && j.results) || []).slice(0, 4).forEach((r) => console.log('   ' + (r.title || r.name) + ' | ' + (r.release_date || r.first_air_date || '?') + ' | id ' + r.id + ' | poster ' + (r.poster_path ? 'yes' : 'no')));
      }
    }
    process.exit(0);
  })();
} else if (process.argv[2] === 'fix') {
  loadIndex();
  const key = process.argv[3], id = parseInt(process.argv[4], 10), kd = process.argv[5] === 'tv' ? 'tv' : (process.argv[5] === 'movie' ? 'movie' : '');
  if (!key || !id) { console.log('Use: node dhaka-addon.js fix "exact title name" TMDB-number [tv]   (add * after the name to match every title that starts with it)'); process.exit(0); }
  const f = loadFixes(); f[key] = { tmdb: id }; if (kd) f[key].kind = kd;
  fs.writeFileSync(path.join(path.dirname(CFG.indexFile), 'dhaka-fixes.json'), JSON.stringify(f, null, 1));
  (async () => {
    const hits = index.filter((e) => fixFor(e));
    for (const e of hits) { await tmdbPoster(e); console.log((e.poster ? 'OK   ' : 'FAIL ') + e.name); }
    linkMirrors(); save(); process.exit(0);
  })();
} else if (process.argv[2] === 'posters') {
  loadIndex();
  (async () => {
    const todo = process.argv[3] === 'missing' ? index.filter((e) => !e.poster && !e.dup) : index.filter((e) => !e.dup);
    console.log('Checking posters for ' + todo.length + ' titles...');
    let i = 0, done = 0, found = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (i < todo.length) {
        const e = todo[i++];
        if (srcOf(e) === 'dm') e.name = cleanName(lastSeg(e.url));
        await tmdbPoster(e);
        if (e.poster) found++;
        done++;
        if (done % 500 === 0) { console.log(done + ' / ' + todo.length + ' (' + found + ' posters found; web requests ok ' + NET.ok + ', failed ' + NET.fail + (NET.last ? ', last problem: ' + NET.last : '') + ')'); save(); }
        if (done === 30 && NET.ok === 0) { console.log('STOP: the movie database did not answer even once. Last problem: ' + NET.last); save(); process.exit(1); }
      }
    }));
    linkMirrors();
    save();
    console.log('Finished. Posters found: ' + found + ' of ' + todo.length);
    process.exit(0);
  })();
} else if (process.argv[2] === 'stats') {
  // how many titles still have no poster / no details, and which ones
  loadIndex();
  const noPoster = index.filter((e) => !e.poster && shown(e));
  const noDet = index.filter((e) => e.poster && shown(e) && (!e.det || e.det.v !== 3));
  console.log('Titles: ' + index.length + '  (Dhaka Movie: ' + index.filter((e) => srcOf(e) === 'dm').length + ', Taltola FTP: ' + index.filter((e) => srcOf(e) === 'fs10').length + ', other BDIX servers: ' + index.filter((e) => /^bx/.test(srcOf(e))).length + ', shown on another title\'s page: ' + index.filter((e) => e.dup).length + ')');
  console.log('Without a poster: ' + noPoster.length);
  console.log('With a poster but without full details: ' + noDet.length);
  try { fs.writeFileSync(path.join(path.dirname(CFG.indexFile), 'dhaka-unmatched.txt'), noPoster.map((e) => e.cat + ' | ' + e.year + ' | ' + e.name).join('\n')); console.log('Full list saved in dhaka-unmatched.txt'); } catch (err) {}
  console.log('First 25 without a poster:');
  noPoster.slice(0, 25).forEach((e) => console.log('  ' + e.cat + ' | ' + e.year + ' | ' + e.name));
  process.exit(0);
} else if (process.argv[2] === 'omdb') {
  // Rotten Tomatoes, Metacritic, awards and age rating from OMDb. Needs a free key from omdbapi.com (about 1000 titles a day).
  const key = process.env.OMDB_KEY;
  if (!key) { console.log('Put your key first, like this:  OMDB_KEY=yourkey node dhaka-addon.js omdb'); process.exit(1); }
  loadIndex();
  const limit = parseInt(process.env.LIMIT || '900', 10);
  const todo = index.filter((e) => e.det && e.det.imdb && !e.det.omdb)
    .sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0)).slice(0, limit);
  (async () => {
    console.log('Titles to look up today: ' + todo.length);
    let i = 0, done = 0, stop = false;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < todo.length && !stop) {
        const e = todo[i++];
        const j = await getJson('https://www.omdbapi.com/?apikey=' + key + '&i=' + e.det.imdb);
        if (!j) continue;
        if (j.Response === 'False') {
          if (/limit|invalid api key/i.test(j.Error || '')) { stop = true; console.log('OMDb says: ' + j.Error); break; }
          e.det.omdb = {}; continue;
        }
        const rt = (j.Ratings || []).find((r) => r.Source === 'Rotten Tomatoes');
        e.det.omdb = {
          rt: rt ? rt.Value : '',
          mc: j.Metascore && j.Metascore !== 'N/A' ? j.Metascore : '',
          awards: j.Awards && j.Awards !== 'N/A' ? j.Awards : '',
          rated: j.Rated && !/N\/A|Not Rated|Unrated/i.test(j.Rated) ? j.Rated : ''
        };
        done++;
        if (done % 100 === 0) { save(); console.log(done + ' done'); }
      }
    }));
    save();
    console.log('Saved ' + done + ' titles.' + (stop ? ' The daily limit was reached. Run it again tomorrow to continue.' : '') + ' Now run the export.');
    process.exit(0);
  })();
} else if (process.argv[2] === 'probe') {
  // reads the real audio tracks of the videos (needs ffprobe: pkg install ffmpeg). MIN_YEAR / MAX_YEAR choose the titles.
  loadIndex();
  const minY = parseInt(process.env.MIN_YEAR || '0', 10), maxY = parseInt(process.env.MAX_YEAR || '0', 10);
  const titles = index.filter((e) => { const y = parseInt(e.year, 10) || 0; return y >= minY && (!maxY || y <= maxY); });
  (async () => {
    if (!(await haveFfprobe())) { console.log('ffprobe was not found. Run:  pkg install ffmpeg   and then try again.'); process.exit(1); }
    console.log('Titles in range: ' + titles.length + ' of ' + index.length);
    await probeTitles(titles);
    console.log('Finished. Now run the relabel command.');
    process.exit(0);
  })();
} else if (process.argv[2] === 'details') {
  // fills in cast photos, trailers, franchise, seasons and original language for titles that already have a TMDB match
  loadIndex();
  (async () => {
    const todo = index.filter((e) => e.tid && (process.env.FORCE || !e.det || e.det.v !== 3));
    console.log('Titles to fill in: ' + todo.length + ' of ' + index.length);
    let i = 0, done = 0; const t0 = Date.now();
    await Promise.all(Array.from({ length: 10 }, async () => {
      while (i < todo.length) {
        const e = todo[i++];
        await fetchDetails(e, e.type === 'series' ? 'tv' : 'movie', e.tid);
        done++;
        if (done % 250 === 0) {
          save();
          const el = (Date.now() - t0) / 1000;
          console.log(done + ' / ' + todo.length + ' done, about ' + Math.round((todo.length - done) * el / done / 60) + ' minutes left');
        }
      }
    }));
    save();
    console.log('Finished. Now run the export.');
    process.exit(0);
  })();
} else if (process.argv[2] === 'relabel') {
  // rewrites the audio / quality text of every stream file, using only the files already exported (no server needed)
  const out = process.argv[3] || 'site';
  loadIndex();
  let n = 0, changed = 0;
  for (const kind of ['movie', 'series']) {
    const dir = path.join(out, 'stream', kind);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const parts = f.replace(/\.json$/, '').split('.');
      const e = byId[parts[0] + '.' + parts[1]];
      try {
        const fp = path.join(dir, f);
        const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
        let c = false;
        (j.streams || []).forEach((st) => {
          const file = String(st.title || '').split('\n')[0];
          const size = (String(st.name || '').match(/\d+(?:\.\d+)? (?:GB|MB)/) || [''])[0];
          const lab = labelStream(file, size, e, st.url);
          if (lab.name !== st.name || lab.title !== st.title) { st.name = lab.name; st.title = lab.title; c = true; }
        });
        if (c) { fs.writeFileSync(fp, JSON.stringify(j)); changed++; }
      } catch (err) {}
      n++;
      if (n % 5000 === 0) console.log(n + ' stream files checked');
    }
  }
  console.log('Finished. ' + n + ' stream files checked, ' + changed + ' changed.');
  process.exit(0);
} else if (process.argv[2] === 'update') {
  // one command, two steps: 1) new servers and links -> GitHub at once (you can watch within minutes),
  // 2) posters and details for the new titles -> GitHub again
  const out = process.argv[3] || 'site';
  loadIndex();
  const { execSync } = require('child_process');
  const upload = (msg) => {
    if (process.argv[4] === 'nopush') return;
    const run = (c, cwd) => { try { console.log('> ' + c); execSync(c, { cwd, stdio: 'inherit' }); return true; } catch (err) { return false; } };
    let top;
    try { top = execSync('git rev-parse --show-toplevel', { cwd: path.resolve(out) }).toString().trim(); } catch (err) { console.log('The folder ' + out + ' is not inside a git repository, so nothing was uploaded.'); return; }
    run('git add -A', top);
    run('git commit -q -m "' + msg + '"', top);
    run('git pull --no-rebase --no-edit', top);
    console.log(run('git push', top) ? 'Uploaded (' + msg + '). Wait about a minute, then open Nuvio.' : 'Upload failed. Run: cd ' + top + ' and then git push');
  };
  (async () => {
    console.log('Looking for new titles on the server...');
    await buildIndex(true, true);
    console.log('Titles in list: ' + index.length + '. New since last time: ' + (state.newCount || 0));
    if (state.error) console.log('Note: ' + state.error);
    console.log('Step 1 of 2: links');
    await exportSite(out);
    upload('update links');
    const waiting = index.filter((e) => !e.posterTried && !e.dup).length;
    console.log('Step 2 of 2: posters and details (' + waiting + ' new titles)');
    await postersPhase();
    linkMirrors(); save();
    if (state.newCount && await haveFfprobe()) {
      console.log('Checking the audio tracks of the new titles...');
      await probeTitles(index.filter((e) => e.added && Date.now() - e.added < 6 * 3600 * 1000));
    }
    await exportSite(out);
    upload('update posters');
    process.exit(0);
  })();
} else if (process.argv[2] === 'export') {
  const out = process.argv[3] || 'site';
  const at = loadIndex();
  (async () => {
    if (process.argv[4] === 'streams' || process.argv[4] === 'subs') process.env.SUBS = '1';
    if (!index.length || process.argv[4] === 'refresh') {
      console.log('Reading the server to build the list first...');
      await buildIndex();
    }
    console.log('Titles in list: ' + index.length);
    await exportSite(out);
    process.exit(0);
  })();
} else if (process.argv[2] === 'samples') {
  (async () => { try { await installLocalDns(); } catch (e) { console.log('Local DNS fallback skipped: ' + e.message); }
    await ownerSamples(path.resolve(process.argv[3] || 'repo')); process.exit(0); })();
} else {
  server.listen(CFG.port, '0.0.0.0', () => {
    console.log('Dhaka Movie addon on port ' + CFG.port);
    console.log('Nuvio address: http://127.0.0.1:' + CFG.port + '/manifest.json');
    const at = loadIndex();
    console.log('Saved list: ' + index.length + ' titles');
    if (!at || Date.now() - at > CFG.refreshHours * 3600 * 1000) {
      console.log('Reading the server to build the list. This can take a while the first time...');
      buildIndex().then(() => console.log('List ready: ' + index.length + ' titles'));
    }
  });
}

module.exports = { buildIndex, CFG };
