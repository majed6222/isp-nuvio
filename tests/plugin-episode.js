// Nuvio plugin: an episode not in the link list yet is found by reading the show's folder live (the same season's
// folder, or the new season's folder next to the old one).
const assert = require('assert');
const B = 'http://10.9.9.9/TV/Run%20Show/';
const links = { episodes: { '1:1': [{ name: 'Test FTP\n720p\nRun.Show.S01E01.mkv', url: B + 'Season%201/Run.Show.S01E01.mkv' }] } };
const page = (names) => '<html><title>Index of /</title>' + names.map((n) => '<a href="' + encodeURIComponent(n) + (n.endsWith('/') ? '' : '') + '">' + n + '</a>').join('') + '</html>';
const T = (t) => ({ ok: true, status: 200, json: async () => JSON.parse(t), text: async () => t });
global.fetch = async (u) => {
  u = String(u);
  if (u.includes('github.io') || u.includes('vercel.app')) return u.includes('servers') ? T('{"emby":[]}') : T(JSON.stringify(links));
  if (u.includes('themoviedb')) return T('{"name":"Run Show","first_air_date":"2026-01-01","tv_results":[{"id":5}]}');
  if (u === B + 'Season%201/') return T(page(['Run.Show.S01E01.mkv', 'Run.Show.S01E02.mkv']));
  if (u === B) return T(page(['Season 1/', 'Season 2/']).replace(/%2F/g, '/'));
  if (u === B + 'Season%202/') return T(page(['Run.Show.S02E01.mkv']));
  if (u.startsWith('http://10.9.9.9/')) return T('VIDEO');   // HEAD checks of the files
  throw new Error('not here ' + u);
};
const p = require('../providers/isp-server.js');
(async () => {
  let r = await p.getStreams('5', 'tv', 1, 2);
  assert.deepStrictEqual(r.map((x) => x.url), [B + 'Season%201/Run.Show.S01E02.mkv'], 'same season: ' + JSON.stringify(r));
  r = await p.getStreams('5', 'tv', 2, 1);
  assert.deepStrictEqual(r.map((x) => x.url), [B + 'Season%202/Run.Show.S02E01.mkv'], 'new season: ' + JSON.stringify(r));
  r = await p.getStreams('5', 'tv', 1, 1);
  assert.deepStrictEqual(r.map((x) => x.url), [B + 'Season%201/Run.Show.S01E01.mkv'], 'listed episode: ' + JSON.stringify(r));
  console.log('plugin episode checks passed');
})().catch((e) => { console.log(e.message); process.exit(1); });
