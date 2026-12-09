// Nuvio plugin: keeps only servers and files that answer; explains when none does; works when github.io is blocked.
const assert = require('assert');
const links = { streams: [{ name: 'Dhaka Movie\n1080p · 2 GB\nfile.mkv', url: 'http://server1.dhakamovie.com/a/file.mkv' }, { name: 'Taltola FTP\n720p · 1 GB\nfile.mkv', url: 'http://146.196.48.10/a/file2.mkv' }] };
let mode = 'ok';
global.fetch = async (u) => {
  u = String(u);
  const J = (x, s) => ({ ok: (s || 200) < 400, status: s || 200, json: async () => x, text: async () => JSON.stringify(x) });
  if (u.includes('github.io')) { if (mode === 'ghblock') throw new Error('dns'); return u.includes('servers.json') ? J({ emby: [] }) : J(links); }
  if (u.includes('vercel.app')) return u.includes('servers') ? J({ emby: [] }) : J(links);
  if (u.includes('themoviedb')) return J({ movie_results: [{ id: 299534 }] });
  if (u.includes('dhakamovie')) throw new Error('not on this network');
  if (u.includes('146.196.48.10')) { if (mode === 'dead') throw new Error('down'); return J({}); }
  throw new Error('unexpected ' + u);
};
const p = require('../providers/isp-server.js');
(async () => {
  for (mode of ['ok', 'ghblock']) {
    const r = await p.getStreams('tt4154796', 'movie');
    assert.deepStrictEqual(r.map((x) => x.url), ['http://146.196.48.10/a/file2.mkv'], mode + ': only the server that answers');
  }
  mode = 'dead';
  delete require.cache[require.resolve('../providers/isp-server.js')];   // the plugin remembers answers for a while
  const r = await require('../providers/isp-server.js').getStreams('tt4154796', 'movie');
  assert.ok(r.length === 1 && /none of them answers/.test(r[0].title), 'nothing answers: one line saying why, got ' + JSON.stringify(r));
  console.log('plugin checks passed');
})().catch((e) => { console.log(e.message); process.exit(1); });
