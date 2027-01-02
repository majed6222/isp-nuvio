var CONFIG = {
  servers: [
    { name: 'Server1', base: 'http://server1.dhakamovie.com/', searchUrl: '',
      paths: { movie: ['Movies/'], tv: ['Tv_Shows/'] } }
  ],
  tmdbApiKey: '18c5a939865f2d093d1bcda9b234b58b',     // paste your TMDB key between the two quote marks
  authHeader: '',     // leave empty
  // Optional file in your GitHub repo for titles that cannot be found automatically.
  overridesUrl: 'https://raw.githubusercontent.com/majed6222/isp-nuvio/refs/heads/main/overrides.json',
  maxRequests: 200,   // page fetches per server, per title
  parallel: 6,        // pages fetched at the same time
  maxDepth: 6,        // how many folders deep to look
  timeoutMs: 8000,
  // Links of every server (Dhaka Movie, Taltola FTP and auto-found BDIX servers), made by dhaka-addon.js.
  // Only servers that answer on the network you are on right now are shown.
  linksBase: 'https://majed6222.github.io/isp-nuvio/links/',
  // the same files through the Vercel addon, for networks where github.io or TMDB do not open
  mirrorBase: 'https://isp-nuvio-vercel.vercel.app/dm/',
  explain: true,
  liveSites: true,    // search CircleFTP, DFLIX, DhakaFlix, ICC FTP, FTPBD, RoarZone live from the device      // when no link can be shown, one line that says why
  reachMs: 5000,          // how long to wait for a server to answer
  reachCacheMs: 180000,   // remember the answer for 3 minutes
  debug: false        // when nothing is found, show "ISP DEBUG" sources that say why
};

var VIDEO_RE = /\.(mkv|mp4|avi|webm|m3u8|ts|mov)(\?.*)?$/i;
var DBG = { tmdb: '', pages: 0, ok: 0, lastErr: '', seen: [], ov: false };

// Folder-name words that match the title's original language, so the likely folders are searched first.
var LANG_HINT = {
  en: 'english|hollywood', hi: 'hindi|bollywood', bn: 'bangla|bengali|dhallywood',
  ko: 'korean', tr: 'turkish', ja: 'anim|japan', zh: 'chinese', es: 'spanish', fr: 'french',
  de: 'german', ru: 'russian', th: 'thai', ta: 'south|tamil', te: 'south|telugu',
  ml: 'south|malayalam', kn: 'south|kannada'
};

function isArr(x) { return Object.prototype.toString.call(x) === '[object Array]'; }

function debugStream(msg) {
  return String(msg).split(' | ').map(function (part, i) {
    return { name: 'ISP DEBUG ' + (i + 1) + ': ' + part, title: part, url: 'http://127.0.0.1/debug' + (i + 1), quality: 'Unknown', provider: 'isp-local' };
  });
}

function norm(s) {
  s = String(s || '');
  if (s.normalize) { try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {} }
  s = s.toLowerCase().replace(/['\u2019`]/g, '').replace(/&amp;|&/g, ' ').replace(/[^a-z0-9]+/g, ' ');
  // "and" is dropped everywhere, because folders often leave out "&" (Law & Order -> Law-Order)
  return s.split(' ').filter(function (w) { return w && w !== 'and'; }).join(' ');
}

function http(url) {
  var headers = { 'User-Agent': 'Mozilla/5.0' };
  if (CONFIG.authHeader) headers['Authorization'] = CONFIG.authHeader;
  DBG.pages++;
  var req = fetch(url, { headers: headers })
    .then(function (r) {
      if (!r.ok) { DBG.lastErr = 'HTTP ' + r.status; return null; }
      DBG.ok++;
      return r.text();
    })
    .catch(function (e) { DBG.lastErr = String(e && e.message ? e.message : e); return null; });
  // Nuvio's JS engine may not have setTimeout, so the timeout is only used when it exists
  if (typeof setTimeout !== 'function') return req;
  var timeout = new Promise(function (resolve) {
    setTimeout(function () { resolve(null); }, CONFIG.timeoutMs);
  });
  return Promise.race([req, timeout]);
}

function loadOverrides() {
  if (!CONFIG.overridesUrl) return Promise.resolve({});
  var req = fetch(CONFIG.overridesUrl)
    .then(function (r) { return r.ok ? r.json() : {}; })
    .catch(function () { return {}; })
    .then(function (j) { return (j && typeof j === 'object') ? j : {}; });
  if (typeof setTimeout !== 'function') return req;
  var timeout = new Promise(function (resolve) {
    setTimeout(function () { resolve({}); }, 4000);
  });
  return Promise.race([req, timeout]);
}

function tmdbInfo(rawId, mediaType) {
  var key = (typeof TMDB_API_KEY !== 'undefined' && TMDB_API_KEY) || CONFIG.tmdbApiKey;
  if (!key) return Promise.reject(new Error('Set tmdbApiKey in CONFIG'));
  var kind = mediaType === 'tv' ? 'tv' : 'movie';
  var raw = String(rawId);
  function get(url) {
    return fetch(url).then(function (r) { return r.json(); }).catch(function () { return null; });
  }
  function ok(j) { return j && (j.title || j.name); }
  // Nuvio sometimes gives an IMDb id ("tt1234567") instead of a TMDB number: translate it first
  function resolveId() {
    var im = raw.match(/tt\d+/i);
    if (!im) return Promise.resolve((raw.match(/\d+/) || [''])[0]);
    return get('https://api.themoviedb.org/3/find/' + im[0] + '?api_key=' + key + '&external_source=imdb_id').then(function (j) {
      j = j || {};
      var list = kind === 'tv'
        ? (j.tv_results || []).concat(j.tv_episode_results || [], j.tv_season_results || [])
        : (j.movie_results || []);
      var h = list[0];
      if (!h) return '';
      return String(h.show_id || h.id);
    });
  }
  return resolveId().then(function (id) {
    if (!id) throw new Error('TMDB: id not found for ' + raw);
    var base = 'https://api.themoviedb.org/3/' + kind + '/' + id + '?api_key=' + key;
    // first with the other-titles list; if that gives nothing, once more in the plain form
    return get(base + '&append_to_response=alternative_titles').then(function (j) { return ok(j) ? j : get(base); });
  })
    .then(function (j) {
      if (!j || (!j.title && !j.name)) throw new Error('TMDB: ' + (j && j.status_message ? j.status_message : 'no data'));
      var titles = [];
      [j.title, j.name, j.original_title, j.original_name].forEach(function (t) {
        if (t && titles.indexOf(t) < 0) titles.push(t);
      });
      var alts = [];
      // other names TMDB knows for the same title (e.g. "Three Bags Full: A Sheep Detective Movie")
      var at = j.alternative_titles && (j.alternative_titles.titles || j.alternative_titles.results);
      if (isArr(at)) at.forEach(function (x) {
        var t = x && (x.title || x.name);
        if (t && t.length >= 4 && alts.length < 12 && titles.indexOf(t) < 0 && alts.indexOf(t) < 0) alts.push(t);
      });
      titles.concat(alts.slice()).forEach(function (t) {
        var h = String(t).split(/\s*[:\u2013\u2014]\s*|\s+-\s+/)[0];
        if (h && h !== t && h.length >= 4 && titles.indexOf(h) < 0 && alts.indexOf(h) < 0) alts.push(h);
      });
      var year = String(j.release_date || j.first_air_date || '').slice(0, 4);
      var hint = LANG_HINT[j.original_language] || '';
      var anim = (j.genres || []).some(function (g) { return g && g.id === 16; });
      if (anim) hint = hint ? hint + '|anim' : 'anim';
      DBG.tmdb = titles[0] + ' ' + year;
      return { titles: titles, alts: alts, year: year, isTv: kind === 'tv', hint: hint ? new RegExp(hint, 'i') : null };
    });
}

function resolveUrl(base, href) {
  if (/^https?:\/\//i.test(href)) return href;
  var m = base.match(/^(https?:\/\/[^\/]+)(\/[^?#]*)?/i);
  if (!m) return href;
  var origin = m[1];
  if (href.charAt(0) === '/') return origin + href;
  var path = m[2] || '/';
  var dir = path.charAt(path.length - 1) === '/' ? path : path.replace(/[^\/]*$/, '');
  return origin + dir + href;
}

function originOf(u) {
  var m = String(u).match(/^(https?:\/\/[^\/]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function decodeURIComponent_safe(u) {
  try { return decodeURIComponent(u); } catch (e) { return u; }
}

function extractLinks(html, base) {
  var out = [], seen = {};
  var re = /<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  var m;
  while ((m = re.exec(html))) {
    var href = m[1].replace(/^\s+|\s+$/g, '');
    if (!href || href.charAt(0) === '#' || href.charAt(0) === '?' || href === '../' || href === '/') continue;
    if (/^(javascript|mailto):/i.test(href)) continue;
    var url = resolveUrl(base, href);
    if (seen[url]) continue;
    seen[url] = true;
    var text = m[2].replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/^\s+|\s+$/g, '');
    if (!text) {
      var last = url.split('?')[0].split('/').filter(Boolean).pop() || url;
      try { text = decodeURIComponent(last); } catch (e) { text = last; }
    }
    out.push({
      url: url,
      text: text,
      isDir: /\/$/.test(url.split('?')[0]),
      isVideo: VIDEO_RE.test(url)
    });
  }
  return out;
}

// What may follow the title in a file or folder name. Anything else (e.g. "Eleven Minutes",
// "Oceans Eleven") means it is a different title.
var TAIL_OK = /^(19\d\d|20\d\d|s\d+e\d+|s\d+|e\d+|\d+x\d+|season|seasons|complete|tv|series|show|shows|movie|film|webseries|480p|576p|720p|1080p|2160p|4k|uhd|hd|hdr|bluray|bdrip|brrip|webrip|web|webdl|dl|hdrip|hdtv|dvdrip|dvdscr|hdcam|cam|hdts|x264|x265|hevc|h264|h265|10bit|amzn|nf|dsnp|hmax|hulu|atvp|zee5|hindi|english|bangla|bengali|tamil|telugu|malayalam|kannada|korean|turkish|urdu|dual|audio|dubbed|multi|org|orig|original|uncut|extended|mp4|mkv|avi|webm|mov|m3u8|ts)$/;

function stripLead(s) { return s.replace(/^(the|an|a) /, ''); }

function titleMatches(text, info) {
  var en = stripLead(norm(text));
  var all = info.titles.concat(info.alts || []);
  for (var i = 0; i < all.length; i++) {
    var isAlt = i >= info.titles.length;
    var tn = stripLead(norm(all[i]));
    if (!tn) continue;
    if (en !== tn && en.indexOf(tn + ' ') !== 0) continue;      // the name must START with the title
    var rest = en.slice(tn.length).replace(/^ /, '');
    var first = rest.split(' ')[0];
    var y = (' ' + rest + ' ').match(/ (19\d\d|20\d\d) /);
    if (first && !TAIL_OK.test(first)) {
      // e.g. "Eleven Minutes" is another film, unless the name ends with this title's own release year
      // ("A Knight of the Seven Kingdoms The Hedge Knight (2026)")
      if (!(info.year && y && y[1] === info.year && /(19|20)\d\d$/.test(rest))) continue;
    }
    if (!info.isTv && info.year && y && y[1] !== info.year) continue;
    // a short or other form of the title must carry the right year, to avoid other films or shows of the same series
    if (isAlt && !(y && y[1] === info.year)) continue;
    return true;
  }
  return false;
}

function episodeMatches(text, mediaType, season, episode, url) {
  if (mediaType !== 'tv') return true;
  var s = parseInt(season, 10), e = parseInt(episode, 10);
  var a = new RegExp('s0*' + s + '[ ._-]*e0*' + e + '(?![0-9])', 'i');
  var b = new RegExp('(^|[^0-9])0*' + s + 'x0*' + e + '(?![0-9])', 'i');
  if (a.test(text) || b.test(text)) return true;
  // files named only "E02" or "Episode 2" inside a "Season 1" folder
  var path = decodeURIComponent_safe(String(url || '')).split('?')[0];
  var inSeason = new RegExp('(^|[\\/ ._-])(season|s)[ ._-]*0*' + s + '([\\/ ._-]|$)', 'i').test(path);
  var file = path.split('/').pop();
  var ep = new RegExp('(^|[^a-z0-9])(e|ep|episode)[ ._-]*0*' + e + '(?![0-9])', 'i');
  return inSeason && ep.test(file);
}

function isOtherSeason(name, season) {
  var m = String(name).match(/^(?:season|s)[ ._-]*0*(\d+)(?![0-9])/i);
  return !!m && parseInt(m[1], 10) !== parseInt(season, 10);
}

function guessQuality(text) {
  var m = String(text).match(/2160p|4k|1080p|720p|480p/i);
  return m ? (m[0].toLowerCase() === '4k' ? '2160p' : m[0].toLowerCase()) : 'Unknown';
}

function similarNames(info) {
  var t = norm(info.titles[0] || '').split(' ');
  var first = (t[0] === 'the' || t[0] === 'a' || t[0] === 'an') && t.length > 1 ? t[1] : t[0];
  if (!first || first.length < 3) return [];
  var out = [], seen = {};
  for (var i = 0; i < DBG.seen.length && out.length < 3; i++) {
    var n = DBG.seen[i];
    if (!seen[n] && (' ' + norm(n) + ' ').indexOf(' ' + first + ' ') >= 0) {
      seen[n] = 1;
      out.push(n.length > 45 ? n.slice(0, 45) + '..' : n);
    }
  }
  return out;
}

function crawl(server, info, mediaType, season, episode, extraPaths) {
  var budget = CONFIG.maxRequests, found = [], visited = {}, queue = [];
  var base = server.base, baseOrigin = originOf(base);
  if (server.searchUrl) {
    for (var i = 0; i < info.titles.length && i < 2; i++) {
      queue.push({ url: server.searchUrl.replace('{q}', encodeURIComponent(info.titles[i])), depth: 0, inMatch: false });
    }
  }
  var starts = server.paths && server.paths[mediaType === 'tv' ? 'tv' : 'movie'];
  if (starts && starts.length) {
    for (var p = 0; p < starts.length; p++) queue.push({ url: resolveUrl(base, starts[p]), depth: 0, inMatch: false });
  } else {
    queue.push({ url: base, depth: 0, inMatch: false });
  }
  // folders you listed in overrides.json are searched first, and everything inside them counts as a match
  if (isArr(extraPaths)) {
    for (var x = extraPaths.length - 1; x >= 0; x--) {
      if (typeof extraPaths[x] !== 'string') continue;
      DBG.ov = true;
      queue.unshift({ url: resolveUrl(base, encodeURI(decodeURIComponent_safe(extraPaths[x]))), depth: 0, inMatch: true });
    }
  }

  function handle(html, job) {
    var links = extractLinks(html, job.url);
    for (var i = 0; i < links.length; i++) {
      var l = links[i];
      if (originOf(l.url) !== baseOrigin) continue;
      // the real file/folder name from the link (the visible text can be cut short, e.g. "Name..>")
      var seg = decodeURIComponent_safe(l.url.split('?')[0].split('/').filter(Boolean).pop() || '').replace(/^\s+|\s+$/g, '');
      if (DBG.seen.length < 6000) DBG.seen.push(seg);
      if (l.isVideo) {
        var label = l.text + ' ' + l.url;
        if ((job.inMatch || titleMatches(l.text, info) || titleMatches(seg, info)) &&
            episodeMatches(label, mediaType, season, episode, l.url)) {
          l.file = seg;
          found.push(l);
        }
      } else if (job.depth < CONFIG.maxDepth) {
        var matched = titleMatches(l.text, info) || titleMatches(seg, info);
        var next = { url: l.url, depth: job.depth + 1, inMatch: job.inMatch || matched };
        // inside a matching folder: go in first, but skip the other seasons of a series
        if (matched || job.inMatch) {
          if (job.inMatch && !matched && mediaType === 'tv' && isOtherSeason(seg, season)) continue;
          queue.unshift(next);
          continue;
        }
        // year-range folders: "2011-2020", "2010--Before", "2021--Now"
        var rng = seg.match(/^((?:19|20)\d\d)\s*[-\u2013_ ]+\s*((?:19|20)\d\d|before|older|below|earlier|after|now|present|latest|newer|onwards?|up)$/i);
        if (rng && info.year) {
          var yr = parseInt(info.year, 10), a1 = parseInt(rng[1], 10), w2 = rng[2].toLowerCase(), inR;
          if (/^\d/.test(w2)) inR = yr >= a1 && yr <= parseInt(w2, 10);
          else if (/^(before|older|below|earlier)$/.test(w2)) inR = yr <= a1;
          else inR = yr >= a1;
          if (inR) queue.unshift(next);
          else if (info.isTv) queue.push(next);
          continue;
        }
        // movie year folders: go straight to the release year and skip other years (neighbouring years last)
        if (/^(19|20)\d\d$/.test(seg) && !info.isTv && info.year) {
          if (seg === info.year) queue.unshift(next);
          else if (Math.abs(parseInt(seg, 10) - parseInt(info.year, 10)) === 1) queue.push(next);
          continue;
        }
        // a folder named after another title, e.g. "Other Movie (2001)" or "Other-Show-(TV-Series-2014)"
        if (/\([^)]*\b(19|20)\d\d\)/.test(seg)) continue;
        // folders that fit the title's language (English, Hindi, Korean...) first
        if (info.hint && info.hint.test(seg)) { queue.unshift(next); continue; }
        queue.push(next);
      }
    }
  }

  function step() {
    if (!queue.length || budget <= 0 || found.length >= 10) return Promise.resolve(found);
    var batch = [];
    while (queue.length && batch.length < CONFIG.parallel && budget > 0) {
      var job = queue.shift();
      if (found.length && !job.inMatch) continue;
      if (visited[job.url]) continue;
      visited[job.url] = true;
      budget--;
      batch.push(job);
    }
    if (!batch.length) return step();
    return Promise.all(batch.map(function (j) {
      return http(j.url).then(function (html) { return { job: j, html: html }; });
    })).then(function (rs) {
      rs.forEach(function (r) { if (r.html) handle(r.html, r.job); });
      return step();
    });
  }
  return step();
}

// ---------- links from every server, filtered by what answers on this network ----------
var REACH = {};
function withTimeout(p, ms, fallback) {
  if (typeof setTimeout !== 'function') return p;
  return Promise.race([p, new Promise(function (resolve) { setTimeout(function () { resolve(fallback); }, ms); })]);
}
function originOf(u) { var m = String(u).match(/^(https?:\/\/[^\/]+)/i); return m ? m[1].toLowerCase() : ''; }
function reachable(origin, testUrl) {
  var c = REACH[origin], now = Date.now();
  if (c && now - c.t < CONFIG.reachCacheMs) return Promise.resolve(c.ok);
  // HEAD first; some servers refuse HEAD, so a 1-byte GET is the second try
  var p = fetch(testUrl, { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0' } })
    .then(function (r) { return r.status < 500 && r.status !== 404; })
    .catch(function () {
      return fetch(testUrl, { headers: { 'User-Agent': 'Mozilla/5.0', Range: 'bytes=0-0' } })
        .then(function (r) { return r.status < 500 && r.status !== 404; })
        .catch(function () { return false; });
    });
  return withTimeout(p, CONFIG.reachMs, false).then(function (ok) { REACH[origin] = { ok: ok, t: Date.now() }; return ok; });
}
var FILE_OK = {};
function fileAlive(url) {
  var c = FILE_OK[url];
  if (c && Date.now() - c.t < 600000) return Promise.resolve(c.ok);
  var p = fetch(url, { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0' } })
    .then(function (r) { return r.status !== 404 && r.status !== 410; })
    .catch(function () { return false; });
  // a slow answer is not a missing file: keep it
  return withTimeout(p, 3000, true).then(function (ok) { FILE_OK[url] = { ok: ok, t: Date.now() }; return ok; });
}
function resolveTid(rawId, mediaType) {
  var raw = String(rawId), kind = mediaType === 'tv' ? 'tv' : 'movie';
  var im = raw.match(/tt\d+/i);
  if (!im) return Promise.resolve((raw.match(/\d+/) || [''])[0]);
  var key = (typeof TMDB_API_KEY !== 'undefined' && TMDB_API_KEY) || CONFIG.tmdbApiKey;
  return fetch('https://api.themoviedb.org/3/find/' + im[0] + '?api_key=' + key + '&external_source=imdb_id')
    .then(function (r) { return r.json(); })
    .then(function (j) {
      j = j || {};
      var list = kind === 'tv' ? (j.tv_results || []).concat(j.tv_episode_results || []) : (j.movie_results || []);
      return list[0] ? String(list[0].show_id || list[0].id) : '';
    })
    .catch(function () { return ''; });
}
var LOAD = { pages: '', mirror: '' };
function getJsonT(url, ms) {
  var p = fetch(url).then(function (r) { return r.status === 404 ? { notFound: true } : (r.ok ? r.json() : null); }).catch(function () { return null; });
  return withTimeout(p, ms, null);
}
// GitHub Pages first; when it does not answer (some networks block github.io), the Vercel copy.
// The Vercel copy also accepts the IMDb id (tt...), for networks where TMDB does not open.
function loadLinks(tid, mediaType, rawId) {
  var kind = mediaType === 'tv' ? 'tv/' : 'movie/';
  var im = String(rawId || '').match(/tt\d+/i);
  var first = tid ? getJsonT(CONFIG.linksBase + kind + tid + '.json', 5000) : Promise.resolve(null);
  return first.then(function (j) {
    LOAD.pages = j ? (j.notFound ? 'not listed' : 'ok') : (tid ? 'no answer' : 'no TMDB id');
    if (j && !j.notFound) return j;
    if (j && j.notFound) return null;
    var id = tid || (im ? im[0] : '');
    if (!id || !CONFIG.mirrorBase) return null;
    return getJsonT(CONFIG.mirrorBase + 'links/' + kind + id + '.json', 8000).then(function (m) {
      LOAD.mirror = m ? (m.notFound ? 'not listed' : 'ok') : 'no answer';
      return m && !m.notFound ? m : null;
    });
  });
}
// short clips are not the film: "sample" / "trailer" / "teaser" files, or under 15 MB (3 MB for an episode)
function dropClips(list, tv) {
  var full = list.filter(function (st) {
    var f = String(st.title || '').split('\n')[0].toLowerCase();
    if (/(?:^|[^a-z])(sample|trailer|teaser)(?:[^a-z]|$)/.test(f)) return false;
    var m = String(st.name || '').match(/(\d+(?:\.\d+)?)\s*(MB|GB)\b/i);
    var mb = m ? parseFloat(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 : 1) : 0;
    return !(mb > 0 && mb < (tv ? 3 : 15));
  });
  return full.length ? full : list;
}
function fromLinks(list) {
  var firstUrl = {};
  list.forEach(function (st) { var o = originOf(st.url); if (o && !firstUrl[o]) firstUrl[o] = st.url; });
  var origins = Object.keys(firstUrl);
  // Emby / Jellyfin: ask its small public info page (a HEAD on a stream can be slow and look like "no answer")
  var testUrl = function (o) { var m = String(firstUrl[o]).match(/^(https?:\/\/[^\/]+(?:\/emby|\/jellyfin)?)\/Videos\//i); return m ? m[1] + '/System/Info/Public' : firstUrl[o]; };
  return Promise.all(origins.map(function (o) { return reachable(o, testUrl(o)); })).then(function (oks) {
    var ok = {};
    origins.forEach(function (o, i) { ok[o] = oks[i]; });
    // on the servers that answer, check each file too (a removed file answers 404): 16 at once; when none of a
    // group of 16 is alive, the next 16 are tried (at most 48 files in all)
    var cand = list.filter(function (st) { return ok[originOf(st.url)]; }).slice(0, 48);
    function batch(from) {
      var live = cand.slice(from, from + 16);
      if (!live.length) return Promise.resolve([]);
      return Promise.all(live.map(function (st) { return fileAlive(st.url); })).then(function (alive) {
        var good = live.filter(function (st, i) { return alive[i]; });
        return good.length ? good : batch(from + 16);
      });
    }
    return batch(0);
  }).then(function (kept) {
    var seen = {}, out = [];
    kept.forEach(function (st) {
      var lines = String(st.name || '').split('\n');
      // the same file twice (same server line aside): show once
      var key = lines.slice(1).join('|').replace(/\s*\(per name\)/g, '').toLowerCase() || st.url;
      if (seen[key]) return;
      seen[key] = true;
      var s2 = {
        name: lines[0] + (lines[1] ? ' \u00b7 ' + lines[1] : ''),
        title: [lines.slice(2).join(' \u00b7 '), st.title].filter(Boolean).join('\n'),
        url: st.url,
        quality: guessQuality((lines[1] || '') + ' ' + st.url),
        provider: 'isp-local'
      };
      if (st.subtitles && st.subtitles.length) s2.subtitles = st.subtitles;
      out.push(s2);
    });
    return out;
  });
}

// ---------- live search on Emby / Jellyfin servers (like Janala): no waiting for the phone's update ----------
// servers.json lists the Emby/Jellyfin servers with a public no-password user. The ones that answer on this
// network are searched right now for the title (by its TMDB id), and their links are added.
var EMBY_LOGIN = {};
function loadServers() {
  return getJsonT(CONFIG.linksBase.replace(/links\/$/, '') + 'servers.json', 5000).then(function (j) {
    if (j && !j.notFound) return j;
    return CONFIG.mirrorBase ? getJsonT(CONFIG.mirrorBase + 'servers.json', 6000) : null;
  }).then(function (j) { return (j && j.emby) || []; });
}
function embyCall(srv, path, token, body) {
  var auth = 'MediaBrowser Client="ISP Local Server", Device="Nuvio", DeviceId="nuvio-isp-local", Version="1.6.5"' + (token ? ', Token="' + token + '"' : '');
  var p = fetch(srv.base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Emby-Authorization': auth, 'Authorization': auth }, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  return withTimeout(p, 5000, null);
}
function embyLogin(srv) {
  var c = EMBY_LOGIN[srv.base];
  if (c && Date.now() - c.t < 3600000) return Promise.resolve(c.v);
  return embyCall(srv, '/Users/AuthenticateByName', '', { Username: srv.user, Pw: '' }).then(function (j) {
    var v = j && j.AccessToken ? { token: j.AccessToken, uid: j.User.Id } : null;
    EMBY_LOGIN[srv.base] = { v: v, t: Date.now() };
    return v;
  });
}
function embySearch(srv, info, tid, mediaType, season, episode) {
  return embyLogin(srv).then(function (L) {
    if (!L) return [];
    var type = mediaType === 'tv' ? 'Series' : 'Movie';
    var q = '/Users/' + L.uid + '/Items?Recursive=true&IncludeItemTypes=' + type + '&SearchTerm=' + encodeURIComponent(info.title) + '&Fields=ProviderIds,ProductionYear,MediaSources,Path&Limit=20';
    return embyCall(srv, q, L.token).then(function (j) {
      var items = (j && j.Items) || [];
      var hit = items.filter(function (x) { return String((x.ProviderIds || {}).Tmdb || '') === String(tid); })[0] ||
        items.filter(function (x) { return x.ProductionYear && info.year && Math.abs(x.ProductionYear - info.year) <= 1 && String(x.Name).toLowerCase() === String(info.title).toLowerCase(); })[0];
      if (!hit) return [];
      var play = function (x) { return srv.base + '/Videos/' + x.Id + '/stream?static=true&api_key=' + L.token; };
      var one = function (x) {
        var ms = (x.MediaSources && x.MediaSources[0]) || {};
        var size = ms.Size ? (ms.Size / 1073741824).toFixed(1) + ' GB' : '';
        var file = String(x.Path || '').split(/[\\/]/).pop() || x.Name;
        var q = guessQuality(file);
        return { name: srv.name + '\n' + [q, size].filter(Boolean).join(' \u00b7 '), title: file, url: play(x) };
      };
      if (mediaType !== 'tv') return [one(hit)];
      return embyCall(srv, '/Shows/' + hit.Id + '/Episodes?UserId=' + L.uid + '&Season=' + season + '&Fields=MediaSources,Path', L.token).then(function (e) {
        return ((e && e.Items) || []).filter(function (x) { return x.IndexNumber === Number(episode) && (x.ParentIndexNumber || 1) === Number(season); }).map(one);
      });
    });
  }).catch(function () { return []; });
}
function liveEmby(tid, mediaType, season, episode) {
  return Promise.all([loadServers(), tmdbBasic(tid, mediaType)]).then(function (r) {
    var servers = r[0], info = r[1];
    if (!servers.length || !info) return [];
    return Promise.all(servers.slice(0, 12).map(function (srv) {
      return reachable(originOf(srv.base), srv.base + '/System/Info/Public').then(function (ok) { return ok ? embySearch(srv, info, tid, mediaType, season, episode) : []; });
    })).then(function (lists) { return [].concat.apply([], lists); });
  }).catch(function () { return []; });
}
function tmdbBasic(tid, mediaType) {
  if (!tid) return Promise.resolve(null);
  var key = (typeof TMDB_API_KEY !== 'undefined' && TMDB_API_KEY) || CONFIG.tmdbApiKey;
  var p = fetch('https://api.themoviedb.org/3/' + (mediaType === 'tv' ? 'tv/' : 'movie/') + tid + '?api_key=' + key)
    .then(function (r) { return r.json(); })
    .then(function (j) { return j && (j.title || j.name) ? { title: j.title || j.name, year: parseInt(String(j.release_date || j.first_air_date || '').slice(0, 4), 10) || 0 } : null; })
    .catch(function () { return null; });
  return withTimeout(p, 6000, null);
}
// the same Emby item from the list file and from the live search: keep one
function embyKey(u) { var m = String(u).match(/^(https?:\/\/[^\/]+).*\/Videos\/([^\/]+)\//i); return m ? (m[1] + '|' + m[2]).toLowerCase() : String(u); }

// ---------- live search on well-known public BDIX sites (searched from the device, at the moment a title opens) ----------
// Only sites that answer on this network are asked. Public guest users only (no passwords). Each site 5 s at most.
var BUILTIN_EMBY = [
  { name: 'FTPBD', base: 'http://media.ftpbd.net:8096/emby', user: 'BNET- -USER' },
  { name: 'RoarZone', base: 'https://play.roarzone.info/emby', user: 'RoarZone_Guest' }
];
var VIDEO_EXT = /\.(mkv|mp4|avi|m4v|webm|ts)(\?|$)/i;
function normName(t) { return String(t || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim(); }
function sameTitle(a, b) { a = normName(a); b = normName(b); return !!a && !!b && (a === b || a.indexOf(b + ' ') === 0 || b.indexOf(a + ' ') === 0); }
function epOf(text) {
  var m = String(text).match(/S(?:eason)?\s*0*(\d+)\s*[ ._-]*E(?:p(?:isode)?)?\s*0*(\d+)/i);
  if (m) return { s: +m[1], e: +m[2] };
  m = String(text).match(/Episode[\s._-]*0*(\d+)/i);
  return m ? { s: 0, e: +m[1] } : null;
}
function fileName(u) { try { return decodeURIComponent(String(u).split('?')[0].split('/').pop()); } catch (e) { return String(u).split('/').pop(); } }
function linkOf(site, url, extra) {
  var q = guessQuality(fileName(url) + ' ' + (extra || ''));
  return { name: site + '\n' + [q].filter(Boolean).join(' \u00b7 '), title: fileName(url), url: url };
}
function getT(url, opt, ms) { return withTimeout(fetch(url, opt || { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(function (r) { return r.ok ? r.text() : ''; }).catch(function () { return ''; }), ms || 5000, ''); }
function abs(base, href) { try { return new URL(href, base).href; } catch (e) { return ''; } }

// CircleFTP: public JSON list (/api/posts?searchTerm=…, /api/posts/<id>)
function siteCircle(info, tv, season, episode) {
  var api = 'http://new.circleftp.net:5000/api';
  return getT(api + '/posts?searchTerm=' + encodeURIComponent(info.title) + '&order=desc').then(function (txt) {
    var posts = []; try { posts = JSON.parse(txt).posts || []; } catch (e) {}
    posts = posts.filter(function (p) { return (tv ? p.type === 'series' : p.type === 'singleVideo') && sameTitle(p.name || p.title, info.title) && (tv || !info.year || !p.year || Math.abs(parseInt(p.year, 10) - info.year) <= 1); }).slice(0, 3);
    return Promise.all(posts.map(function (p) {
      return getT(api + '/posts/' + p.id).then(function (t) {
        var d = null; try { d = JSON.parse(t); } catch (e) {}
        if (!d) return [];
        if (!tv) return typeof d.content === 'string' && /^https?:/.test(d.content) ? [linkOf('CircleFTP', d.content, p.quality)] : [];
        var out = [];
        (Array.isArray(d.content) ? d.content : []).forEach(function (sn) {
          if (parseInt(String(sn.seasonName || '').replace(/\D/g, ''), 10) !== Number(season)) return;
          (sn.episodes || []).forEach(function (ep) { var x = epOf(ep.title); if (x && x.e === Number(episode) && ep.link) out.push(linkOf('CircleFTP', ep.link, p.quality)); });
        });
        return out;
      });
    })).then(function (l) { return [].concat.apply([], l); });
  });
}
// DFLIX (Discovery FTP): site search, then the title's page (movies) or its file folder (series)
function siteDflix(info, tv, season, episode) {
  var base = 'https://movies.discoveryftp.net';
  return getT(base + '/search', { method: 'POST', headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'term=' + encodeURIComponent(info.title) + '&types=' + (tv ? 's' : 'm') }).then(function (html) {
    var hits = [], re = /href="(\/[ms]\/view\/\d+)"[\s\S]*?class="searchtitle"[^>]*>([^<]+)</gi, m;
    while ((m = re.exec(html)) && hits.length < 3) if (sameTitle(m[2], info.title)) hits.push(base + m[1]);
    return Promise.all(hits.map(function (u) {
      return getT(u).then(function (page) {
        var links = [], r2 = /href="([^"]+)"/gi, x;
        if (!tv) {
          while ((x = r2.exec(page))) if (VIDEO_EXT.test(x[1])) links.push(linkOf('DFLIX', abs(u, x[1])));
          return links;
        }
        var cdn = (page.match(/href="(https?:\/\/cdn\d*\.discoveryftp\.net\/[^"]+\/)"/i) || [])[1];
        if (!cdn) return [];
        return getT(cdn).then(function (dir) {
          var sre = new RegExp('href="([^"]*season[ %20._-]*0*' + Number(season) + '\\/)"', 'i');
          var sf = (dir.match(sre) || [])[1];
          return sf ? getT(abs(cdn, sf)).then(function (sd) {
            var r3 = /href="([^"]+)"/gi, y, out = [];
            while ((y = r3.exec(sd))) { if (!VIDEO_EXT.test(y[1])) continue; var e2 = epOf(fileName(y[1])); if (e2 && e2.e === Number(episode)) out.push(linkOf('DFLIX', abs(abs(cdn, sf), y[1]))); }
            return out;
          }) : [];
        });
      });
    })).then(function (l) { return [].concat.apply([], l); });
  });
}
// DhakaFlix (h5ai file servers): h5ai's own search
function siteDhakaFlix(info, tv, season, episode) {
  var srv = tv ? { url: 'http://172.16.50.12', name: 'DHAKA-FLIX-12' } : { url: 'http://172.16.50.14', name: 'DHAKA-FLIX-14' };
  var body = JSON.stringify({ action: 'get', search: { href: '/' + srv.name + '/', pattern: info.title, ignorecase: true } });
  return getT(srv.url + '/' + srv.name + '/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body }).then(function (t) {
    var items = []; try { items = JSON.parse(t).search || []; } catch (e) {}
    var out = [];
    items.forEach(function (it) {
      var href = String(it.href || ''); if (!VIDEO_EXT.test(href)) return;
      var path = (function () { try { return decodeURIComponent(href); } catch (e) { return href; } })();
      if (normName(path).indexOf(normName(info.title)) < 0) return;
      if (tv) { var x = epOf(fileName(href)); if (!x || x.e !== Number(episode) || (x.s && x.s !== Number(season))) return; }
      else if (info.year && /\b(19|20)\d\d\b/.test(path) && path.indexOf(String(info.year)) < 0 && path.indexOf(String(info.year - 1)) < 0 && path.indexOf(String(info.year + 1)) < 0) return;
      out.push(linkOf('DhakaFlix', srv.url + href));
    });
    return out.slice(0, 8);
  });
}
// ICC FTP: the site's search form (with its page token), then the player page (movies)
function siteIcc(info, tv) {
  if (tv) return Promise.resolve([]);
  var base = 'http://10.16.100.244';
  return getT(base + '/advancedsrch.php?modal=1').then(function (pg) {
    var token = (pg.match(/name="token" value="([^"]+)"/) || [])[1];
    if (!token) return [];
    return getT(base + '/index.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + encodeURIComponent(token) + '&psearch=' + encodeURIComponent(info.title) }).then(function (html) {
      var ids = [], re = /play=(\d+)"[^>]*><img[^>]*alt="([^"]+)"/gi, m;
      while ((m = re.exec(html)) && ids.length < 3) if (sameTitle(m[2], info.title)) ids.push(m[1]);
      return Promise.all(ids.map(function (id) {
        return getT(base + '/player.php?play=' + id).then(function (p) {
          var out = [], r2 = /<source\s+src='([^']+)'/gi, x;
          while ((x = r2.exec(p))) if (VIDEO_EXT.test(x[1])) out.push(linkOf('ICC FTP', abs(base, x[1])));
          return out;
        });
      })).then(function (l) { return [].concat.apply([], l); });
    });
  });
}
// Flixhub: its own search (/search/suggestions?q= → tmdb_id, watch_url), so a title shows here even before the phone
// has read it (2027-01-02: phone runs cut to save battery). Movie file /stream/movie/<slug>; a series page lists its
// episodes (data-season-number + /watch/episode/<slug> + alt="Episode K"), file /stream/episode/<slug>.
function siteFlixhub(info, tv, season, episode, tid) {
  var base = 'https://flixhub.net';
  return getT(base + '/search/suggestions?q=' + encodeURIComponent(info.title)).then(function (txt) {
    var res = []; try { res = JSON.parse(txt).results || []; } catch (e) {}
    var hit = res.filter(function (x) { return x && x.is_available && x.watch_url && (tv ? x.content_type === 'tv' : x.content_type === 'movie') && String(x.tmdb_id) === String(tid); })[0];
    if (!hit) return [];
    var m = String(hit.watch_url).match(/\/watch\/(movie|series|tv)\/([^\/?#]+)/i);
    if (!m) return [];
    if (!tv) return [linkOf('Flixhub', base + '/stream/movie/' + m[2])];
    return getT(base + '/watch/' + m[1] + '/' + m[2], null, 8000).then(function (html) {
      var re = /data-season-number=["'](\d+)["'][\s\S]{0,600}?href=["'][^"']*\/watch\/episode\/([^"'?#\/]+)["'][\s\S]{0,800}?alt=["']Episode\s*0*(\d+)["']/gi, x;
      while ((x = re.exec(html))) if (Number(x[1]) === Number(season) && Number(x[3]) === Number(episode)) return [linkOf('Flixhub', base + '/stream/episode/' + x[2])];
      return [];
    });
  });
}
var LIVE_SITES = [
  { origin: 'http://new.circleftp.net:5000', probe: 'http://new.circleftp.net:5000/api/posts?searchTerm=a', fn: siteCircle },
  { origin: 'https://movies.discoveryftp.net', probe: 'https://movies.discoveryftp.net/', fn: siteDflix },
  { origin: 'http://172.16.50.14', probe: 'http://172.16.50.14/', fn: siteDhakaFlix },
  { origin: 'http://10.16.100.244', probe: 'http://10.16.100.244/', fn: siteIcc },
  { origin: 'https://flixhub.net', probe: 'https://flixhub.net/', fn: siteFlixhub }
];
function liveSites(tid, mediaType, season, episode) {
  if (!CONFIG.liveSites) return Promise.resolve([]);
  return tmdbBasic(tid, mediaType).then(function (info) {
    if (!info) return [];
    var tv = mediaType === 'tv';
    var jobs = LIVE_SITES.map(function (s) {
      var probe = tv && s.fn === siteDhakaFlix ? 'http://172.16.50.12/' : s.probe;
      return reachable(originOf(probe), probe).then(function (ok) { return ok ? withTimeout(s.fn(info, tv, season, episode, tid).catch(function () { return []; }), 9000, []) : []; });
    }).concat(BUILTIN_EMBY.map(function (srv) {
      return reachable(originOf(srv.base), srv.base + '/System/Info/Public').then(function (ok) { return ok ? embySearch(srv, info, tid, mediaType, season, episode) : []; });
    }));
    return Promise.all(jobs).then(function (l) { return [].concat.apply([], l); });
  }).catch(function () { return []; });
}

function explainLine(msg) {
  // not a playable link: the reason is put in the name, so it shows on the button itself
  var short = /none of them answers/.test(msg) ? '\u26a0 \u098f\u0987 \u09a8\u09c7\u099f\u0993\u09df\u09be\u09b0\u09cd\u0995\u09c7 \u099a\u09b2\u09ac\u09c7 \u09a8\u09be' : '\u26a0 \u09b2\u09bf\u0982\u0995 \u09aa\u09be\u0993\u09df\u09be \u09af\u09be\u09df\u09a8\u09bf';
  return [{ name: short, title: msg + ' (' + '\u098f\u099f\u09be \u09aa\u09cd\u09b2\u09c7 \u09b9\u09ac\u09c7 \u09a8\u09be' + ')', description: msg, url: 'http://127.0.0.1/isp-server-info', quality: msg.indexOf('server(s)') > 0 ? msg.split(' ')[0] + ' server' : 'info', provider: 'isp-local' }];
}
// a Dhaka Movie addon card (id dm.…): the Vercel addon finds its links (every server that has it)
function dmStreams(dmId, mediaType, season, episode) {
  var kind = mediaType === 'tv' ? 'tv/' : 'movie/';
  var url = CONFIG.mirrorBase + 'links/' + kind + encodeURIComponent(dmId) + '.json' + (mediaType === 'tv' ? '?s=' + season + '&e=' + episode : '');
  return getJsonT(url, 10000).then(function (j) {
    if (!j) return CONFIG.explain ? explainLine('Could not reach the Dhaka Movie addon on this network.') : [];
    if (j.notFound) return [];
    var list = dropClips(mediaType === 'tv' ? ((j.episodes || {})[season + ':' + episode] || []) : (j.streams || []), mediaType === 'tv');
    if (!list.length) return [];
    var nServers = {};
    list.forEach(function (st) { nServers[originOf(st.url)] = 1; });
    return fromLinks(list).then(function (out) {
      if (out.length || !CONFIG.explain) return out;
      return explainLine(Object.keys(nServers).length + ' server(s) have this title, but none of them answers on this network.');
    });
  });
}
// ---------- a new episode not in the list yet (owner 2027-01-02: the phone reads servers only 5 minutes a day) ----------
// The show's folder is known from its other episodes: it is read now, and the asked episode taken from it. Another
// season: the show folder (one up) is read and its season folder found. At most 4 folder pages, 6 s each.
function dirOf(u) { return String(u).split('?')[0].replace(/[^\/]*$/, ''); }
function liveFolderEps(j, season, episode) {
  var s = parseInt(season, 10), eps = (j && j.episodes) || {};
  var same = {}, other = {};
  Object.keys(eps).forEach(function (k) {
    var ks = parseInt(k.split(':')[0], 10);
    (eps[k] || []).forEach(function (st) {
      var u = st && st.url;
      if (!u || !/^https?:\/\//i.test(u) || /\/Videos\/|api_key=|\.m3u8/i.test(u)) return;   // folder servers only
      var d = dirOf(u);
      if (ks === s) { if (!same[d]) same[d] = st; } else if (!other[d]) other[d] = st;
    });
  });
  var label = function (st) { return String(st.name || '').split('\n')[0] || 'Server'; };
  var pick = function (html, base, st) {
    return extractLinks(html, base).filter(function (l) { return l.isVideo && episodeMatches(l.text + ' ' + fileName(l.url), 'tv', season, episode, l.url); })
      .map(function (l) { var x = linkOf(label(st), l.url); x.name = label(st) + '\n' + (guessQuality(l.text + ' ' + l.url) || '') + '\n' + fileName(l.url); return x; });
  };
  var jobs = [];
  Object.keys(same).slice(0, 3).forEach(function (d) {
    jobs.push(reachable(originOf(d), d).then(function (ok) { return ok ? getT(d, null, 6000).then(function (h) { return pick(h, d, same[d]); }) : []; }));
  });
  if (!jobs.length) {
    // the new season: the show folder is one up (Show/Season 2/...), or the files sit next to the old season's files
    Object.keys(other).slice(0, 2).forEach(function (d) {
      var up = d.replace(/[^\/]+\/$/, '');
      jobs.push(reachable(originOf(d), d).then(function (ok) {
        if (!ok) return [];
        return Promise.all([getT(d, null, 6000), up !== d && /\/(season|s)[ ._-]*0*\d+\/$/i.test(decodeURIComponent_safe(d)) ? getT(up, null, 6000) : Promise.resolve('')]).then(function (r) {
          var hits = pick(r[0], d, other[d]);
          if (hits.length || !r[1]) return hits;
          var sd = extractLinks(r[1], up).filter(function (l) { return l.isDir && new RegExp('(^|[\\/ ._-])(season|s)[ ._-]*0*' + s + '([\\/ ._-]|$)', 'i').test(decodeURIComponent_safe(l.url.replace(/\/$/, '').split('/').pop())); })[0];
          return sd ? getT(sd.url, null, 6000).then(function (h) { return pick(h, sd.url, other[d]); }) : [];
        });
      }));
    });
  }
  return withTimeout(Promise.all(jobs).then(function (l) { return [].concat.apply([], l); }), 12000, []).catch(function () { return []; });
}
function getStreams(tmdbId, mediaType, season, episode) {
  LOAD = { pages: '', mirror: '' };
  var raw = String(tmdbId || '');
  if (/^dm\./.test(raw)) return dmStreams(raw.split(':')[0], mediaType, season, episode).catch(function () { return []; });
  return resolveTid(tmdbId, mediaType).then(function (tid) {
    return Promise.all([loadLinks(tid, mediaType, tmdbId), liveEmby(tid, mediaType, season, episode), liveSites(tid, mediaType, season, episode)]).then(function (r) {
      var j = r[0], live = (r[1] || []).concat(r[2] || []);
      var list = null;
      if (j && mediaType === 'tv') list = (j.episodes || {})[season + ':' + episode] || null;
      else if (j) list = j.streams || null;
      list = dropClips(list || [], mediaType === 'tv');
      var more = mediaType === 'tv' && j && !list.length ? liveFolderEps(j, season, episode) : Promise.resolve([]);
      return more.then(function (extra) { return { r: r, list: list, live: live.concat(extra || []) }; });
    }).then(function (o) {
      var r = o.r, list = o.list, live = o.live;
      var have = {};
      list.forEach(function (st) { have[embyKey(st.url)] = 1; });
      live.forEach(function (st) { if (!have[embyKey(st.url)]) { have[embyKey(st.url)] = 1; list.push(st); } });
      if (list.length) {
        var nServers = {};
        list.forEach(function (st) { nServers[originOf(st.url)] = 1; });
        return fromLinks(list).then(function (out) {
          if (out.length || !CONFIG.explain) return out;
          return explainLine(Object.keys(nServers).length + ' server(s) have this title, but none of them answers on this network.');
        });
      }
      return searchServers(tmdbId, mediaType, season, episode).then(function (res) {
        if ((res && res.length) || !CONFIG.explain) return res;
        if (r[0] === null && LOAD.pages !== 'not listed' && LOAD.mirror !== 'not listed')
          return explainLine('Could not load the link list (GitHub: ' + (LOAD.pages || '-') + ', Vercel: ' + (LOAD.mirror || '-') + ').');
        return res;
      });
    });
  }).catch(function () { return searchServers(tmdbId, mediaType, season, episode); });
}

function searchServers(tmdbId, mediaType, season, episode) {
  DBG = { tmdb: '', pages: 0, ok: 0, lastErr: '', seen: [], ov: false };
  return Promise.all([tmdbInfo(tmdbId, mediaType), loadOverrides()]).then(function (r) {
    var info = r[0], ov = r[1] || {};
    var entry = ov[(mediaType === 'tv' ? 'tv' : 'movie') + ':' + tmdbId] || null;
    var results = [], seen = {};
    var chain = Promise.resolve();
    CONFIG.servers.forEach(function (server) {
      chain = chain.then(function () {
        var extra = entry && entry[server.name] ? entry[server.name] : null;
        return crawl(server, info, mediaType, season, episode, extra).then(function (hits) {
          hits.forEach(function (h) {
            if (seen[h.url]) return;
            seen[h.url] = true;
            var stream = {
              name: server.name + ' | ' + (h.file || h.text),
              title: h.file || h.text,
              url: h.url,
              quality: guessQuality(h.text + ' ' + h.url),
              provider: 'isp-local'
            };
            if (CONFIG.authHeader) stream.headers = { Authorization: CONFIG.authHeader };
            results.push(stream);
          });
        });
      });
    });
    return chain.then(function () {
      if (!results.length && CONFIG.debug) {
        var sim = similarNames(info);
        return debugStream('Nothing found. TMDB: ' + DBG.tmdb +
          ' | server pages ok ' + DBG.ok + '/' + DBG.pages + (DBG.lastErr ? ' | last error: ' + DBG.lastErr : '') +
          (DBG.ov ? ' | override folder was searched' : '') +
          ' | ' + (sim.length ? 'Similar names seen: ' + sim.join(' ; ') : 'No similar names seen'));
      }
      return results.slice(0, 12);
    });
  }).catch(function (err) {
    if (typeof console !== 'undefined') console.log('[isp-local] ' + (err && err.message ? err.message : err));
    return CONFIG.debug ? debugStream('Error: ' + (err && err.message ? err.message : err)) : [];
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStreams: getStreams };
} else if (typeof global !== 'undefined') {
  global.getStreams = getStreams;
}
