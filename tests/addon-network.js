// Vercel addon: every server's links, then only the servers that answered on the viewer's network.
// External services (GitHub Pages, ipinfo, TMDB) are faked here.
const assert = require('assert'), crypto = require('crypto');
const H = (h) => crypto.createHash('sha256').update(h).digest('hex').slice(0, 16);
const idx = [['dm.A', 'series', 'Show A', '2026', '/p.jpg', 'Indian_Bangla', 8, 'Crime', 328064, 0]];
const nets = {
  'AS64001 Office ISP': { at: Date.now(), hashed: true, hosts: [H('146.196.48.10')] },
  'AS64002 Home ISP': { at: Date.now(), hosts: ['server1.dhakamovie.com', '146.196.48.10'] }
};
global.fetch = async (u) => {
  u = String(u);
  const J = (x, s) => ({ ok: (s || 200) < 400, status: s || 200, json: async () => x, text: async () => typeof x === 'string' ? x : JSON.stringify(x) });
  if (u.endsWith('/search-index.json')) return J(idx);
  if (u.includes('networks.json')) return J(nets);
  if (u.includes('ipinfo.io/10.0.0.1')) return J('AS64001 Office ISP');
  if (u.includes('ipinfo.io/10.0.0.2')) return J('AS64002 Home ISP');
  if (u.includes('ipinfo.io/10.0.0.3')) return J('AS9999 Elsewhere');
  if (u.includes('/find/tt777')) return J({ movie_results: [{ id: 555 }] });
  if (u.includes('/links/tv/328064.json')) return J({ episodes: { '1:1': [{ name: 'Dhaka Movie\n955 MB', title: 'a.mp4', url: 'http://server1.dhakamovie.com/x.mp4' }] } });
  if (u.includes('/links/movie/555.json')) return J({ streams: [{ name: 'Dhaka Movie\n1080p', title: 'm1.mkv', url: 'http://server1.dhakamovie.com/m.mkv' }, { name: 'Taltola FTP\n720p', title: 'm2.mkv', url: 'http://146.196.48.10/m.mkv' }] });
  if (u.endsWith('/manifest.json')) return J({ id: 'x', catalogs: [], types: ['movie', 'series'], idPrefixes: ['dm.'] });
  return J({}, 404);
};
const h = require('../api/addon.js');
const call = (p, ip) => new Promise((res) => {
  const r = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
    end(b) { res(JSON.parse(String(b))); }, send(b) { this.end(typeof b === 'string' ? b : JSON.stringify(b)); }, json(b) { this.end(JSON.stringify(b)); } };
  h({ method: 'GET', url: '/dm/' + p, query: { p }, headers: ip ? { 'x-forwarded-for': ip } : {} }, r);
});
(async () => {
  let s = (await call('stream/movie/tt777.json', '10.0.0.1')).streams;
  assert.deepStrictEqual(s.map((x) => x.url), ['http://146.196.48.10/m.mkv'], 'office network: only Taltola');
  s = (await call('stream/movie/tt777.json', '10.0.0.2')).streams;
  assert.strictEqual(s.length, 2, 'home network: both servers');
  s = (await call('stream/series/dm.A:1:1.json', '10.0.0.1')).streams;
  assert.ok(s.length === 1 && /^⚠/.test(s[0].name), 'nothing answering: marked ⚠');
  s = (await call('stream/movie/tt777.json', '10.0.0.3')).streams;
  assert.ok(s.length === 2 && s.every((x) => /not checked/.test(x.title)), 'unknown network: all, marked');
  s = (await call('stream/movie/tt123.json', '10.0.0.1')).streams;
  assert.strictEqual(s.length, 0, 'unknown title: nothing');
  const m = await call('manifest.json');
  assert.ok(m.resources.some((r) => r.name === 'stream' && r.idPrefixes.includes('tt')), 'manifest answers tt ids');
  console.log('addon checks passed');
})().catch((e) => { console.log(e.message); process.exit(1); });
