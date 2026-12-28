// Poster research for titles our matcher could not place (owner's list, 2026-12-13).
// Runs on GitHub Actions (TMDB, IMDb suggestions and TVmaze are reachable there).
// For each title: clean the name, search TMDB (both types, with and without year, name prefixes),
// IMDb suggestions (→ TMDB /find), then classify strictly:
//   VERIFIED            one candidate: same type, exact name (title / original / alternative), exact year, has poster
//   AMBIGUOUS           two or more candidates meet the VERIFIED rule, or no year and several exact names
//   PARTIALLY VERIFIED  exact name but year off by 1 or missing, or the other type, or a close (not exact) name, same year
//   NOT FOUND           nothing else
// Writes research/posters/output.json. Nothing here touches the movie pages.
const fs = require('fs');
const path = require('path');
const KEY = '18c5a939865f2d093d1bcda9b234b58b';
const rows = JSON.parse(fs.readFileSync(path.join(__dirname, 'input.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = 0;
async function getJson(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      calls++;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { await sleep(2000 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { await sleep(1000 * (i + 1)); }
  }
  return null;
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9ঀ-৿ऀ-ॿ]+/g, ' ').trim();
const yearOf = (d) => parseInt(String(d || '').slice(0, 4), 10) || 0;
const TAG = /\b(hindi|english|bangla|bengali|tamil|telugu|malayalam|kannada|korean|urdu|punjabi|marathi|dubbed|dual audio|esub|with esub|eng|org|hdrip|webrip|web dl|webdl|bluray|brrip|dvdrip|hdtv|hdcam|camrip|x264|x265|hevc|1080p|720p|480p|2160p|4k|uncut|unrated|extended|remastered|directors cut|director s cut|full movie|movie|series|season \d+|s\d{1,2}|complete|ova|\d+(st|nd|rd|th) ann(iversary)?)\b/gi;
function variants(name, year) {
  const out = [];
  const add = (x) => { x = String(x || '').replace(/\s+/g, ' ').trim(); if (x.length >= 2 && !out.includes(x)) out.push(x); };
  let n = name.replace(/\[.*?\]|\(.*?\)/g, ' ').replace(/[._]+/g, ' ');
  if (year) n = n.replace(new RegExp('\\b' + year + '\\b', 'g'), ' ');
  add(n);
  const noNum = n.replace(/^\s*\d{1,3}[a-z]?\s+(?=\D)/i, '');
  add(noNum);
  const clean = noNum.replace(TAG, ' ').replace(/\b(19|20)\d\d\b/g, ' ');
  add(clean);
  add(clean.replace(/\s*[:\-–]\s*.*$/, ''));           // before a colon or dash
  const words = clean.split(/\s+/).filter(Boolean);
  for (let k = words.length - 1; k >= 2 && out.length < 9; k--) add(words.slice(0, k).join(' '));
  return out;
}
const tmdbTitle = (r) => [r.title, r.name, r.original_title, r.original_name].filter(Boolean);
async function altTitles(kind, id) {
  const j = await getJson(`https://api.themoviedb.org/3/${kind}/${id}/alternative_titles?api_key=${KEY}`);
  return ((j && (j.titles || j.results)) || []).map((t) => t.title);
}
async function research(row) {
  const want = row.type === 'Series' ? 'tv' : 'movie';
  const other = want === 'tv' ? 'movie' : 'tv';
  const y = parseInt(row.year, 10) || 0;
  const vars = variants(row.name, row.year);
  const cands = new Map();   // key kind:id → {kind, r, hits:Set(variant)}
  for (const v of vars.slice(0, 7)) {
    for (const kind of [want, other]) {
      for (const withYear of y ? [true, false] : [false]) {
        if (kind === other && withYear === false && y) continue;
        const yr = withYear ? (kind === 'tv' ? '&first_air_date_year=' : '&year=') + y : '';
        const j = await getJson(`https://api.themoviedb.org/3/search/${kind}?api_key=${KEY}&query=${encodeURIComponent(v)}${yr}`);
        for (const r of ((j && j.results) || []).slice(0, 8)) {
          const k = kind + ':' + r.id;
          if (!cands.has(k)) cands.set(k, { kind, r, hits: new Set() });
          cands.get(k).hits.add(v);
        }
      }
    }
    // stop early once a strict candidate exists
    if ([...cands.values()].some((c) => c.kind === want && (!y || yearOf(c.r.release_date || c.r.first_air_date) === y) && tmdbTitle(c.r).some((t) => norm(t) === norm(v)))) break;
  }
  // IMDb suggestions (other spellings, regional titles) → TMDB /find
  const sq = vars[2] || vars[0];
  const sg = await getJson('https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(sq.toLowerCase().slice(0, 60)) + '.json');
  for (const d of ((sg && sg.d) || []).slice(0, 6)) {
    if (!/^tt\d+/.test(d.id || '')) continue;
    if (y && d.y && Math.abs(d.y - y) > 1) continue;
    if (norm(d.l) !== norm(sq) && !vars.some((v) => norm(v) === norm(d.l))) continue;
    const f = await getJson(`https://api.themoviedb.org/3/find/${d.id}?api_key=${KEY}&external_source=imdb_id`);
    for (const [arr, kind] of [[f && f.movie_results, 'movie'], [f && f.tv_results, 'tv']]) {
      for (const r of arr || []) { const k = kind + ':' + r.id; if (!cands.has(k)) cands.set(k, { kind, r, hits: new Set([d.l]), imdb: d.id }); }
    }
  }
  // score
  const nv = vars.map(norm);
  const list = [];
  for (const c of cands.values()) {
    const ry = yearOf(c.r.release_date || c.r.first_air_date);
    let names = tmdbTitle(c.r).map(norm);
    let exact = names.some((t) => nv.includes(t));
    const close = !exact && names.some((t) => nv.some((v) => v.length >= 5 && (t.startsWith(v + ' ') || v.startsWith(t + ' '))));
    list.push({ c, ry, exact, close });
  }
  // alternative titles for the top same-year candidates that are not exact yet
  for (const x of list.filter((x) => !x.exact && y && x.ry === y && x.c.kind === want).slice(0, 3)) {
    const alts = (await altTitles(x.c.kind, x.c.r.id)).map(norm);
    if (alts.some((t) => nv.includes(t))) { x.exact = true; x.byAlt = true; }
  }
  const strict = list.filter((x) => x.c.kind === want && x.exact && y && x.ry === y && x.c.r.poster_path);
  let status, pick = null, note = '';
  if (strict.length === 1) { status = 'VERIFIED'; pick = strict[0]; note = 'Exact ' + (pick.byAlt ? 'alternative ' : '') + 'title, same year and type on TMDB.'; }
  else if (strict.length > 1) {
    status = 'AMBIGUOUS'; pick = null;
    note = strict.length + ' TMDB titles share this exact name, year and type: ' + strict.slice(0, 4).map((x) => (x.c.r.title || x.c.r.name) + ' (TMDB ' + x.c.r.id + ')').join('; ');
  } else {
    const noYear = list.filter((x) => x.c.kind === want && x.exact && !y && x.c.r.poster_path);
    const near = list.filter((x) => x.c.kind === want && x.exact && y && x.ry && Math.abs(x.ry - y) === 1 && x.c.r.poster_path);
    const otherType = list.filter((x) => x.c.kind === other && x.exact && y && x.ry === y && x.c.r.poster_path);
    const fuzzy = list.filter((x) => x.c.kind === want && x.close && y && x.ry === y && x.c.r.poster_path);
    if (noYear.length > 1) { status = 'AMBIGUOUS'; note = 'No year given and ' + noYear.length + ' TMDB titles share the name: ' + noYear.slice(0, 4).map((x) => (x.c.r.title || x.c.r.name) + ' ' + x.ry).join('; '); }
    else if (noYear.length === 1) { status = 'PARTIALLY VERIFIED'; pick = noYear[0]; note = 'Exact name, but the file has no year to confirm it.'; }
    else if (near.length === 1) { status = 'PARTIALLY VERIFIED'; pick = near[0]; note = 'Exact name, year differs by one (' + near[0].ry + ' on TMDB).'; }
    else if (near.length > 1) { status = 'AMBIGUOUS'; note = 'Several exact names one year off: ' + near.slice(0, 4).map((x) => (x.c.r.title || x.c.r.name) + ' ' + x.ry).join('; '); }
    else if (otherType.length === 1) { status = 'PARTIALLY VERIFIED'; pick = otherType[0]; note = 'Exact name and year, but TMDB lists it as a ' + (otherType[0].c.kind === 'tv' ? 'TV series' : 'movie') + '.'; }
    else if (fuzzy.length === 1) { status = 'PARTIALLY VERIFIED'; pick = fuzzy[0]; note = 'Same year and type, name only close: "' + (fuzzy[0].c.r.title || fuzzy[0].c.r.name) + '".'; }
    else if (fuzzy.length > 1) { status = 'AMBIGUOUS'; note = 'Several close names in the same year.'; }
    else {
      status = 'NOT FOUND';
      const why = [];
      if (!y) why.push('no year in the file');
      if (/[^\x00-\x7f]/.test(row.name)) why.push('name in a non-Latin script');
      if (vars.length && norm(vars[2] || vars[0]).split(' ').length <= 1) why.push('one-word or code-like name');
      const anyPoster = list.some((x) => x.exact && !x.c.r.poster_path);
      if (anyPoster) why.push('TMDB has the title but no poster');
      note = 'No TMDB/IMDb match with this name' + (y ? ' and year' : '') + (why.length ? ' (' + why.join(', ') + ')' : '') + '.';
    }
  }
  const out = { row: row.row, status, note, tried: vars.slice(0, 7) };
  if (pick) {
    const kind = pick.c.kind, id = pick.c.r.id;
    const d = await getJson(`https://api.themoviedb.org/3/${kind}/${id}?api_key=${KEY}&append_to_response=external_ids`);
    out.kind = kind; out.tmdb = id;
    out.title = (d && (d.title || d.name)) || pick.c.r.title || pick.c.r.name;
    out.original = (d && (d.original_title || d.original_name)) || '';
    out.year = yearOf((d && (d.release_date || d.first_air_date)) || pick.c.r.release_date || pick.c.r.first_air_date) || '';
    out.countries = d ? ((d.production_countries || []).map((c) => c.name).concat(d.origin_country || []).filter((v, i, a) => a.indexOf(v) === i).join(', ')) : '';
    out.imdb = (d && ((d.external_ids && d.external_ids.imdb_id) || d.imdb_id)) || pick.c.imdb || '';
    out.poster = pick.c.r.poster_path ? 'https://image.tmdb.org/t/p/w500' + pick.c.r.poster_path : '';
    out.homepage = (d && d.homepage) || '';
    out.tmdbUrl = `https://www.themoviedb.org/${kind}/${id}`;
    out.imdbUrl = out.imdb ? 'https://www.imdb.com/title/' + out.imdb + '/' : '';
    // the poster address must open as an image
    if (out.poster) {
      try { const h = await fetch(out.poster, { method: 'HEAD', signal: AbortSignal.timeout(10000) }); out.posterOk = h.ok && /image\//.test(h.headers.get('content-type') || ''); } catch (e) { out.posterOk = false; }
      if (!out.posterOk && out.status === 'VERIFIED') { out.status = 'PARTIALLY VERIFIED'; out.note += ' Poster address did not open as an image.'; }
    }
  }
  return out;
}
(async () => {
  const res = new Array(rows.length);
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < rows.length) { const k = i++; try { res[k] = await research(rows[k]); } catch (e) { res[k] = { row: rows[k].row, status: 'NOT FOUND', note: 'Research error: ' + e.message }; } if (k % 50 === 0) console.log(k + ' / ' + rows.length + ', calls ' + calls); }
  }));
  fs.writeFileSync(path.join(__dirname, 'output.json'), JSON.stringify(res, null, 1));
  const c = {}; res.forEach((r) => { c[r.status] = (c[r.status] || 0) + 1; });
  console.log('done', JSON.stringify(c), 'calls', calls);
})();
